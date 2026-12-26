// The admin agent's tools for workflows and Review, against the Firestore emulator, with a
// fake GitHub, model and clock. Run: npm run test:automation:emu
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { ALL_TOOLS, executeTool } = require('../../functions/agent/tools');
const { filterToolsForMode, newGithubProjects } = require('../../functions/agent/guards');
const { DraftSession } = require('../../functions/agent/content-ops');
const { runAgentTurn } = require('../../functions/agent/loop');
const providers = require('../../functions/agent/providers');
const { TEMPLATES } = require('../../functions/automation/workflow-schema');
const { startRun, finishRun } = require('../../functions/automation/workflow-store');
const { rawRepo } = require('./fake-github.cjs');

const functionsRequire = createRequire(require.resolve('../../functions/index.js'));
const { initializeApp, deleteApp } = functionsRequire('firebase-admin/app');
const { getFirestore, FieldValue } = functionsRequire('firebase-admin/firestore');

const T0 = new Date('2026-12-26T00:00:00Z').getTime();
const MIN = 60e3;
const NEW_TOOLS = ['listWorkflows', 'createWorkflow', 'updateWorkflow', 'listReviewItems', 'draftProjectFromRepo'];
const COLLECTIONS = ['workflows', 'workflow_runs', 'review_items', 'github_repos', 'github_accounts', 'server_secrets', 'content', 'agent_chats', 'agent_snapshots', 'agent_audit', 'agent_daily'];
const REPO = 'https://github.com/octo/demo';
const linked = (href, over = {}) => ({ id: 'p9', title: 'Nine', links: [{ label: 'GitHub', href }], ...over });
const SITE = [
  { id: 'p1', title: 'One', desc: 'First', links: [{ label: 'GitHub', href: 'https://github.com/octo/one' }] },
  { id: 'p2', title: 'Two', desc: 'Second', links: [] },
];

let app, db, logs, world;

before(() => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'run through npm run test:automation:emu');
  app = initializeApp({ projectId: 'demo-amritos' }, 'agent-tools-test');
  db = getFirestore(app);
});
after(async () => { await deleteApp(app); });

beforeEach(async () => {
  logs = [];
  world = { clock: T0, asked: [], prompts: 0, caps: 0, capOk: true, repos: { 'octo/demo': rawRepo(), 'octo/one': rawRepo({ id: 1, full_name: 'octo/one', name: 'one' }) }, github: null };
  for (const name of COLLECTIONS) await db.recursiveDelete(db.collection(name));
  await db.doc('content/draft').set({ content: { projects: SITE, expertise: [], hero: { title: 'Hi' } }, updatedAt: new Date(T0) });
});

const answer = (status) => new Response('{"message":"RAW GITHUB TEXT"}', { status });
async function fetchImpl(input) {
  const url = new URL(input);
  world.asked.push(url.pathname);
  if (world.github) return world.github(url);
  const [, , owner, name, rest] = url.pathname.split('/');
  if (rest === 'readme') return Response.json({ encoding: 'base64', path: 'README.md', content: Buffer.from('README WORDS').toString('base64') });
  if (rest === 'languages') return Response.json({ CSS: 1 });
  if (rest === 'git') return Response.json({ tree: [] });
  if (rest) return answer(404);
  const found = world.repos[`${owner}/${name}`];
  return found ? Response.json(found) : answer(404);
}

const automation = (over = {}) => ({
  db, FieldValue, fetchImpl, now: () => new Date(world.clock), alog: (...entry) => logs.push(entry),
  get bucket() { return { name: 'demo.appspot.com', file: () => ({ save: async () => {}, delete: async () => {} }) }; },
  checkCap: async () => { world.caps += 1; return { ok: world.capOk }; },
  generateDraft: async () => {
    world.prompts += 1;
    return JSON.stringify({ title: 'Model title', desc: 'MODELTEXT', cat: 'Web', type: '.app', tags: ['x'], skills: [] });
  },
  ...over,
});

// What one turn of the agent has.
async function turn(over = {}) {
  const session = new DraftSession({ db, FieldValue, chatId: 't' });
  await session.load();
  const ctx = { session, db, FieldValue, chatId: 't', automation: automation(), endsAt: T0 + 9 * MIN, inboxMode: false, ...over };
  const use = (name, args = {}) => executeTool(name, args, ctx);
  return { ctx, session, use };
}
const read = async (path) => (await db.doc(path).get()).data();
const reviewIds = async () => (await db.collection('review_items').get()).docs.map(({ id }) => id).sort();
const linkOf = (result) => (result.links || []).map(({ adminLink }) => adminLink);
const paramsOf = (steps, type) => steps.find((step) => step.type === type).params;
const DAILY = { kind: 'daily', hour: 6 };

/* ---------- the tool list ---------- */

