// Runs a workflow: finds new repositories, or changes to those behind projects, on GitHub
// and puts them into Review.
// Nothing here changes site content. No Firebase imports: everything arrives through `deps`.
//
// A run, as stored in workflow_runs/{runId}:
//   { workflowId, trigger: 'schedule'|'manual', startedAt, finishedAt, ok, found, known, created,
//     failed: [{ repo, message, private? }], left, stoppedBy: null|'limit'|'time'|'cap'|'rate-limit'|'auth'|'github'|'error', summary }
// found = known + created + failed + left. Messages and summaries are written here; they
// hold names of repositories and accounts, but never text from GitHub, a model or an error.

const { createAccounts } = require('./accounts');
const { createLedger, isPermanent } = require('./ledger');
const { githubNamesIn } = require('./repo-identity');
const { processRepo, processChange, loadSite } = require('./pipeline');
const { labelOf } = require('./error-label');
const store = require('./workflow-store');

const AT_ONCE = 5; // repositories handled at the same time
const MAX_IN_A_ROW = 3; // repositories, or drafts, that fail for a reason that may be a general one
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
// account: { id, login, label, kind: 'signed-in'|'private'|'watched'|'public', client|null, isLimited, problem }. `problem` is null or
//   'missing'         not connected
//   'signed-out'      needs a new sign-in
//   'refused'         GitHub refuses it although the sign-in was renewed
//   'not-configured'  cannot be renewed without the right client ID
//   'not-renewed'     GitHub did not renew it, without saying that it has ended
//   'limited', 'unreadable'  its repositories could not all be listed

const UNUSABLE = ['missing', 'signed-out', 'refused', 'not-configured', 'not-renewed'];

const labelFor = (login, kind) => (kind === 'private' ? `${login} (private)` : login);
const hasSignIn = ({ kind }) => kind === 'signed-in' || kind === 'private';

async function chosenAccounts({ deps }, wanted) {
  const { docs } = await deps.db.collection('github_accounts').get();
  const connected = docs.map((doc) => ({
    id: doc.id, login: doc.data().login || doc.id, label: labelFor(doc.data().login || doc.id, doc.data().kind), kind: doc.data().kind, client: null, isLimited: false, problem: null,
  }));
  if (wanted === 'all' || !connected.length) return connected;
  return wanted.map((id) => connected.find((account) => account.id === id) || { id, login: id, label: id.replace(/~private$/, ' (private)'), problem: 'missing' });
}

// GitHub limits a token, and everything unsigned together: watched accounts share that.
function markLimited(run, limited) {
  for (const account of run.chosen) {
    if (account === limited || (!hasSignIn(account) && !hasSignIn(limited))) account.isLimited = true;
  }
}

// The client of an account. All repositories that are handled at the same time share one answer,
// so a refused sign-in is renewed once, and a failed renewal is not tried again.
function clientOf(run, account, refused = null) {
  if (account.client && account.client !== refused) return account.client;
  if (!account.opening || account.opening.refused !== refused) {
    account.client = null;
    const answer = run.accounts.clientFor(account.id, { refused }).then((client) => {
      account.client = client;
      return client;
    });
    account.opening = { refused, answer };
  }
  return account.opening.answer;
}

