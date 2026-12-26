// Runs a workflow: finds repositories on GitHub and puts the new ones into Review.
// Nothing here changes site content. No Firebase imports: everything arrives through `deps`.
//
// A run, as stored in workflow_runs/{runId}:
//   { workflowId, trigger: 'schedule'|'manual', startedAt, finishedAt, ok, found, known, created,
//     failed: [{ repo, message }], left, stoppedBy: null|'limit'|'time'|'cap'|'rate-limit'|'auth'|'github', summary }
// found = known + created + failed + left. Messages and summaries are written here; they
// hold names of repositories and accounts, but never text from GitHub, a model or an error.

const { createAccounts } = require('./accounts');
const { createLedger } = require('./ledger');
const { processRepo } = require('./pipeline');
const { labelOf } = require('./error-label');
const store = require('./workflow-store');

const MAX_CREATED = 10;
// One repository can take a minute of images and three of model time, and the function
// ends after nine. All workflows of one function call share this time.
const STOP_STARTING_MS = 240e3;
const FUNCTION_MS = 540e3;
const IMAGES_MS = 60e3;
const DAY = 24 * 3600e3;
const CLOSENESS = ['owner', 'collaborator', 'organization_member', 'watched'];

const isTimeUp = ({ deps, began }) => deps.now() - began >= STOP_STARTING_MS;
const hasCode = (error, code) => !!error && error.code === code;

function logError(deps, what, error) {
  deps.alog('ERROR', 'automation', { ok: false, summary: `${what} failed: ${labelOf(error)}` });
}

/* ---------- accounts ---------- */
// account: { id, login, kind, client|null, problem: null|'missing'|'signed-out'|'limited'|'unreadable' }

async function chosenAccounts({ deps }, wanted) {
  const { docs } = await deps.db.collection('github_accounts').get();
  const connected = docs.map((doc) => ({ id: doc.id, login: doc.data().login || doc.id, kind: doc.data().kind, client: null, problem: null }));
  if (wanted === 'all' || !connected.length) return connected;
  return wanted.map((id) => connected.find((account) => account.id === id) || { id, login: id, problem: 'missing' });
}

// Runs `work(client)`. A refused sign-in is tried once more with a fresh client, because a
// token renewed elsewhere ends the old one. Refused again, the account needs a new sign-in.
async function withClient(run, account, work) {
  const attempt = async () => {
    account.client = account.client || await run.accounts.clientFor(account.id);
    return work(account.client);
  };
  try {
    return await attempt();
  } catch (error) {
    if (!hasCode(error, 'github-auth')) throw error;
  }
  account.client = null;
  try {
    return await attempt();
  } catch (error) {
    if (hasCode(error, 'github-auth')) {
      account.problem = 'signed-out';
      await run.accounts.requireSignIn(account.id, account.client)
        .catch((e) => logError(run.deps, 'marking an account for a new sign-in', e));
    }
    throw error;
  }
}

/* ---------- finding ---------- */

function isWanted(repo, { forks, archived, nameContains, topics, pushedWithinDays }, now) {
  return (forks || !repo.fork)
    && (archived || !repo.archived)
    && repo.name.toLowerCase().includes(nameContains.toLowerCase())
    && (!topics.length || repo.topics.some((topic) => topics.includes(topic.toLowerCase())))
    && (pushedWithinDays === null || (!!repo.pushedAt && now - new Date(repo.pushedAt) <= pushedWithinDays * DAY));
}

// -> [{ repo, sources: [{ account, relationship }] }], the most recently pushed first and
// the closest relationship of each first. A problem with one account is noted on it.
async function findRepos(run, params) {
  run.chosen = await chosenAccounts(run, params.accounts);
  if (!run.chosen.length) return { problem: 'No GitHub account is connected.' };
  const found = new Map();
  for (const account of run.chosen.filter(({ problem }) => !problem)) {
    if (isTimeUp(run)) {
      run.stoppedBy = 'time';
      break;
    }
    try {
      // The relationship settings are about signed-in accounts. Watching one means all it owns.
      for (const relationship of account.kind === 'signed-in' ? params.relationship : ['watched']) {
        const list = await withClient(run, account, (client) => client.listForAccount({
          kind: account.kind, login: account.login, affiliation: relationship,
        }));
        for (const repo of list.filter((one) => isWanted(one, params, run.deps.now()))) {
          if (!found.has(repo.repoId)) found.set(repo.repoId, { repo, sources: [] });
          found.get(repo.repoId).sources.push({ account, relationship });
        }
      }
    } catch (error) {
      account.problem = account.problem || (hasCode(error, 'github-rate-limit') ? 'limited' : 'unreadable');
      if (!/^github-/.test(error.code)) logError(run.deps, 'listing an account', error);
    }
  }
  const candidates = [...found.values()];
  const rank = ({ relationship }) => CLOSENESS.indexOf(relationship);
  candidates.forEach(({ sources }) => sources.sort((a, b) => rank(a) - rank(b)));
  const pushed = ({ repo }) => Date.parse(repo.pushedAt) || 0;
  return { candidates: candidates.sort((a, b) => pushed(b) - pushed(a)) };
}