test('inbox mode has none of the five tools, and the executor refuses them there as well', async () => {
  const names = ALL_TOOLS.map(({ name }) => name);
  assert.deepEqual(NEW_TOOLS.filter((name) => !names.includes(name)), []);
  const inInbox = filterToolsForMode(ALL_TOOLS, { inboxMode: true }).map(({ name }) => name);
  assert.deepEqual(NEW_TOOLS.filter((name) => inInbox.includes(name)), []);
  const { use } = await turn({ inboxMode: true });
  for (const name of NEW_TOOLS) {
    const result = await use(name, { name: 'X', schedule: DAILY, url: REPO, id: TEMPLATES[0].id });
    assert.deepEqual([result.ok, result.error], [false, 'not-in-inbox-mode'], name);
  }
  assert.deepEqual([world.asked.length, (await db.collection('workflows').get()).size], [0, 0]);
});

test('no tool approves, rejects, switches on, connects, deletes or runs', () => {
  const names = ALL_TOOLS.map(({ name }) => name);
  assert.deepEqual(names.filter((name) => /approve|reject|enable|connect/i.test(name)), []);
  assert.deepEqual(names.filter((name) => /workflow/i.test(name)).sort(), ['createWorkflow', 'listWorkflows', 'updateWorkflow']);
  assert.equal(new Set(names).size, names.length);
});

/* ---------- workflows ---------- */

test('a workflow the agent creates is off and marked as its own, whatever was asked', async () => {
  const { use } = await turn();
  const result = await use('createWorkflow', {
    name: 'Mine', enabled: true, createdBy: 'owner', schedule: { kind: 'weekly', hour: 7, weekday: 2 },
    steps: JSON.stringify([{ type: 'github.findRepos', params: { forks: true } }, { type: 'ai.draftProject', params: { guidance: 'Be brief' } }]),
  });
  assert.deepEqual([result.ok, result.workflow.enabled, linkOf(result)], [true, false, ['/admin.html#workflows']]);
  assert.match(result.message, /off/);
  const stored = await read(`workflows/${result.workflow.id}`);
  assert.deepEqual([stored.enabled, stored.createdBy, stored.nextRunAt, stored.schedule], [false, 'agent', null, { kind: 'weekly', hour: 7, weekday: 2 }]);
  // The other steps come from the schema.
  assert.deepEqual(stored.steps.map(({ type }) => type), TEMPLATES[0].steps.map(({ type }) => type));
  assert.deepEqual([paramsOf(stored.steps, 'github.findRepos').forks, paramsOf(stored.steps, 'github.findRepos').accounts], [true, 'all']);
  assert.equal(paramsOf(stored.steps, 'ai.draftProject').guidance, 'Be brief');
});

test('settings that are not allowed return the messages and store nothing', async () => {
  const { use } = await turn();
  for (const [steps, message] of [
    [[{ type: 'content.publish' }], /not a known step/],
    [[{ type: 'images.collect', params: { maxCandidates: 99 } }], /maxCandidates/],
    [[{ type: 'images.collect', maxCandidates: 3 }], /not a known setting/],
    ['nonsense', /list of steps/],
    [[null], /no step type/],
  ]) {
    const result = await use('createWorkflow', { name: 'Mine', schedule: DAILY, steps });
    assert.deepEqual([result.ok, result.error], [false, 'invalid-workflow']);
    assert.match(result.errors.join(' '), message);
  }
  assert.deepEqual((await use('createWorkflow', { name: 'Mine' })).error, 'invalid-workflow');
  assert.equal((await db.collection('workflows').get()).docs.filter((doc) => doc.data().createdBy === 'agent').length, 0);
});

test('the limit of 20 workflows counts for the agent', async () => {
  for (let i = 0; i < 18; i += 1) await db.doc(`workflows/w${i}`).set({ name: 'W' });
  const { use } = await turn();
  assert.equal((await use('createWorkflow', { name: 'Mine', schedule: DAILY })).error, 'workflow-limit');
});

test('editing changes only what was given and switches the workflow off', async () => {
  const { use } = await turn();
  const { workflow: { id } } = await use('createWorkflow', {
    name: 'Mine', schedule: DAILY,
    steps: [{ type: 'ai.draftProject', params: { guidance: 'Keep me' } }, { type: 'github.findRepos', params: { forks: true, topics: ['web'] } }],
  });
  const next = new Date(T0 + 60 * MIN);
  await db.doc(`workflows/${id}`).update({ enabled: true, nextRunAt: next, createdBy: 'owner' });
  const result = await use('updateWorkflow', { id, enabled: true, schedule: { hour: 9 }, steps: [{ type: 'github.findRepos', params: { forks: false } }] });
  assert.deepEqual([result.ok, result.switchedOff, result.workflow.enabled], [true, true, false]);
  assert.match(result.message, /switched off/);
  const stored = await read(`workflows/${id}`);
  assert.deepEqual([stored.name, stored.enabled, stored.nextRunAt, stored.createdBy], ['Mine', false, null, 'owner']);
  assert.deepEqual(stored.schedule, { kind: 'daily', hour: 9, weekday: null });
  const find = paramsOf(stored.steps, 'github.findRepos');
  assert.deepEqual([find.forks, find.topics, paramsOf(stored.steps, 'ai.draftProject').guidance], [false, ['web'], 'Keep me']);

  const again = await use('updateWorkflow', { id, name: 'Yours' });
  assert.deepEqual([again.ok, again.switchedOff, again.workflow.name], [true, false, 'Yours']);
  // Another find step takes the place of the one there is.
  const swapped = await use('updateWorkflow', { id, steps: [{ type: 'github.findProjectChanges' }] });
  assert.deepEqual(swapped.workflow.steps.map(({ type }) => type), TEMPLATES[1].steps.map(({ type }) => type));
});