// Runs `work(client)`. A refused sign-in is tried once more with a renewed one. Notes on the
// account when it cannot be used any more, or not before the limit of its client ends.
async function withClient(run, account, work) {
  const { accounts, deps } = run;
  let used = null;
  const attempt = async (refused) => {
    try {
      used = await clientOf(run, account, refused);
    } catch (error) {
      if (hasCode(error, 'github-not-found')) account.problem = 'missing'; // disconnected meanwhile
      if (hasCode(error, 'github-unavailable')) account.problem = 'not-renewed';
      throw error;
    }
    return work(used);
  };
  try {
    try {
      return await attempt();
    } catch (error) {
      if (!hasCode(error, 'github-auth')) throw error;
      return await attempt(used);
    }
  } catch (error) {
    if (hasCode(error, 'github-rate-limit')) markLimited(run, account);
    if (hasCode(error, 'github-not-configured')) {
      account.problem = 'not-configured';
      logError(deps, `renewing the sign-in of ${account.id}`, error);
    }
    if (hasCode(error, 'github-auth')) {
      let isSignedOut = false;
      try {
        isSignedOut = await accounts.requireSignIn(account.id, used);
      } catch (e) {
        logError(deps, 'marking an account for a new sign-in', e);
      }
      account.problem = isSignedOut ? 'signed-out' : 'refused';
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
    if (account.isLimited) {
      account.problem = 'limited';
      continue;
    }
    try {
      const add = (repo, relationship) => {
        if (!isWanted(repo, params, run.deps.now())) return;
        if (!found.has(repo.repoId)) found.set(repo.repoId, { repo, sources: [] });
        found.get(repo.repoId).sources.push({ account, relationship });
      };
      if (account.kind === 'private') {
        const list = await withClient(run, account, (client) => client.listPrivate(account.login));
        list.filter(({ relationship }) => params.relationship.includes(relationship))
          .forEach(({ repo, relationship }) => add(repo, relationship));
        continue;
      }
      // The relationship settings are about signed-in accounts. Watching one means all it owns.
      for (const relationship of account.kind === 'signed-in' ? params.relationship : ['watched']) {
        const list = await withClient(run, account, (client) => client.listForAccount({
          kind: account.kind, login: account.login, affiliation: relationship,
        }));
        list.forEach((repo) => add(repo, relationship));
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

/* ---------- drafting ---------- */

// The same `deps` for one repository, except that a turn of the daily limit which never reached
// the model, as GitHub failed first, is used for the next attempt or, after `giveBack`, for the
// next repository, and that failed drafts in a row are counted. Inherited, so that `bucket` stays lazy.
function depsForDraft(run) {
  const { deps } = run;
  let hasTurn = false;
  const own = {
    async checkCap() {
      if (hasTurn) return { ok: true };
      if (run.spareTurns) {
        run.spareTurns -= 1;
        hasTurn = true;
        return { ok: true };
      }
      const cap = await deps.checkCap();
      hasTurn = cap.ok;
      return cap;
    },
    giveBack() {
      if (hasTurn) run.spareTurns += 1;
      hasTurn = false;
    },
    generateDraft(prompt) {
      hasTurn = false;
      return deps.generateDraft(prompt);
    },
    noteDraft({ failed }) {
      run.badDrafts = failed ? run.badDrafts + 1 : 0;
    },
  };
  return Object.assign(Object.create(deps), own);
}

const isAiDown = ({ badDrafts }) => badDrafts >= MAX_IN_A_ROW;
const isOutage = (error) => hasCode(error, 'github-unavailable') && !isPermanent(error);

// Runs `attempt(client, source)` with one source after another until one has a result:
// an account can be limited, or refused by the organisation, where another is not.
// -> that result, or { outcome: 'none'|'left' } or { outcome: 'failed', error }
async function throughAccounts(run, sources, attempt) {
  const refusals = [];
  let isLimited = false;
  let isSkipped = false;
  for (const { account, relationship } of sources) {
    if (account.isLimited || UNUSABLE.includes(account.problem)) {
      isLimited = isLimited || account.isLimited;
      isSkipped = true;
      continue;
    }
    try {
      const result = await withClient(run, account, (client) => attempt(client, { account, relationship }));
      if (result) return result;
    } catch (error) {
      if (error && error.isProjectLink) throw error;
      if (account.isLimited || UNUSABLE.includes(account.problem)) {
        isLimited = isLimited || account.isLimited;
        isSkipped = true;
      } else if (hasCode(error, 'github-unavailable') || hasCode(error, 'github-not-found')) {
        refusals.push(error);
      } else {
        throw error;
      }
    }
  }
  // A refusal is an answer, so it says nothing about an outage.
  if (refusals.length && refusals.every(isOutage)) run.outages += 1;
  if (isLimited) {
    run.isLimited = true;
    return { outcome: 'left' };
  }
  if (refusals.length) return { outcome: 'failed', error: refusals[0] };
  return { outcome: isSkipped ? 'left' : 'none' };
}

// -> a result of processRepo or processChange, { outcome: 'time' }, or one of throughAccounts
async function draft(run, { repo, sources, projectId, names }) {
  const { deps, began, params, workflowId } = run;
  const draftDeps = depsForDraft(run);
  const { guidance } = params['ai.draftProject'];
  const attempt = async (client, { account, relationship }) => {
    if (relationship === 'organization_member' && !await client.hasCommitsBy(repo.fullName, account.login)) return null;
    // Another attempt may have taken minutes.
    if (isTimeUp(run)) return { outcome: 'time' };
    if (projectId) return processChange(draftDeps, { repo, projectId, names, client, relationship, workflowId, guidance });
    const now = deps.now().getTime();
    return processRepo(draftDeps, {
      repo, relationship, client, workflowId, guidance,
      maxImages: params['images.collect'] ? params['images.collect'].maxCandidates : 0,
      deadline: Math.floor(now + Math.min(IMAGES_MS, began.getTime() + FUNCTION_MS - now)),
    });
  };
  try {
    return await throughAccounts(run, sources, attempt);
  } finally {
    draftDeps.giveBack();
  }
}

const FAILED = {
  'github-unavailable': 'GitHub refused or failed to answer questions about this repository. The next run tries it again.',
  'github-not-found': 'This repository cannot be read any more.',
  'review-busy': 'This repository was drafted or decided elsewhere at the same time.',
};

function addFailure(run, { repo }, error) {
  const isExpected = Object.hasOwn(FAILED, error && error.code);
  if (!isExpected) logError(run.deps, `repository ${repo.repoId}`, error);
  run.crashes = isExpected ? 0 : run.crashes + 1;
  run.failed.push({
    repo: repo.fullName,
    ...(repo.private ? { private: true } : {}), // the agent does not get to see its name
    message: isExpected ? FAILED[error.code] : 'Something went wrong with this repository. The next run tries it again.',
  });
}

// Handles one candidate with `handle` and counts the result. -> why no further one is started, or null
async function handleOne(run, candidate, handle) {
  try {
    const { outcome, error } = await handle(candidate);
    if (outcome === 'cap' || outcome === 'time') return outcome;
    if (outcome === 'failed') {
      addFailure(run, candidate, error);
    } else if (outcome !== 'left') {
      if (outcome === 'created') run.created += 1;
      else if (outcome === 'none') run.found -= 1; // no own commits
      else if (outcome !== 'read') run.known += 1;
      run.crashes = 0;
      // A new repository that was known may not have needed GitHub.
      if (['created', 'none', 'read'].includes(outcome) || candidate.projectId) run.outages = 0;
    }
  } catch (error) {
    if (error && error.isProjectLink) return 'github';
    if (hasCode(error, 'review-busy')) run.outages = 0;
    addFailure(run, candidate, error);
  }
  if (run.outages >= MAX_IN_A_ROW) return 'github';
  return run.crashes >= MAX_IN_A_ROW || isAiDown(run) ? 'error' : null;
}

// Handles the candidates in their order, up to `atOnce` at the same time, with `handle`, which
// is `draft` unless given. What has been started is always finished.
// -> why no further one was started, or null
async function handleAll(run, candidates, { handle = (candidate) => draft(run, candidate), limit = Infinity, atOnce = AT_ONCE } = {}) {
  const waiting = [...candidates];
  const most = Math.min(atOnce, run.deps.atOnce || AT_ONCE);
  const active = new Set();
  let stop = null;
  // Until something has worked, and after a failure, only as many as may still fail in a row.
  const room = () => {
    const inARow = Math.max(run.outages, run.crashes, run.badDrafts);
    const now = inARow || !run.created ? Math.min(most, MAX_IN_A_ROW - inARow) : most;
    return Math.min(now, limit - run.created) - active.size;
  };
  while (waiting.length || active.size) {
    while (!stop && waiting.length && room() > 0) {
      if (isTimeUp(run)) {
        stop = 'time';
        break;
      }
      const one = handleOne(run, waiting.shift(), handle).then((reason) => {
        active.delete(one);
        // Several can end for different reasons: the first one counts.
        stop = stop || reason;
      });
      active.add(one);
    }
    if (!active.size) break;
    await Promise.race(active);
  }
  return stop || (waiting.length ? 'limit' : null);
}

/* ---------- finding what changed ---------- */

// The repository behind every project of the draft: the one with its `repoId`, or else those
// its links lead to. One that belongs to two projects is left out, as nobody knows which of
// them its changes are for. processChange then looks for changes.
// Reads with every signed-in account, and at last without a sign-in, which GitHub allows
// for few requests an hour.
async function findProjectChanges(run) {
  const { deps } = run;
  const signedIn = (await chosenAccounts(run, 'all')).filter(({ kind }) => kind === 'signed-in');
  const anyone = {
    id: '', login: 'requests without a sign-in', label: 'requests without a sign-in', kind: 'public', client: run.accounts.publicClient(), isLimited: false, problem: null,
  };
  run.chosen = [...signedIn, anyone];
  const { getEntry } = createLedger(deps);
  const site = await loadSite(deps.db, deps.db);

  // Any one of `names` may lead to the repository with this ID, the latest first. Without an
  // ID there is one name, and it counts wherever it leads.
  const lookups = [];
  for (const project of site.draft ? site.editable : []) {
    const linked = githubNamesIn(project);
    if (project.repoId == null) {
      lookups.push(...linked.map((name) => ({ project, repoId: null, names: [name] })));
    } else {
      const { names = [] } = await getEntry(project.repoId) || {};
      lookups.push({ project, repoId: project.repoId, names: [...new Set([...names.toReversed(), ...linked])] });
    }
  }
  const wanted = lookups.filter(({ names }) => names.length)
    .map((lookup) => ({ ...lookup, repo: { fullName: lookup.names[0], repoId: lookup.names[0] } })); // to name a failure

  const repos = new Map(); // name -> the repository, or null when nothing public has that name
  const unread = new Set();
  let read = 0;
  const lookUp = async ({ repoId, names }) => {
    for (const name of names) {
      if (unread.has(name)) return { outcome: 'left' }; // listed or left with the first project that has it
      if (!repos.has(name)) {
        const answer = await throughAccounts(run, run.chosen.map((account) => ({ account })), async (client) => {
          if (isTimeUp(run)) return { outcome: 'time' };
          const repo = await client.getRepo(name).catch((error) => {
            if (hasCode(error, 'github-not-found')) return null; // no name GitHub could have
            throw error;
          });
          repos.set(name, repo);
          return { outcome: 'read' };
        });
        if (answer.outcome !== 'read') {
          unread.add(name);
          return answer;
        }
      }
      const found = repos.get(name);
      if (found && (repoId === null || found.repoId === repoId)) break;
    }
    read += 1;
    return { outcome: 'read' };
  };
  run.stoppedBy = await handleAll(run, wanted, { handle: lookUp, atOnce: 1 }); // they share what they read

  const candidates = [];
  for (const repo of new Map([...repos.values()].filter(Boolean).map((one) => [one.repoId, one])).values()) {
    const { names: known = [] } = await getEntry(repo.repoId) || {};
    const leadsHere = (name) => (repos.has(name) ? !!repos.get(name) && repos.get(name).repoId === repo.repoId : known.includes(name));
    const owners = lookups.filter(({ repoId, names }) => (repoId === null ? names.some(leadsHere) : repoId === repo.repoId));
    const projects = new Set(owners.map(({ project }) => project));
    const [project] = projects;
    if (projects.size !== 1 || !project.id) continue;
    const relationship = signedIn.some(({ id }) => id === repo.owner.toLowerCase()) ? 'owner' : 'link';
    candidates.push({
      repo, projectId: project.id, names: owners.flatMap(({ names }) => names).filter(leadsHere),
      sources: run.chosen.map((account) => ({ account, relationship })),
    });
  }
  return { candidates, left: wanted.length - read - run.failed.length };
}

/* ---------- a run ---------- */

// How each find step gets its candidates: (run, params) -> { candidates, left } | { problem }.
// It sets run.chosen to the accounts it uses. `left` counts what it did not get to look at,
// besides what it added to run.failed. A candidate with a `projectId` is about a change.
const FIND = { 'github.findRepos': findRepos, 'github.findProjectChanges': findProjectChanges };
const NOUN = { 'github.findRepos': ['repository', 'repositories'], 'github.findProjectChanges': ['project update', 'project updates'] };

// Fills in the numbers of `run`. -> null, or why nothing could be done
async function work(run, workflow) {
  if (!workflow) return 'The settings of this workflow are not valid. Open it, correct it and save it again.';
  const [find] = workflow.steps;
  run.noun = NOUN[find.type];
  run.params = Object.fromEntries(workflow.steps.map(({ type, params }) => [type, params]));
  run.accounts = createAccounts(run.deps);
  const { problem, candidates, left = 0 } = await FIND[find.type](run, find.params);
  if (problem) return problem;

  run.found = candidates.length + run.failed.length + left;
  const { getEntry } = createLedger(run.deps);
  // An entry means that the repository was proposed, decided or on the site before. For a
  // change, processChange looks at the baseline instead.
  const entries = await Promise.all(candidates.map(({ repo, projectId }) => (projectId ? null : getEntry(repo.repoId))));
  run.known = entries.filter(Boolean).length;
  run.stoppedBy = run.stoppedBy || await handleAll(run, candidates.filter((_, i) => !entries[i]), { limit: run.params['review.submit'].limit }) || (run.isLimited ? 'rate-limit' : null);
  return null;
}

const countLeft = ({ found, known, created, failed }) => found - known - created - failed.length;

const STOPPED = {
  time: 'the time for one run was up',
  cap: 'the daily AI limit was reached',
  github: 'GitHub could not be reached or could not confirm a project link',
  error: 'three repositories in a row failed unexpectedly',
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
    const names = chosen.filter((account) => account.problem === problem).map(({ label }) => label);
    return names.length ? text(listed(names), names.length === 1) : null;
  };
  const parts = [
    isAiDown(run) ? 'the AI could not draft three in a row, so check its model and key' : STOPPED[stoppedBy],
    run.isLimited ? 'GitHub is limiting requests' : null,
    failed.length ? `${failed.length} could not be handled` : null,
    left ? `${left} ${left === 1 ? 'is' : 'are'} left for the next run` : null,
    named('signed-out', (names, one) => `${names} ${one ? 'needs' : 'need'} a new sign-in`),
    named('refused', (names) => `GitHub did not accept the sign-in of ${names}`),
    named('not-configured', (names) => `the sign-in of ${names} cannot be renewed, because the GitHub app is not set up correctly`),
    named('not-renewed', (names) => `the sign-in of ${names} could not be renewed`),
    named('missing', (names, one) => `${names} ${one ? 'is' : 'are'} not connected`),
    run.isLimited ? null : named('limited', (names) => `GitHub is limiting requests for ${names}`),
    named('unreadable', (names) => `the repositories of ${names} could not be read`),
  ].filter(Boolean);
  let start = parts.length ? 'Nothing was added to Review' : 'Nothing new to add to Review';
  if (created) start = `Added ${created} ${run.noun[created === 1 ? 0 : 1]} to Review`;
  if (stoppedBy === 'limit') start += ', the limit set for one run';
  return `${[start, ...parts].join('; ')}.`;
}

// When no account could be read to the end, that is what stopped the run.
function accountsStop({ chosen }) {
  if (!chosen.length || !chosen.every(({ problem }) => problem)) return null;
  const has = (problem) => chosen.some((account) => account.problem === problem);
  if (has('signed-out') || has('refused')) return 'auth';
  if (has('limited')) return 'rate-limit';
  return has('unreadable') || has('not-renewed') ? 'github' : null;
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

  const run = { deps, began, workflowId: id, chosen: [], isLimited: false, outages: 0, crashes: 0, badDrafts: 0, spareTurns: 0, ...numbers };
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
    ok: !problem && !run.isLimited && !['rate-limit', 'github', 'auth', 'error'].includes(stoppedBy)
      && !run.chosen.some((account) => account.problem),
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