// How each find step gets its candidates: (run, params) -> { candidates } | { problem }.
// A candidate may carry `change`, which is passed on to processRepo.
const FIND = { 'github.findRepos': findRepos };

/* ---------- drafting ---------- */

// Whether an organisation's repository has commits by this account. A refusal is about
// that repository alone, while no answer at all is a problem with GitHub.
async function hasOwnCommits(client, repo, login) {
  try {
    return await client.hasCommitsBy(repo.fullName, login);
  } catch (error) {
    if (hasCode(error, 'github-unavailable') && error.status) {
      throw Object.assign(new Error('The commits could not be read.'), { code: 'commits-unreadable' });
    }
    throw error;
  }
}

// Tries the accounts a repository was found through, the closest first.
// -> a result of processRepo, or { outcome: 'not-own'|'signed-out' }
async function draft(run, { repo, sources, change }) {
  const { deps, began, params } = run;
  let outcome = 'not-own';
  for (const { account, relationship } of sources) {
    try {
      if (account.problem === 'signed-out') throw Object.assign(new Error('signed out'), { code: 'github-auth' });
      const result = await withClient(run, account, async (client) => {
        if (relationship === 'organization_member' && !await hasOwnCommits(client, repo, account.login)) return null;
        const now = deps.now().getTime();
        return processRepo(deps, {
          repo, relationship, change, client,
          workflowId: run.workflowId,
          guidance: params['ai.draftProject'].guidance,
          maxImages: params['images.collect'] ? params['images.collect'].maxCandidates : 0,
          deadline: Math.floor(now + Math.min(IMAGES_MS, began.getTime() + FUNCTION_MS - now)),
        });
      });
      if (result) return result;
    } catch (error) {
      if (!hasCode(error, 'github-auth')) throw error;
      outcome = 'signed-out';
    }
  }
  return { outcome };
}

const STOPPING = { 'github-rate-limit': 'rate-limit', 'github-unavailable': 'github' };
const FAILED = {
  'github-not-found': 'This repository is not public any more.',
  'review-busy': 'This repository was drafted or decided elsewhere at the same time.',
  'commits-unreadable': 'GitHub did not say whether this repository has commits by you.',
};

async function draftAll(run, candidates) {
  for (const candidate of candidates) {
    if (run.created >= MAX_CREATED) run.stoppedBy = 'limit';
    else if (isTimeUp(run)) run.stoppedBy = 'time';
    if (run.stoppedBy) return;
    try {
      const { outcome } = await draft(run, candidate);
      if (outcome === 'cap') run.stoppedBy = 'cap';
      else if (outcome === 'created') run.created += 1;
      else if (outcome === 'not-own') run.found -= 1;
      else if (outcome !== 'signed-out') run.known += 1;
    } catch (error) {
      const code = error && error.code;
      if (Object.hasOwn(STOPPING, code)) {
        run.stoppedBy = STOPPING[code];
        return;
      }
      const isExpected = Object.hasOwn(FAILED, code);
      if (!isExpected) logError(run.deps, `repository ${candidate.repo.repoId}`, error);
      run.failed.push({
        repo: candidate.repo.fullName,
        message: isExpected ? FAILED[code] : 'Something went wrong with this repository. The next run tries it again.',
      });
    }
  }
}

/* ---------- a run ---------- */

// Fills in the numbers of `run`. -> null, or why nothing could be done
async function work(run, workflow) {
  if (!workflow) return 'The settings of this workflow are not valid. Open it, correct it and save it again.';
  const [find] = workflow.steps;
  if (!Object.hasOwn(FIND, find.type)) return 'This kind of workflow is not available yet.';
  run.params = Object.fromEntries(workflow.steps.map(({ type, params }) => [type, params]));
  run.accounts = createAccounts(run.deps);
  const { problem, candidates } = await FIND[find.type](run, find.params);
  if (problem) return problem;

  run.found = candidates.length;
  const { getEntry } = createLedger(run.deps);
  // An entry means that the repository was proposed, decided or on the site before. For a
  // change, processRepo looks at the change instead.
  const entries = await Promise.all(candidates.map(({ repo, change }) => (change ? null : getEntry(repo.repoId))));
  run.known = entries.filter(Boolean).length;
  await draftAll(run, candidates.filter((_, i) => !entries[i]));
  return null;
}

const countLeft = ({ found, known, created, failed }) => found - known - created - failed.length;

const STOPPED = {
  time: 'the time for one run was up',
  cap: 'the daily AI limit was reached',
  'rate-limit': 'GitHub is limiting requests',
  github: 'GitHub could not be reached or could not confirm a project link',
};