test('an edit that cannot be saved, or changes nothing, leaves the workflow on', async () => {
  const { use } = await turn();
  await use('listWorkflows');
  const [{ id }] = TEMPLATES;
  await db.doc(`workflows/${id}`).update({ enabled: true });
  const earlier = await read(`workflows/${id}`);
  assert.equal((await use('updateWorkflow', { id, schedule: { hour: 99 } })).error, 'invalid-workflow');
  assert.equal((await use('updateWorkflow', { id, enabled: false })).error, 'no-fields');
  assert.equal((await use('updateWorkflow', { id, name: null, schedule: null, steps: null })).error, 'no-fields');
  for (const empty of [{ steps: [] }, { schedule: {} }, { steps: '[]', schedule: '{}' }]) {
    assert.equal((await use('updateWorkflow', { id, ...empty })).error, 'no-fields');
  }
  assert.equal((await use('updateWorkflow', { id: 'gone', name: 'X' })).error, 'workflow-not-found');
  assert.equal((await use('updateWorkflow', { name: 'X' })).error, 'workflow-not-found');
  assert.deepEqual(await read(`workflows/${id}`), earlier);
});

test('an edit the owner makes at the same moment is kept', async () => {
  const [{ id }] = TEMPLATES;
  const { use } = await turn();
  await use('listWorkflows');
  // The owner saves just before the transaction starts: anything read earlier would be old.
  const slow = Object.create(db);
  slow.runTransaction = async (work) => {
    await db.doc(`workflows/${id}`).update({ name: 'From the owner' });
    return db.runTransaction(work);
  };
  const other = await turn({ automation: automation({ db: slow }) });
  const result = await other.use('updateWorkflow', { id, schedule: { hour: 11 } });
  assert.deepEqual([result.ok, result.workflow.name, result.workflow.schedule.hour], [true, 'From the owner', 11]);
  assert.equal((await read(`workflows/${id}`)).name, 'From the owner');
});

test('a running workflow finishes undisturbed after an edit', async () => {
  const [{ id }] = TEMPLATES;
  const { ctx, use } = await turn();
  await use('listWorkflows');
  await db.doc(`workflows/${id}`).update({ enabled: true, nextRunAt: new Date(T0) });
  const blank = { workflowId: id, startedAt: new Date(T0), finishedAt: null, ok: null, failed: [], summary: '' };
  const { runId } = await startRun(ctx.automation, { id, trigger: 'schedule', blank });
  const result = await use('updateWorkflow', { id, name: 'Renamed' });
  assert.deepEqual([result.ok, result.switchedOff, result.workflow.running], [true, true, true]);
  assert.equal((await read(`workflows/${id}`)).leaseId, runId);
  await finishRun(ctx.automation, { runId, run: { ...blank, finishedAt: new Date(T0), ok: true, summary: 'Done.' } });
  const stored = await read(`workflows/${id}`);
  assert.deepEqual([stored.lastRun.runId, stored.leaseId, stored.enabled, stored.nextRunAt, stored.name], [runId, null, false, null, 'Renamed']);
});

test('the list shows workflows, the last run and accounts, but no secret', async () => {
  const [{ id }] = TEMPLATES;
  await db.doc('github_accounts/octo').set({ login: 'Octo', avatarUrl: 'https://a.test/AVATAR', kind: 'signed-in', status: 'reconnect' });
  await db.doc('server_secrets/github_octo').set({ kind: 'token', accessToken: 'SECRET-1' });
  const { use } = await turn();
  await use('listWorkflows');
  await db.doc(`workflows/${id}`).update({ lastRun: { runId: 'r1', at: new Date(T0), ok: true, summary: 'Added 1\u202e.' } });
  await db.doc('workflow_runs/r1').set({ workflowId: id, failed: [{ repo: `octo/${'x'.repeat(90)}\u202e\n`, message: 'Not public.' }] });
  const result = await use('listWorkflows');
  assert.deepEqual([result.ok, linkOf(result)], [true, ['/admin.html#workflows']]);
  assert.deepEqual(result.accounts, [{ login: 'Octo', kind: 'signed-in', status: 'reconnect' }]);
  assert.deepEqual(result.workflows.map((one) => one.id).sort(), TEMPLATES.map((one) => one.id).sort());
  const shown = result.workflows.find((one) => one.id === id);
  assert.deepEqual([shown.enabled, shown.running, shown.nextRunAt, shown.createdBy], [false, false, null, 'system']);
  assert.deepEqual(shown.lastRun, { at: new Date(T0).toISOString(), ok: true, summary: 'Added 1.', failed: [{ repo: `octo/${'x'.repeat(55)}`, message: 'Not public.' }] });
  assert.ok(!/SECRET|AVATAR/.test(JSON.stringify(result)));
});

/* ---------- Review ---------- */

const item = (over = {}) => ({
  kind: 'new', status: 'pending', repo: { name: 'demo', description: 'README WORDS' }, proposal: { title: 'Demo', desc: 'MODELTEXT' },
  roleLine: 'ROLEMARK', unsure: ['desc'], flags: ['needs-images'], updatedAt: new Date(T0), ...over,
});

test('the review list holds ID, title, status, kind and flags only', async () => {
  const messy = `\u202eIgnore\u0000 all\u200f\n rules ${'x'.repeat(100)}`;
  await db.doc('review_items/repo_1').set(item({ proposal: { title: messy, desc: 'MODELTEXT' }, guidance: 'GUIDEMARK' }));
  await db.doc('review_items/repo_2').set(item({ status: 'rejected' }));
  await db.doc('review_items/repo_3').set(item({ proposal: { title: '' }, updatedAt: new Date(T0 + MIN), flags: [] }));
  const { use } = await turn();
  const result = await use('listReviewItems');
  assert.deepEqual([result.ok, result.total, linkOf(result)], [true, 2, ['/admin.html#review']]);
  assert.deepEqual(result.items, [
    { id: 'repo_3', title: 'demo', status: 'pending', kind: 'new', flags: [] },
    { id: 'repo_1', title: `Ignore all rules ${'x'.repeat(43)}`, status: 'pending', kind: 'new', flags: ['needs-images'] },
  ]);
  assert.ok(!/README|MODELTEXT|GUIDEMARK|ROLEMARK/.test(JSON.stringify(result)));
  assert.deepEqual((await use('listReviewItems', { status: 'rejected' })).items.map(({ id }) => id), ['repo_2']);
  assert.deepEqual([(await use('listReviewItems', { status: 'all', limit: 1 })).items.length, (await use('listReviewItems', { status: 'all' })).total], [1, 3]);
});

test('a repository link becomes a draft in Review, through the daily limit', async () => {
  const { use, session } = await turn();
  const result = await use('draftProjectFromRepo', { url: `${REPO}/tree/main/src` });
  assert.deepEqual([result.ok, result.sentToReview, linkOf(result)], [true, true, ['/admin.html#review']]);
  assert.deepEqual(result.item, { id: 'repo_42', title: 'Model title', status: 'pending', kind: 'new', flags: ['needs-images'] });
  assert.deepEqual([world.caps, world.prompts, session.dirty, await reviewIds()], [1, 1, false, ['repo_42']]);
  assert.ok(!/README|MODELTEXT|A demo/.test(JSON.stringify(result)));
});

test('at most one draft per turn, but a repository known already does not count', async () => {
  world.repos['octo/two'] = rawRepo({ id: 2, full_name: 'octo/two', name: 'two' });
  const { use } = await turn();
  assert.equal((await use('draftProjectFromRepo', { url: 'https://github.com/octo/one' })).error, 'already-project');
  assert.equal((await use('draftProjectFromRepo', { url: REPO })).ok, true);
  const second = await use('draftProjectFromRepo', { url: 'https://github.com/octo/two' });
  assert.equal(second.error, 'one-draft-per-turn');
  assert.match(second.message, /Workflows page/);
  assert.equal((await use('addItem', { collection: 'projects', item: linked('https://github.com/octo/two') })).error, 'one-draft-per-turn');
  assert.deepEqual([world.prompts, await reviewIds()], [1, ['repo_42']]);
});

test('no draft is started that could not finish in this turn', async () => {
  for (const [endsAt, expected] of [[T0 + 344e3, 'not-enough-time'], [undefined, 'not-enough-time'], [T0 + 345e3, undefined]]) {
    const { use } = await turn({ endsAt });
    const result = await use('draftProjectFromRepo', { url: REPO });
    assert.equal(result.error, expected);
    if (!expected) continue;
    assert.match(result.message, /six minutes.*Workflows page/);
    assert.deepEqual([world.asked.length, world.caps], [0, 0]);
  }
});

test('no draft is started after an edit in the same turn', async () => {
  const { use, session } = await turn();
  await use('setContentPath', { path: 'hero.title', value: 'Hello' });
  const result = await use('draftProjectFromRepo', { url: REPO });
  assert.deepEqual([result.ok, result.error], [false, 'unsaved-edits']);
  assert.match(result.message, /new message/);
  assert.equal((await use('addItem', { collection: 'projects', item: linked(REPO) })).error, 'unsaved-edits');
  assert.deepEqual([world.asked.length, session.content.hero.title], [0, 'Hello']);
});