function listed(names) {
  const shown = names.slice(0, 3);
  if (names.length > 3) shown.push(`${names.length - 3} more`);
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

// One sentence for the owner.
function summarise(run) {
  const { created, failed, stoppedBy, chosen } = run;
  const left = countLeft(run);
  const named = (problem, text) => {
    const names = chosen.filter((account) => account.problem === problem).map(({ login }) => login);
    return names.length ? text(listed(names), names.length === 1) : null;
  };
  const parts = [
    STOPPED[stoppedBy],
    failed.length ? `${failed.length} could not be handled` : null,
    left ? `${left} ${left === 1 ? 'is' : 'are'} left for the next run` : null,
    named('signed-out', (names, one) => `${names} ${one ? 'needs' : 'need'} a new sign-in`),
    named('missing', (names, one) => `${names} ${one ? 'is' : 'are'} not connected`),
    named('limited', (names) => `GitHub is limiting requests for ${names}`),
    named('unreadable', (names) => `the repositories of ${names} could not be read`),
  ].filter(Boolean);
  let start = parts.length ? 'Nothing was added to Review' : 'Nothing new to add to Review';
  if (created) start = `Added ${created} ${created === 1 ? 'repository' : 'repositories'} to Review`;
  if (stoppedBy === 'limit') start += ', the most one run can add';
  return `${[start, ...parts].join('; ')}.`;
}

// When no account could be read to the end, that is what stopped the run.
function accountsStop({ chosen }) {
  if (!chosen.length || !chosen.every(({ problem }) => problem)) return null;
  const has = (problem) => chosen.some((account) => account.problem === problem);
  if (has('signed-out')) return 'auth';
  if (has('limited')) return 'rate-limit';
  return has('unreadable') ? 'github' : null;
}

// Runs one workflow now. `began` is when the function call started, if that was earlier.
// -> { runId, ...run }, or null when a scheduled run turned out not to be due
// Throws already-running, workflow-not-found.
async function runWorkflow(deps, { id, trigger, began = deps.now() }) {
  const startedAt = deps.now();
  const numbers = { found: 0, known: 0, created: 0, failed: [], left: 0, stoppedBy: null };
  const started = await store.startRun(deps, {
    id, trigger, blank: { workflowId: id, trigger, startedAt, finishedAt: null, ok: null, ...numbers, summary: '' },
  });
  if (!started) return null;
  const { runId, workflow } = started;

  const run = { deps, began, workflowId: id, chosen: [], ...numbers };
  let problem;
  try {
    problem = await work(run, workflow);
  } catch (error) {
    logError(deps, `workflow ${id}`, error);
    problem = 'Something went wrong, so this run ended early.';
  }
  const summary = problem || summarise(run);
  const stoppedBy = run.stoppedBy || accountsStop(run);
  const result = {
    workflowId: id,
    trigger,
    startedAt,
    finishedAt: deps.now(),
    // One failed repository is no failed run: it is listed, and tried again next time.
    ok: !problem && !['rate-limit', 'github', 'auth'].includes(stoppedBy) && !run.chosen.some((account) => account.problem),
    found: run.found,
    known: run.known,
    created: run.created,
    failed: run.failed,
    left: countLeft(run),
    stoppedBy,
    summary,
  };
  await store.finishRun(deps, { runId, run: result });
  deps.alog(result.ok ? 'INFO' : 'WARNING', 'automation', { ok: result.ok, summary: `workflow ${id}: ${summary}` });
  return { runId, ...result };
}

// The hourly job. Nothing that fails here stops the rest.
async function runDue(deps) {
  const began = deps.now();
  const attempt = async (what, job) => {
    try {
      return await job();
    } catch (error) {
      logError(deps, what, error);
      return null;
    }
  };
  await attempt('making the ready-made workflows', () => store.ensureTemplates(deps));
  await attempt('removing unfinished sign-ins', () => createAccounts(deps).cleanupDeviceSignIns());
  await attempt('removing old runs', () => store.deleteOldRuns(deps));
  const due = await attempt('looking for due workflows', () => store.dueWorkflows(deps)) || [];
  for (const id of due) {
    if (isTimeUp({ deps, began })) return; // the rest stay due
    await attempt(`workflow ${id}`, () => runWorkflow(deps, { id, trigger: 'schedule', began }));
  }
}

/* ---------- endpoint ---------- */

const actions = {
  async prepareWorkflows(body, deps) {
    await store.ensureTemplates(deps);
    return { status: 200, body: { ok: true } };
  },
  // Only named inputs are passed on, so a request cannot say who made the workflow.
  async saveWorkflow({ id, workflow }, deps) {
    return { status: 200, body: await store.saveWorkflow(deps, { id, workflow, createdBy: 'owner' }) };
  },
  async setWorkflowEnabled({ id, enabled }, deps) {
    return { status: 200, body: await store.setWorkflowEnabled(deps, { id, enabled }) };
  },
  async deleteWorkflow({ id }, deps) {
    await store.deleteWorkflow(deps, { id });
    return { status: 200, body: { ok: true } };
  },
  async runWorkflow({ id }, deps) {
    return { status: 200, body: await runWorkflow(deps, { id, trigger: 'manual' }) };
  },
};

module.exports = { runWorkflow, runDue, actions };