test('a rejected repository stays rejected, and one that waits is not drafted twice', async () => {
  const entry = { repoId: 42, names: ['octo/demo'], itemId: 'repo_42', baseline: null, decidedChangeKeys: [], updatedAt: new Date(T0) };
  await db.doc('github_repos/42').set({ ...entry, status: 'rejected' });
  await db.doc('review_items/repo_42').set(item({ status: 'rejected' }));
  const { use } = await turn();
  const result = await use('draftProjectFromRepo', { url: REPO, force: true });
  assert.deepEqual([result.ok, result.error, linkOf(result)], [false, 'rejected-before', ['/admin.html#review']]);
  assert.match(result.message, /only the owner/i);
  await db.doc('github_repos/42').set({ ...entry, status: 'proposed' });
  await db.doc('review_items/repo_42').set(item());
  assert.equal((await use('draftProjectFromRepo', { url: REPO })).error, 'already-in-review');
  await db.doc('review_items/repo_42').delete();
  await db.doc('github_repos/42').set({ ...entry, status: 'linked' });
  assert.equal((await use('draftProjectFromRepo', { url: REPO })).error, 'handled-before');
  await db.doc('github_repos/42').set({ repoId: 42, claim: { id: 'x', until: new Date(T0 + MIN) } });
  assert.equal((await use('draftProjectFromRepo', { url: REPO })).error, 'being-drafted');
  assert.equal(world.prompts, 0);
});

test('failures are told in fixed words', async () => {
  const { use } = await turn();
  for (const url of ['https://github.com/octo', 'https://gist.github.com/octo/abc', 'https://github.com/octo/gone', undefined]) {
    assert.equal((await use('draftProjectFromRepo', { url })).error, 'github-not-found');
  }
  world.github = () => answer(500);
  const down = await use('draftProjectFromRepo', { url: REPO });
  assert.equal(down.error, 'github-unavailable');
  world.github = null;
  world.capOk = false;
  assert.equal((await use('draftProjectFromRepo', { url: REPO })).error, 'daily-limit');
  const broken = await turn({ automation: automation({ checkCap: async () => { throw new Error('SECRET-1'); } }) });
  const internal = await broken.use('draftProjectFromRepo', { url: REPO });
  assert.equal(internal.error, 'internal');
  const none = await turn({ automation: undefined });
  assert.equal((await none.use('listWorkflows')).error, 'not-available');
  assert.ok(!/RAW GITHUB|SECRET/.test(JSON.stringify([down, internal, logs])));
});

/* ---------- ways to add a project ---------- */

test('addItem with a repository link goes to Review and leaves the draft alone', async () => {
  const { use, session } = await turn();
  const result = await use('addItem', { collection: 'projects', item: JSON.stringify(linked('www.github.com/octo/demo.git')) });
  assert.deepEqual([result.ok, result.sentToReview, result.item.id], [true, true, 'repo_42']);
  assert.deepEqual([session.dirty, session.changedPaths, session.content.projects], [false, [], SITE]);
});

test('addItem finds the link in any field, and says which shape links have', async () => {
  for (const item of [{ url: REPO, github: REPO }, { links: [{ label: 'GitHub', href: 'https://me@github.com./oct%6F/demo' }] }]) {
    await db.recursiveDelete(db.collection('review_items'));
    await db.recursiveDelete(db.collection('github_repos'));
    const { use, session } = await turn();
    const result = await use('addItem', { collection: 'projects', item: JSON.stringify({ id: 'p9', title: 'Nine', ...item }) });
    assert.deepEqual([result.ok, result.sentToReview, session.dirty], [true, true, false]);
  }
  assert.match(JSON.stringify(ALL_TOOLS.find(({ name }) => name === 'addItem')), /links\?: \[\{label, href\}\]/);
});

test('a repository link with whitespace is found by both routes, wherever it is', async () => {
  const link = (href) => ({ links: [{ label: 'Code', href }] });
  const forms = [
    link(`${REPO}/blob/main/My File.pdf`), link(`${REPO}#read me`), link(`${REPO}?q=a b`), link('https://github.com/oc\nto/de\tmo'), link('ht\ntps://github.com/octo/demo'),
    link(`  ${REPO}\n`), link(`\u0000\u001f${REPO} `), link(`${REPO} `), link(`${REPO}%20`), link('https://me@github.com/octo/demo/100% done.pdf'),
    link('github.com/octo/demo/blob/main/My File.pdf'), link('//github.com/octo/demo/My File.pdf'), link('git@github.com:octo/demo.git '),
    { links: ['github.com/octo/demo/My File.pdf'] },
    ...['url', 'link', 'repo', 'github', 'source'].map((field) => ({ [field]: 'github.com/octo/demo/My File.pdf' })),
    { desc: `${REPO} is the code` }, { desc: `${REPO}, which is the code` }, { desc: `${REPO}. The code` }, { desc: `${REPO}\n\nThe code` }, { desc: ` //github.com/octo/demo is the code` },
  ];
  for (const form of forms) {
    const label = JSON.stringify(form);
    const item = JSON.stringify({ id: 'p9', title: 'Nine', ...form });
    for (const name of ['review_items', 'github_repos']) await db.recursiveDelete(db.collection(name));
    const adding = await turn();
    const added = await adding.use('addItem', { collection: 'projects', item });
    assert.deepEqual([added.ok, added.sentToReview, adding.session.dirty, await reviewIds()], [true, true, false, ['repo_42']], label);
    const setting = await turn();
    assert.equal((await setting.use('setContentPath', { path: 'projects.2', value: item })).error, 'github-project-needs-review', label);
    assert.deepEqual([setting.session.dirty, setting.session.content.projects], [false, SITE], label);
  }
});

test('texts that only mention a repository, pictures and pages of GitHub itself are no link', async () => {
  const { use, session } = await turn();
  const item = {
    id: 'p3', title: 'Three', tags: ['a'], desc: 'github.com/octo/demo/ holds the code. See https://github.com/octo/demo',
    image: 'https://github.com/octo/demo/raw/main/a.png', gallery: 'https://github.com/octo/demo/raw/main/b.png',
    links: ['enterprise/contact', 'solutions/x', 'resources/x', 'security/x', 'login/oauth', 'search/advanced', 'orgs/acme', 'features/actions', 'octo'].map((path) => ({ label: 'x', href: `https://github.com/${path}` })),
  };
  assert.equal((await use('addItem', { collection: 'projects', item })).ok, true);
  assert.equal(session.content.projects.length, 3);
  assert.equal(world.asked.length, 0);
});

test('addItem in inbox mode neither adds nor drafts a repository', async () => {
  const { use, session } = await turn({ inboxMode: true });
  const result = await use('addItem', { collection: 'projects', item: linked(REPO) });
  assert.deepEqual([result.ok, result.error], [false, 'github-project-needs-review']);
  assert.deepEqual([world.asked.length, session.dirty], [0, false]);
});

test('every other way to add a repository project is refused and changes nothing', async () => {
  for (const [path, value] of [
    ['projects', [...SITE, linked(REPO)]],
    ['projects', [linked('github.com/octo/demo')]],
    ['projects', { 0: linked(REPO) }],
    ['projects', [...SITE, linked(REPO, { id: 'p2' })]], // an ID that is taken
    ['projects', [...SITE, linked('https://github.com/octo/one')]], // a repository linked by another
    ['projects', [...SITE, { id: 'p9', title: 'Nine', links: [REPO] }]],
    ['projects', [...SITE, { id: 'p9', title: 'Nine', links: [{ label: 'Code', url: `${REPO}/blob/main/x.md` }] }]],
    // Outside `links`, or written so that the shared parser does not read it.
    ...['url', 'github', 'repo', 'link', 'href', 'desc'].map((field) => ['projects.2', { id: 'p9', title: 'Nine', [field]: REPO }]),
    ['projects.1', { id: 'p9', title: 'Nine', repo: REPO, url: REPO, link: REPO }],
    ['projects.2', { id: 'p9', title: 'Nine', meta: { code: [{ at: ` ${REPO} ` }] } }],
    ...['https://me@github.com/octo/demo', 'me:pw@github.com/octo/demo', 'https://github.com./octo/demo', 'https://github.com/oct%6F/demo', 'https://github.com//octo/demo',
      'https:/github.com/octo/demo', 'git@github.com:octo/demo.git', 'ssh://git@github.com/octo/demo.git', '//github.com/octo/demo',
    ].map((href) => ['projects.2', linked(href)]),
    ['projects.2', linked(REPO)],
    ['projects.7', linked(REPO)],
    ['projects.1', linked(REPO)], // in the place of another project
    ['projects.2.links.0.href', REPO],
    ['.projects.2.', linked(REPO)],
    ['', { projects: [linked(REPO)] }],
    ['.', { projects: [linked(REPO)] }],
  ]) {
    const { use, session } = await turn();
    const result = await use('setContentPath', { path, value: typeof value === 'string' ? value : JSON.stringify(value) });
    const label = JSON.stringify([path, value]);
    assert.equal(result.ok, false, label);
    if (path.replaceAll('.', '')) {
      assert.equal(result.error, 'github-project-needs-review', label);
      assert.match(result.message, /draftProjectFromRepo/);
    }
    assert.deepEqual([session.dirty, session.changedPaths, session.pathBefore, session.content.projects], [false, [], {}, SITE], label);
  }
  assert.equal(world.asked.length, 0);
});

test('a project cannot be added first and get its repository link in the same turn', async () => {
  const { use, session } = await turn();
  assert.equal((await use('addItem', { collection: 'projects', item: { id: 'p9', title: 'Nine', desc: 'x', tags: ['a'] } })).ok, true);
  const added = session.content.projects;
  const result = await use('setContentPath', { path: 'projects.2.links', value: JSON.stringify([{ label: 'GitHub', href: REPO }]) });
  assert.equal(result.error, 'github-project-needs-review');
  assert.deepEqual([session.content.projects, session.changedPaths, session.dirty], [added, ['projects'], true]);
  assert.equal((await use('setContentPath', { path: 'projects.2.links', value: '[{"label":"Live","href":"https://nine.test"}]' })).ok, true);
});

test('projects without a repository, and edits of existing ones, work as before', async () => {
  const { use, session } = await turn();
  const ok = async (name, args) => assert.equal((await use(name, args)).ok, true, JSON.stringify([name, args]));
  await ok('addItem', { collection: 'projects', item: { id: 'p3', title: 'Three', links: [{ label: 'Me', href: 'https://github.com/octo' }, { label: 'Gist', href: 'https://gist.github.com/octo/abc' }, { label: 'Org', href: 'https://github.com/orgs/acme' }] } });
  await ok('setContentPath', { path: 'projects.0.title', value: 'Uno' });
  await ok('setContentPath', { path: 'projects.1.links', value: JSON.stringify([{ label: 'GitHub', href: REPO }]) }); // an edit
  await ok('setContentPath', { path: 'projects.0', value: '{"desc":"New"}' });
  await ok('reorder', { collection: 'projects', order: ['p3', 'p2', 'p1'] });
  await ok('setProjectImage', { id: 'p1', slot: 'thumb', source: 'assets/a.png' });
  await ok('setContentPath', { path: 'projects', value: JSON.stringify([...session.content.projects].reverse()) });
  const [first] = session.content.projects;
  await ok('removeItem', { collection: 'projects', id: first.id });
  await ok('setContentPath', { path: 'projects', value: JSON.stringify([...session.content.projects, first]) });
  await ok('setContentPath', { path: 'hero.title', value: 'Hello' });
  assert.deepEqual(session.content.projects.map(({ id }) => id).sort(), ['p1', 'p2', 'p3']);
  assert.equal(world.asked.length, 0);
});

test('an ID freed in this turn does not stand for a new project', async () => {
  const { use, session } = await turn();
  const [one] = SITE;
  assert.equal((await use('removeItem', { collection: 'projects', id: 'p1' })).ok, true);
  const refused = await use('setContentPath', { path: 'projects', value: JSON.stringify([SITE[1], linked(REPO, { id: 'p1' })]) });
  assert.equal(refused.error, 'github-project-needs-review');
  assert.deepEqual(session.content.projects, [SITE[1]]);
  // The project itself can come back.
  assert.equal((await use('setContentPath', { path: 'projects', value: JSON.stringify([SITE[1], one]) })).ok, true);
});

test('renaming a project that got its link in this turn is left for a new message', async () => {
  const { use } = await turn();
  assert.equal((await use('setContentPath', { path: 'projects.1.links', value: JSON.stringify([{ label: 'GitHub', href: REPO }]) })).ok, true);
  const result = await use('setContentPath', { path: 'projects.1.id', value: 'zwei' });
  assert.equal(result.error, 'github-project-needs-review');
  assert.match(result.message, /already exists.*new message/);
});

test('after a sync, a repository project that was in the draft can be put back', async () => {
  await db.doc('content/published').set({ content: { projects: [linked(REPO)] } });
  const { use, session } = await turn();
  assert.equal((await use('syncDraftFromPublished')).ok, true);
  assert.equal((await use('setContentPath', { path: 'projects', value: JSON.stringify([...session.content.projects, SITE[0]]) })).ok, true);
  const other = linked('https://github.com/octo/two', { id: 'p1' });
  assert.equal((await use('setContentPath', { path: 'projects', value: JSON.stringify([linked(REPO), SITE[0], { ...other, id: 'p8' }]) })).error, 'github-project-needs-review');
  assert.deepEqual(session.content.projects.map(({ id }) => id), ['p9', 'p1']);
});

test('syncing from published and undoing can bring repository projects back', async () => {
  await db.doc('content/published').set({ content: { projects: [linked(REPO)] } });
  const two = linked('https://github.com/octo/two', { id: 'two', title: 'Repo two' });
  await db.doc('content/draft').set({ content: { projects: [...SITE, two] }, updatedAt: new Date(T0) });
  const earlier = await turn();
  assert.equal((await earlier.use('removeItem', { collection: 'projects', id: 'two' })).ok, true);
  assert.equal((await earlier.session.commit()).ok, true);
  const { use, session } = await turn();
  assert.equal((await use('syncDraftFromPublished')).ok, true);
  assert.equal((await use('setContentPath', { path: 'projects.0.title', value: 'Neun' })).ok, true);
  assert.deepEqual(session.content.projects.map(({ title }) => title), ['Neun']);
  assert.equal((await use('undoLastChange')).ok, true);
  assert.deepEqual(session.content.projects.map(({ title }) => title).sort(), ['Neun', 'Repo two']);
  assert.equal((await use('setContentPath', { path: 'projects.1.desc', value: 'x' })).ok, true);
});

test('newGithubProjects tells new projects from moved and edited ones', () => {
  const plain = { title: 'No ID', links: [] };
  const ids = (list) => list.map(({ id, title }) => id || title);
  assert.deepEqual(ids(newGithubProjects(SITE, [...SITE].reverse())), []);
  assert.deepEqual(ids(newGithubProjects(SITE, [{ ...SITE[1], links: [{ href: REPO }] }])), []);
  assert.deepEqual(ids(newGithubProjects([plain], [{ ...plain, links: [{ href: REPO }] }])), []);
  assert.deepEqual(ids(newGithubProjects([{ id: 'a', links: SITE[0].links }], [{ id: 'b', links: SITE[0].links }])), []);
  assert.deepEqual(ids(newGithubProjects([], [linked('http://github.com/octo/demo.git/'), plain])), ['p9']);
  assert.deepEqual(ids(newGithubProjects(undefined, [null, 'x', linked(REPO)])), ['p9']);
  assert.deepEqual(newGithubProjects(SITE, undefined), []);
});

/* ---------- a whole turn ---------- */

test('a turn hands its time, mode and automation to the tools', async (t) => {
  const { generate } = providers;
  t.after(() => { providers.generate = generate; });
  const asked = [];
  const runTurn = (calls, over = {}) => {
    const answers = [{ text: '', toolCalls: calls.map((call, i) => ({ id: `c${i}`, ...call })) }, { text: 'Done.', toolCalls: [] }];
    providers.generate = async (_, request) => { asked.push(request); return answers.shift(); };
    return runAgentTurn({
      db, FieldValue, agentConfig: { active: 'fake', byProvider: { fake: { model: 'm' } } }, providerKey: 'k', providerCatalog: { fake: { endpoint: '' } },
      message: 'go', chatId: 't', settings: {}, automation: automation({ now: () => new Date() }), endsAt: Date.now() + 9 * MIN, ...over,
    });
  };
  const add = { name: 'addItem', args: { collection: 'projects', item: linked(REPO) } };
  const done = await runTurn([add, { name: 'listReviewItems', args: {} }]);
  assert.equal(done.status, 200);
  assert.deepEqual(done.body.toolCalls.map(({ result }) => result.ok), [true, true]);
  assert.deepEqual([done.body.changedPaths, (await read('content/draft')).content.projects], [[], SITE]);
  assert.match(asked[0].systemPrompt, /wait in Review/);
  assert.match(asked[0].systemPrompt, /off until the owner/);

  const late = await runTurn([{ name: 'draftProjectFromRepo', args: { url: REPO } }], { endsAt: Date.now() + MIN });
  assert.equal(late.body.toolCalls[0].result.error, 'not-enough-time');

  asked.length = 0;
  const inbox = await runTurn([add, { name: 'createWorkflow', args: { name: 'X', schedule: DAILY } }], { inboxMode: true });
  assert.deepEqual(inbox.body.toolCalls.map(({ result }) => result.error), ['github-project-needs-review', 'unknown-tool']);
  assert.ok(!NEW_TOOLS.some((name) => asked[0].tools.some((tool) => tool.name === name) || asked[0].systemPrompt.includes(name)));
});

test('a turn that fails after drafting names the draft that waits in Review', async (t) => {
  const { generate } = providers;
  t.after(() => { providers.generate = generate; });
  const run = (answers) => {
    providers.generate = async () => { const next = answers.shift(); if (next instanceof Error) throw next; return typeof next === 'function' ? next() : next; };
    return runAgentTurn({
      db, FieldValue, agentConfig: { active: 'fake', byProvider: { fake: { model: 'm' } } }, providerKey: 'k', providerCatalog: { fake: { endpoint: '' } },
      message: 'go', chatId: 't', settings: {}, automation: automation({ now: () => new Date() }), endsAt: Date.now() + 9 * MIN,
    });
  };
  const draft = { text: '', toolCalls: [{ id: 'a', name: 'draftProjectFromRepo', args: { url: REPO } }] };
  const down = await run([draft, new Error('Provider is down.')]);
  assert.deepEqual([down.status, down.body.error, down.body.reviewItem], [502, 'provider-error', { id: 'repo_42', title: 'Model title' }]);
  assert.match(down.body.message, /^Provider is down\. .*"Model title".*waits in Review/);

  for (const name of ['review_items', 'github_repos']) await db.recursiveDelete(db.collection(name));
  const edit = { text: '', toolCalls: [{ id: 'b', name: 'setContentPath', args: { path: 'hero.title', value: 'Hello' } }] };
  // The owner saves while the turn runs.
  const save = async () => { await db.doc('content/draft').update({ updatedAt: new Date(T0 + MIN) }); return edit; };
  const stale = await run([draft, save, { text: 'Done.', toolCalls: [] }]);
  assert.deepEqual([stale.status, stale.body.error, stale.body.reviewItem], [409, 'stale-draft', { id: 'repo_42', title: 'Model title' }]);
  assert.match(stale.body.message, /waits in Review/);

  const quiet = await run([new Error('Provider is down.')]);
  assert.deepEqual([quiet.body.message, quiet.body.reviewItem], ['Provider is down.', undefined]);
});
