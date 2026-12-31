// Running workflows against the Firestore emulator, with a fake GitHub, model and clock.
// Run: npm run test:automation:emu
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { runWorkflow, runDue } = require('../../functions/automation/runner');
const { saveWorkflow } = require('../../functions/automation/workflow-store');
const { TEMPLATES } = require('../../functions/automation/workflow-schema');
const { createAutomationHandler } = require('../../functions/automation/endpoint');
const { changeKeyOf } = require('../../functions/automation/project-changes');
const { rawRepo } = require('./fake-github.cjs');

const functionsRequire = createRequire(require.resolve('../../functions/index.js'));
const { initializeApp, deleteApp } = functionsRequire('firebase-admin/app');
const { getFirestore, FieldValue } = functionsRequire('firebase-admin/firestore');

const T0 = new Date('2026-12-26T00:00:00Z').getTime(); // 05:30 in India
const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const COLLECTIONS = ['workflows', 'workflow_runs', 'review_items', 'github_repos', 'github_accounts', 'server_secrets', 'content'];

let app, db, clock, logs, world;

before(() => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'run through npm run test:automation:emu');
  app = initializeApp({ projectId: 'demo-amritos' }, 'runner-test');
  db = getFirestore(app);
});
after(async () => { await deleteApp(app); });

beforeEach(async () => {
  clock = T0;
  logs = [];
  process.env.GITHUB_OAUTH_CLIENT_ID = 'cid';
  // lists: account -> affiliation (or 'public' for a watched one) -> raw repositories or a status
  world = { lists: {}, commits: {}, repos: {}, releases: {}, refused: new Set(), asked: [], prompts: [], capLeft: 1000, onDraft: null, status: null, images: {} };
  for (const name of COLLECTIONS) await db.recursiveDelete(db.collection(name));
  await db.doc('content/draft').set({ content: { projects: [], expertise: [] } });
});

afterEach(() => { if (world.failed) throw world.failed; });

/* ---------- fakes and seeds ---------- */

const answer = (status, headers = {}) => new Response('{}', { status, headers });
const LIMITED = () => answer(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(T0 / 1000 + 3600) });

async function fetchImpl(input, init = {}) {
  const url = new URL(input);
  const token = (new Headers(init.headers).get('authorization') || '').replace('Bearer ', '');
  const call = { path: url.pathname, query: url.searchParams, token };
  world.asked.push(call);
  if (url.host === 'github.com') return world.renew();
  if (url.host !== 'api.github.com') {
    const image = world.images[url.pathname];
    return image ? new Response(image) : answer(404);
  }
  if (token && world.refused.has(token)) return answer(401);
  const special = world.status && await world.status(call);
  if (special) return special;
  const [, root, owner, name, rest] = url.pathname.split('/');
  if (root === 'user' || root === 'users') {
    const list = root === 'user'
      ? world.lists[token.replace(/^TOKEN-|-\d+$/g, '')][url.searchParams.get('affiliation')]
      : world.lists[owner].public;
    return typeof list === 'number' ? answer(list) : Response.json(list || []);
  }
  if (rest === 'commits') return Response.json((world.commits[`${owner}/${name}`] || []).includes(url.searchParams.get('author')) ? [{}] : []);
  if (rest === 'languages') return Response.json({ CSS: 1 });
  if (rest === 'releases') {
    const release = world.releases[`${owner}/${name}`] || 404;
    return typeof release === 'number' ? answer(release) : Response.json({ tag_name: release, body: 'README WORDS' });
  }
  if (rest === 'git') return Response.json({ tree: world.tree || [] });
  if (rest) return answer(404);
  const found = world.repos[`${owner}/${name}`] || 404;
  return typeof found === 'number' ? answer(found) : Response.json(found);
}

const bucket = { name: 'demo.appspot.com', file: () => ({ save: async () => {}, delete: async () => {} }) };

const deps = (over = {}) => ({
  db, FieldValue, bucket, fetchImpl, now: () => new Date(clock), alog: (...entry) => logs.push(entry),
  checkCap: async () => { world.capLeft -= 1; return { ok: world.capLeft >= 0 }; },
  generateDraft: async (prompt) => {
    world.prompts.push(prompt);
    // A failing draft is not fatal to a run, so a failed check in onDraft is kept for afterEach.
    try {
      if (world.onDraft) await world.onDraft(world.prompts.length);
    } catch (error) {
      world.failed = world.failed || error;
    }
    return JSON.stringify({ title: `Title ${world.prompts.length}`, desc: 'MODELTEXT', cat: 'Web', type: '.app', tags: [], skills: [] });
  },
  atOnce: 1, // most tests are about what happens in which order; PARALLEL is the real setting
  ...over,
});
const PARALLEL = { atOnce: undefined };

// Repository n; a higher number was pushed to more recently.
const raw = (n, over = {}) => rawRepo({
  id: n, full_name: `octo/r${n}`, name: `r${n}`, html_url: `https://github.com/octo/r${n}`, description: 'README WORDS',
  pushed_at: new Date(T0 - 100 * DAY + n * HOUR).toISOString(), ...over,
});
const many = (count, from = 1) => Array.from({ length: count }, (_, i) => raw(from + i));

async function account(login, kind = 'signed-in', over = {}) {
  await db.doc(`github_accounts/${login}`).set({ login, avatarUrl: '', kind, status: 'ok', ...over });
  if (kind === 'signed-in') await secret(login);
}
const secret = (login, over = {}) => db.doc(`server_secrets/github_${login}`).set({
  kind: 'token', accessToken: `TOKEN-${login}`, refreshToken: null, expiresAt: null, refreshLease: null, ...over,
});

const steps = ({ limit = 10, find = {}, images = { maxCandidates: 8 }, guidance = '', type = 'github.findRepos' } = {}) => [
  { type, params: find }, { type: 'filter.known', params: {} },
  ...(images ? [{ type: 'images.collect', params: images }] : []),
  { type: 'ai.draftProject', params: { guidance } }, { type: 'review.submit', params: { limit } },
];
const input = (settings, over = {}) => ({ name: 'Mine', enabled: false, schedule: { kind: 'daily', hour: 6 }, steps: steps(settings), ...over });
// A stored workflow, as the page leaves it.
async function workflow(settings, over = {}, id = 'wf') {
  await db.doc(`workflows/${id}`).set({
    ...input(settings), schedule: { kind: 'daily', hour: 6, weekday: null }, createdBy: 'owner', nextRunAt: null, leaseUntil: null, leaseId: null, lastRun: null, ...over,
  });
  return id;
}

const read = async (path) => (await db.doc(path).get()).data();
const ids = async (name) => (await db.collection(name).get()).docs.map((doc) => doc.id).sort();
const run = (id = 'wf', use = deps()) => runWorkflow(use, { id, trigger: 'manual' });
const call = (action, body = {}, use = deps()) => createAutomationHandler(use)({ action, ...body });
async function refuses(action, body, error, status) {
  const res = await call(action, body);
  assert.deepEqual([res.status, res.body.error], [status, error]);
  assert.ok(res.body.message.length > 10);
  return res.body;
}
const numbers = ({ ok, found, known, created, failed, left, stoppedBy }) => ({ ok, found, known, created, failed: failed.length, left, stoppedBy });
const askedFor = (pattern) => world.asked.filter(({ path }) => pattern.test(path));

/* ---------- finding and drafting ---------- */

test('several repositories at a time, never more than the limit of the workflow', async () => {
  await account('octo');
  await workflow({ limit: 7 });
  world.lists.octo = { owner: many(12) };
  let now = 0;
  const seen = [];
  const { generateDraft, ...rest } = deps(PARALLEL);
  const use = { ...rest, generateDraft: async (prompt) => {
    now += 1;
    seen.push(now);
    await new Promise((done) => { setTimeout(done, 60); });
    now -= 1;
    return generateDraft(prompt);
  } };
  assert.deepEqual(numbers(await run('wf', use)), { ok: true, found: 12, known: 0, created: 7, failed: 0, left: 5, stoppedBy: 'limit' });
  assert.equal(world.prompts.length, 7);
  assert.ok(Math.max(...seen) >= 3 && Math.max(...seen) <= 5, String(seen));
  assert.deepEqual(await ids('review_items'), [6, 7, 8, 9, 10, 11, 12].map((n) => `repo_${n}`).sort());
  assert.deepEqual(numbers(await run('wf', use)), { ok: true, found: 12, known: 7, created: 5, failed: 0, left: 0, stoppedBy: null });
});

test('a failing AI stops several at a time after three, and unused AI turns are few', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: many(9) };
  let calls = 0;
  const result = await run('wf', deps({ ...PARALLEL, generateDraft: async () => { calls += 1; throw new Error('KEY refused'); } }));
  assert.equal(calls, 3);
  assert.equal(world.capLeft, 997);
  assert.equal(result.stoppedBy, 'error');
});

test('a refused sign-in is renewed once for all repositories handled at the same time', async () => {
  await account('bea');
  await account('octo');
  await workflow();
  await secret('bea', { refreshToken: 'R1', expiresAt: new Date(clock + 8 * HOUR) });
  world.lists = { bea: { owner: many(5) }, octo: { owner: [] } };
  world.renew = () => answer(503);
  world.status = ({ path, token }) => (token === 'TOKEN-bea' && path.startsWith('/repos/') ? answer(401) : null);
  const result = await run('wf', deps(PARALLEL));
  assert.equal(askedFor(/access_token/).length, 1);
  assert.deepEqual([result.created, result.left, result.failed.length], [0, 5, 0]);
});

test('ten at most: twelve new repositories take two runs, newest first', async () => {
  await account('octo');
  await workflow({ guidance: 'GUIDEMARK' });
  world.lists.octo = { owner: many(12) };
  const { runId, ...first } = await run();
  assert.deepEqual(first, {
    workflowId: 'wf', trigger: 'manual', startedAt: new Date(T0), finishedAt: new Date(T0), ok: true, found: 12, known: 0, created: 10,
    failed: [], left: 2, stoppedBy: 'limit',
    summary: 'Added 10 repositories to Review, the limit set for one run; 2 are left for the next run.',
  });
  assert.deepEqual(await ids('review_items'), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => `repo_${n}`).sort());
  const stored = await read(`workflow_runs/${runId}`);
  assert.deepEqual({ ...stored, startedAt: 0, finishedAt: 0 }, { ...first, startedAt: 0, finishedAt: 0 });
  const saved = await read('workflows/wf');
  assert.deepEqual([saved.leaseUntil, saved.leaseId, saved.nextRunAt], [null, null, null]);
  assert.deepEqual({ ...saved.lastRun, at: saved.lastRun.at.toMillis() }, { runId, at: T0, ok: true, summary: first.summary });
  const item = await read('review_items/repo_12');
  assert.deepEqual([item.relationship, item.workflowId, item.status], ['owner', 'wf', 'pending']);
  assert.ok(world.prompts[0].systemPrompt.includes('GUIDEMARK'));

  assert.deepEqual(numbers(await run()), { ok: true, found: 12, known: 10, created: 2, failed: 0, left: 0, stoppedBy: null });
  const [asked, turns] = [world.prompts.length, world.capLeft];
  const third = await run();
  assert.deepEqual(numbers(third), { ok: true, found: 12, known: 12, created: 0, failed: 0, left: 0, stoppedBy: null });
  assert.equal(third.summary, 'Nothing new to add to Review.');
  // Known repositories cost neither the model nor a turn, nor a look at the repository.
  assert.deepEqual([world.prompts.length, world.capLeft, askedFor(/readme/).length], [asked, turns, 12]);
});

test('rejected repositories and those on the site count as known', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: many(3) };
  await db.doc('github_repos/1').set({ repoId: 1, names: ['octo/r1'], status: 'rejected', itemId: 'repo_1', baseline: null, decidedChangeKeys: [], updatedAt: new Date(T0) });
  await db.doc('content/draft').set({ content: { expertise: [], projects: [{ id: 'p', title: 'P', links: [{ label: 'GitHub', href: 'https://github.com/octo/r2' }] }] } });
  world.repos['octo/r2'] = raw(2);
  assert.deepEqual(numbers(await run()), { ok: true, found: 3, known: 2, created: 1, failed: 0, left: 0, stoppedBy: null });
  assert.equal(world.prompts.length, 1);
});

test('a repository being drafted elsewhere counts as known, not as failed', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: many(2) };
  await db.doc('github_repos/2').set({ repoId: 2, claim: { id: 'x', until: new Date(T0 + MIN) } });
  assert.deepEqual(numbers(await run()), { ok: true, found: 2, known: 1, created: 1, failed: 0, left: 0, stoppedBy: null });
});

test('one failing repository is listed, and the others are created', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: [...many(3), raw(4, { full_name: 'octo/../x' })] };
  const result = await run('wf', deps({
    generateDraft: deps().generateDraft,
    checkCap: async () => { world.capLeft -= 1; if (world.capLeft === 998) throw new Error('README WORDS TOKEN-octo'); return { ok: true }; },
  }));
  assert.deepEqual(numbers(result), { ok: true, found: 4, known: 0, created: 2, failed: 2, left: 0, stoppedBy: null });
  assert.deepEqual(result.failed.map(({ repo }) => repo), ['octo/../x', 'octo/r2']); // the first one's turn went to number 3
  assert.ok(result.failed.every(({ message }) => /^[A-Z].*\.$/.test(message)));
  assert.equal(result.summary, 'Added 2 repositories to Review; 2 could not be handled.');
  assert.ok(!/README|TOKEN|MODELTEXT/.test(JSON.stringify([result, logs, await read(`workflow_runs/${result.runId}`)])));
});

test('settings narrow what is found', async () => {
  await account('octo');
  world.lists.octo = {
    owner: [
      raw(1, { fork: true }), raw(2, { archived: true }), raw(3, { name: 'My-Tool' }), raw(4, { topics: ['web'] }),
      raw(5, { pushed_at: new Date(T0 - 5 * DAY).toISOString() }), raw(6, { pushed_at: null }), raw(7, { private: true }),
    ],
    collaborator: [raw(8)],
  };
  for (const [find, expected] of [
    [{}, [3, 4, 5, 6, 8]],
    [{ forks: true, archived: true, relationship: ['owner'] }, [1, 2, 3, 4, 5, 6]],
    [{ nameContains: 'tOOl' }, [3]],
    [{ topics: ['cli', 'web'] }, [4]],
    [{ pushedWithinDays: 5 }, [5]],
    [{ relationship: ['collaborator'] }, [8]],
  ]) {
    for (const name of ['review_items', 'github_repos']) await db.recursiveDelete(db.collection(name));
    // rawRepo has the topic 'web'; only number 4 keeps it here.
    for (const one of [...world.lists.octo.owner, ...world.lists.octo.collaborator]) if (one.id !== 4) one.topics = [];
    await workflow({ find });
    assert.equal((await run()).found, expected.length, JSON.stringify(find));
    assert.deepEqual(await ids('review_items'), expected.map((n) => `repo_${n}`));
  }
});

test('organisation repositories count only with own commits', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { organization_member: [raw(1), raw(2)] };
  world.commits['octo/r1'] = ['octo'];
  assert.deepEqual(numbers(await run()), { ok: true, found: 1, known: 0, created: 1, failed: 0, left: 0, stoppedBy: null });
  assert.equal((await read('review_items/repo_1')).relationship, 'organization_member');
});

test('a repository found through two accounts is handled once, with the closest relationship', async () => {
  await account('bea');
  await account('octo');
  await account('org', 'watched');
  await workflow();
  world.lists.octo = { owner: [raw(1)], collaborator: [raw(2)], organization_member: [raw(2), raw(3), raw(4)] };
  world.lists.bea = { collaborator: [raw(1)], organization_member: [raw(2), raw(3)] };
  world.lists.org = { public: [raw(3), raw(4), raw(5)] };
  world.commits['octo/r3'] = ['octo'];
  assert.deepEqual(numbers(await run()), { ok: true, found: 5, known: 0, created: 5, failed: 0, left: 0, stoppedBy: null });
  const relationships = [];
  for (const n of [1, 2, 3, 4, 5]) relationships.push((await read(`review_items/repo_${n}`)).relationship);
  // Number 4 has no own commits, but its organisation is watched by name.
  assert.deepEqual(relationships, ['owner', 'collaborator', 'organization_member', 'watched', 'watched']);
  // Each was read with the client of the account it came through.
  const tokenFor = (n) => askedFor(new RegExp(`/r${n}/readme$`)).map(({ token }) => token);
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => tokenFor(n)), [['TOKEN-octo'], ['TOKEN-octo'], ['TOKEN-octo'], [''], ['']]);
});

test('only the chosen accounts are used', async () => {
  await account('octo');
  await account('bea');
  await workflow({ find: { accounts: ['bea', 'gone'] } });
  world.lists.bea = { owner: [raw(1)] };
  const result = await run();
  assert.deepEqual(numbers(result), { ok: false, found: 1, known: 0, created: 1, failed: 0, left: 0, stoppedBy: null });
  assert.equal(result.summary, 'Added 1 repository to Review; gone is not connected.');
  assert.ok(world.asked.every(({ token }) => token !== 'TOKEN-octo'));
});

test('without images.collect no image is downloaded', async () => {
  await account('octo');
  world.lists.octo = { owner: [raw(1)] };
  world.tree = [{ type: 'blob', path: 'logo.png', size: 9 }];
  // Images stop at a deadline on the real clock.
  const now = Date.now();
  const use = deps({ now: () => new Date(now) });
  await workflow({ images: null });
  assert.equal((await run('wf', use)).created, 1);
  assert.deepEqual([askedFor(/logo\.png/).length, askedFor(/git\/trees/).length], [0, 0]);
  assert.deepEqual((await read('review_items/repo_1')).flags, ['needs-images']);
  for (const name of ['review_items', 'github_repos']) await db.recursiveDelete(db.collection(name));
  await workflow({ images: { maxCandidates: 1 } });
  await run('wf', use);
  assert.equal(askedFor(/logo\.png/).length, 1);
  // One minute for the images, counted from when the repository was started.
  for (const name of ['review_items', 'github_repos']) await db.recursiveDelete(db.collection(name));
  await run('wf', deps({ now: () => new Date(now - 2 * MIN) }));
  assert.equal(askedFor(/logo\.png/).length, 1);
});

/* ---------- stopping early ---------- */

test('a rate limit keeps what was created and stops', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: many(5) };
  world.status = ({ path }) => (path === '/repos/octo/r2/readme' ? LIMITED() : null);
  const result = await run();
  assert.deepEqual(numbers(result), { ok: false, found: 5, known: 0, created: 3, failed: 0, left: 2, stoppedBy: 'rate-limit' });
  assert.equal(result.summary, 'Added 3 repositories to Review; GitHub is limiting requests; 2 are left for the next run.');
  assert.equal((await read('github_accounts/octo')).status, 'ok');
});

test('a project link GitHub cannot confirm stops the run at once', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: many(4) };
  await db.doc('content/draft').set({ content: { expertise: [], projects: [{ id: 'p', title: 'P', links: [{ label: 'GitHub', href: 'https://github.com/else/where' }] }] } });
  world.repos['else/where'] = 503;
  assert.deepEqual(numbers(await run()), { ok: false, found: 4, known: 0, created: 0, failed: 0, left: 4, stoppedBy: 'github' });
  assert.equal(askedFor(/else\/where/).length, 1);
  assert.deepEqual([world.prompts.length, (await read('github_accounts/octo')).status], [0, 'ok']);
});

test('the daily AI limit stops the run', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: many(3) };
  world.capLeft = 1;
  const result = await run();
  assert.deepEqual(numbers(result), { ok: true, found: 3, known: 0, created: 1, failed: 0, left: 2, stoppedBy: 'cap' });
  assert.equal(result.summary, 'Added 1 repository to Review; the daily AI limit was reached; 2 are left for the next run.');
});

test('no repository is started after 240 seconds', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: many(5) };
  world.onDraft = (n) => { clock += n === 1 ? 239e3 : 1e3; };
  assert.deepEqual(numbers(await run()), { ok: true, found: 5, known: 0, created: 2, failed: 0, left: 3, stoppedBy: 'time' });
});

test('a commit check GitHub refuses fails only that repository', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { organization_member: [raw(1), raw(2)] };
  world.commits['octo/r1'] = ['octo'];
  world.status = ({ path }) => (path === '/repos/octo/r2/commits' ? answer(500) : null);
  assert.deepEqual(numbers(await run()), { ok: true, found: 2, known: 0, created: 1, failed: 1, left: 0, stoppedBy: null });
});

test('a repository GitHub never answers for is listed, and does not hold up the older ones', async () => {
  await account('octo');
  world.lists.octo = { owner: many(3) };
  for (const [part, reply] of [
    ['readme', () => answer(503)], ['readme', () => answer(451)], ['languages', () => new Response('no json')],
    ['languages', () => { throw new Error('timeout'); }], ['languages', () => answer(404)],
  ]) {
    for (const name of ['review_items', 'github_repos']) await db.recursiveDelete(db.collection(name));
    await workflow();
    world.status = ({ path }) => (path === `/repos/octo/r3/${part}` ? reply() : null);
    const result = await run();
    assert.deepEqual(numbers(result), { ok: true, found: 3, known: 0, created: 2, failed: 1, left: 0, stoppedBy: null });
    assert.equal(result.failed[0].repo, 'octo/r3');
  }
});

test('three outages in a row stop the run; a refusal neither counts nor resets, an answer resets', async () => {
  await account('octo');
  // Newest first: x outage, t timeout, 8 a 408, p permanent refusal, . fine
  for (const [plan, expected] of [
    ['xt8..', { ok: false, created: 0, failed: 3, left: 2, stoppedBy: 'github' }],
    ['xpxx.', { ok: false, created: 0, failed: 4, left: 1, stoppedBy: 'github' }],
    ['ppppp.', { ok: true, created: 1, failed: 5, left: 0, stoppedBy: null }],
    ['xx.xx.', { ok: true, created: 2, failed: 4, left: 0, stoppedBy: null }],
  ]) {
    for (const name of ['review_items', 'github_repos']) await db.recursiveDelete(db.collection(name));
    await workflow();
    world.lists.octo = { owner: many(plan.length) };
    world.status = ({ path }) => {
      const [, n] = /r(\d+)\/readme/.exec(path) || [];
      const kind = n && plan[plan.length - n];
      if (kind === 't') throw new Error('timeout');
      return { x: answer(503), 8: answer(408), p: answer(403) }[kind] || null;
    };
    assert.deepEqual(numbers(await run()), { found: plan.length, known: 0, ...expected }, plan);
  }
});

test('an outage of the commit checks is not reported as success', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { organization_member: many(30) };
  world.status = ({ path }) => (/commits/.test(path) ? answer(503) : null);
  assert.deepEqual(numbers(await run()), { ok: false, found: 30, known: 0, created: 0, failed: 3, left: 27, stoppedBy: 'github' });
});

test('the daily limit is the reason even when the time is up too', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: many(3) };
  const result = await run('wf', deps({ checkCap: async () => { clock += 241e3; return { ok: false }; } }));
  assert.deepEqual(numbers(result), { ok: true, found: 3, known: 0, created: 0, failed: 0, left: 3, stoppedBy: 'cap' });
});

test('three unexpected errors in a row stop the run, for one AI turn', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: many(8) };
  // A README without its text breaks the client.
  world.status = ({ path }) => (/readme/.test(path) ? Response.json({ encoding: 'base64', path: 'README.md' }) : null);
  const result = await run();
  assert.deepEqual(numbers(result), { ok: false, found: 8, known: 0, created: 0, failed: 3, left: 5, stoppedBy: 'error' });
  assert.equal(result.summary, 'Nothing was added to Review; three repositories in a row failed unexpectedly; 3 could not be handled; 5 are left for the next run.');
  assert.equal(world.capLeft, 999);
  // Two in a row are not enough.
  await workflow();
  world.status = ({ path }) => (/r[13467]\/readme/.test(path) ? Response.json({ encoding: 'base64', path: 'README.md' }) : null);
  world.lists.octo = { owner: [1, 2, 3, 4, 5, 7].map((n) => raw(n)) };
  assert.deepEqual(numbers(await run()), { ok: true, found: 6, known: 0, created: 2, failed: 4, left: 0, stoppedBy: null });
});

// `failing`: the drafts, counted over the whole test, for which the model does not answer.
const failingAt = (failing) => {
  let n = 0;
  return deps({
    generateDraft: async (prompt) => {
      n += 1;
      if (failing(n)) throw new Error('KEY refused');
      return deps().generateDraft(prompt);
    },
  });
};
const AI_DOWN = 'the AI could not draft three in a row, so check its model and key';

test('three failed drafts in a row stop the run and stay in Review; a good one starts the count again', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: many(8) };
  const result = await run('wf', failingAt(() => true));
  assert.deepEqual(numbers(result), { ok: false, found: 8, known: 0, created: 3, failed: 0, left: 5, stoppedBy: 'error' });
  assert.equal(result.summary, `Added 3 repositories to Review; ${AI_DOWN}; 5 are left for the next run.`);
  assert.equal(world.capLeft, 997);
  const items = (await db.collection('review_items').get()).docs.map((doc) => doc.data());
  assert.deepEqual(items.map(({ status, flags }) => [status, flags.includes('draft-failed')]), Array(3).fill(['pending', true]));
  // Two in a row are not enough.
  world.lists.octo = { owner: many(7, 11) };
  assert.deepEqual(numbers(await run('wf', failingAt((n) => n % 3 !== 0))), { ok: true, found: 7, known: 0, created: 7, failed: 0, left: 0, stoppedBy: null });
});

/* ---------- limits and refusals of one account ---------- */

test('a limit on unsigned requests stops all watched accounts, and no signed-in one', async () => {
  await account('aorg', 'watched');
  await account('borg', 'watched');
  await account('octo');
  await workflow();
  world.lists = { aorg: { public: [raw(9), raw(2)] }, borg: { public: [raw(8)] }, octo: { owner: [raw(1), raw(2)] } };
  world.status = ({ path, token }) => (!token && path.startsWith('/repos/') ? LIMITED() : null);
  const result = await run();
  assert.deepEqual(numbers(result), { ok: false, found: 4, known: 0, created: 2, failed: 0, left: 2, stoppedBy: 'rate-limit' });
  assert.equal(result.summary, 'Added 2 repositories to Review; GitHub is limiting requests; 2 are left for the next run.');
  assert.equal(world.asked.filter(({ path, token }) => !token && path.startsWith('/repos/')).length, 1);
  assert.deepEqual(numbers(await run()), { ok: false, found: 4, known: 2, created: 0, failed: 0, left: 2, stoppedBy: 'rate-limit' });
});

test('a limited account whose repositories another one reaches leaves nothing behind', async () => {
  await account('bea');
  await account('octo');
  await workflow();
  world.lists = { bea: { owner: many(2) }, octo: { collaborator: many(2) } };
  world.status = ({ path, token }) => (token === 'TOKEN-bea' && path.startsWith('/repos/') ? LIMITED() : null);
  assert.deepEqual(numbers(await run()), { ok: true, found: 2, known: 0, created: 2, failed: 0, left: 0, stoppedBy: null });
  // Limited after one turn of the daily limit was taken: the other account goes on with it.
  assert.equal(world.capLeft, 998);
});

test('a limit while listing watched accounts skips the other watched ones', async () => {
  await account('aorg', 'watched');
  await account('borg', 'watched');
  await account('octo');
  await workflow();
  world.lists = { octo: { owner: [raw(1)] } };
  world.status = ({ path }) => (path.startsWith('/users/') ? LIMITED() : null);
  const result = await run();
  assert.deepEqual(numbers(result), { ok: false, found: 1, known: 0, created: 1, failed: 0, left: 0, stoppedBy: null });
  assert.equal(result.summary, 'Added 1 repository to Review; GitHub is limiting requests for aorg and borg.');
  assert.equal(askedFor(/^\/users/).length, 1);
});

test('what one account is refused, the next one is asked for', async () => {
  await account('octo');
  await account('org', 'watched');
  // The organisation blocks the app, so only the watched way in works.
  for (const [relationship, blocked] of [['organization_member', /commits/], ['owner', /readme/], ['collaborator', /languages/]]) {
    await workflow();
    world.lists = { octo: { [relationship]: [raw(1)] }, org: { public: [raw(1)] } };
    for (const status of [403, 404, 503]) {
      for (const name of ['review_items', 'github_repos']) await db.recursiveDelete(db.collection(name));
      world.capLeft = 1000;
      world.status = ({ path, token }) => (token && blocked.test(path) ? answer(status) : null);
      // A README may be missing, which is no refusal.
      if (status === 404 && relationship === 'owner') continue;
      assert.deepEqual(numbers(await run()), { ok: true, found: 1, known: 0, created: 1, failed: 0, left: 0, stoppedBy: null }, `${relationship} ${status}`);
      assert.equal((await read('review_items/repo_1')).relationship, 'watched');
      assert.equal(world.capLeft, 999);
    }
    for (const name of ['review_items', 'github_repos']) await db.recursiveDelete(db.collection(name));
    world.status = ({ path }) => (blocked.test(path) || /readme/.test(path) ? answer(403) : null);
    assert.deepEqual(numbers(await run()), { ok: true, found: 1, known: 0, created: 0, failed: 1, left: 0, stoppedBy: null });
  }
});

test('no other account is tried once the time is up', async () => {
  await account('octo');
  await account('org', 'watched');
  await workflow();
  world.lists = { octo: { organization_member: [raw(1)] }, org: { public: [raw(1)] } };
  world.status = ({ path }) => { if (!/commits/.test(path)) return null; clock += 241e3; return answer(403); };
  assert.deepEqual(numbers(await run()), { ok: true, found: 1, known: 0, created: 0, failed: 0, left: 1, stoppedBy: 'time' });
  assert.equal(world.prompts.length, 0);
});

/* ---------- accounts ---------- */

const renewed = (token) => () => Response.json({ access_token: token, refresh_token: 'R2', expires_in: 28800 });

test('a refused token is renewed before the account is given up', async () => {
  const start = async (renew) => {
    for (const name of ['review_items', 'github_repos']) await db.recursiveDelete(db.collection(name));
    await account('octo');
    await secret('octo', { refreshToken: 'R1', expiresAt: new Date(clock + 8 * HOUR) });
    await workflow();
    world.lists.octo = { owner: [raw(1)] };
    world.refused.add('TOKEN-octo');
    world.renew = renew;
    const result = await run();
    return [numbers(result), result.summary, (await read('github_accounts/octo')).status, ((await read('server_secrets/github_octo')) || {}).refreshToken];
  };
  const none = { ok: false, found: 0, known: 0, created: 0, failed: 0, left: 0 };
  assert.deepEqual((await start(renewed('TOKEN-octo-2')))[0], { ok: true, found: 1, known: 0, created: 1, failed: 0, left: 0, stoppedBy: null });
  assert.deepEqual(await start(() => answer(503)), [
    { ...none, stoppedBy: 'github' }, 'Nothing was added to Review; the sign-in of octo could not be renewed.', 'ok', 'R1']);
  assert.deepEqual(await start(() => Response.json({ error: 'bad_refresh_token' })), [
    { ...none, stoppedBy: 'auth' }, 'Nothing was added to Review; octo needs a new sign-in.', 'reconnect', undefined]);
  // GitHub renewed it, so a refusal of the new token says nothing about the sign-in.
  world.refused.add('TOKEN-octo-3');
  assert.deepEqual(await start(renewed('TOKEN-octo-3')), [
    { ...none, stoppedBy: 'auth' }, 'Nothing was added to Review; GitHub did not accept the sign-in of octo.', 'ok', 'R2']);
});

test('a sign-in that cannot be renewed is asked for once, and the rest of the run does without it', async () => {
  const start = async (renew, withOcto) => {
    for (const name of ['review_items', 'github_repos', 'github_accounts']) await db.recursiveDelete(db.collection(name));
    world.asked = [];
    await account('bea');
    await secret('bea', { refreshToken: 'R1', expiresAt: new Date(clock + 8 * HOUR) });
    if (withOcto) await account('octo');
    await workflow();
    const odd = [1, 3, 5, 7, 9].map((n) => raw(n));
    world.lists = { bea: { owner: odd }, octo: { owner: [2, 4].map((n) => raw(n)), collaborator: [raw(9)] } };
    world.renew = renew;
    // Refused as soon as the drafting starts.
    world.status = ({ path, token }) => (token === 'TOKEN-bea' && path.startsWith('/repos/') ? answer(401) : null);
    const result = await run();
    assert.equal(askedFor(/access_token/).length, 1);
    assert.deepEqual([(await read('github_accounts/bea')).status, (await read('server_secrets/github_bea')).refreshToken], ['ok', 'R1']);
    return [numbers(result), result.summary];
  };
  const why = 'the sign-in of bea could not be renewed.';
  for (const [name, renew] of [
    ['503', () => answer(503)], ['403', () => answer(403)], ['404', () => answer(404)], ['timeout', () => { throw new Error('timeout'); }],
  ]) {
    assert.deepEqual(await start(renew, true), [
      { ok: false, found: 7, known: 0, created: 3, failed: 0, left: 4, stoppedBy: null },
      `Added 3 repositories to Review; 4 are left for the next run; ${why}`], name);
    assert.equal((await read('review_items/repo_9')).relationship, 'collaborator');
    assert.deepEqual(await start(renew, false), [
      { ok: false, found: 5, known: 0, created: 0, failed: 0, left: 5, stoppedBy: 'github' },
      `Nothing was added to Review; 5 are left for the next run; ${why}`], name);
  }
});

test('an account disconnected during the run is not blamed on its repositories', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: many(3) };
  world.onDraft = async () => { world.refused.add('TOKEN-octo'); await call('githubDisconnect', { login: 'octo' }); };
  const result = await run();
  assert.deepEqual(numbers(result), { ok: false, found: 3, known: 0, created: 1, failed: 0, left: 2, stoppedBy: null });
  assert.equal(result.summary, 'Added 1 repository to Review; 2 are left for the next run; octo is not connected.');
});

test('a missing client ID is named and logged', async () => {
  delete process.env.GITHUB_OAUTH_CLIENT_ID;
  await account('octo');
  await secret('octo', { refreshToken: 'R1', expiresAt: new Date(T0) });
  await workflow();
  const result = await run();
  assert.deepEqual([result.ok, result.summary], [false,
    'Nothing was added to Review; the sign-in of octo cannot be renewed, because the GitHub app is not set up correctly.']);
  assert.ok(logs.some(([level, , { summary }]) => level === 'ERROR' && summary.includes('github-not-configured')));
  assert.equal((await read('github_accounts/octo')).status, 'ok');
});


test('an account that needs a new sign-in does not stop the others', async () => {
  await account('bea');
  await account('octo');
  await workflow();
  world.lists.octo = { owner: [raw(1)] };
  world.refused.add('TOKEN-bea');
  const result = await run();
  assert.deepEqual(numbers(result), { ok: false, found: 1, known: 0, created: 1, failed: 0, left: 0, stoppedBy: null });
  assert.equal(result.summary, 'Added 1 repository to Review; bea needs a new sign-in.');
  assert.deepEqual([(await read('github_accounts/bea')).status, (await read('github_accounts/octo')).status], ['reconnect', 'ok']);
  assert.equal(world.asked.filter(({ token }) => token === 'TOKEN-bea').length, 2);
});

test('a token renewed during the run is picked up', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: many(2) };
  world.onDraft = async (n) => {
    if (n > 1) return;
    await secret('octo', { accessToken: 'TOKEN-octo-2' });
    world.refused.add('TOKEN-octo');
  };
  assert.deepEqual(numbers(await run()), { ok: true, found: 2, known: 0, created: 2, failed: 0, left: 0, stoppedBy: null });
  assert.equal((await read('github_accounts/octo')).status, 'ok');
});

test('a sign-in that ends during the run: another account takes over what it can', async () => {
  await account('bea');
  await account('octo');
  await workflow();
  world.lists.octo = { owner: many(3) };
  world.lists.bea = { collaborator: [raw(1)] };
  world.onDraft = () => { world.refused.add('TOKEN-octo'); };
  const result = await run();
  assert.deepEqual(numbers(result), { ok: false, found: 3, known: 0, created: 2, failed: 0, left: 1, stoppedBy: null });
  assert.equal((await read('review_items/repo_1')).relationship, 'collaborator');
  assert.match(result.summary, /octo needs a new sign-in/);
});

test('without any usable account the run says why', async () => {
  await workflow();
  const none = await run();
  assert.deepEqual(numbers(none), { ok: false, found: 0, known: 0, created: 0, failed: 0, left: 0, stoppedBy: null });
  assert.equal(none.summary, 'No GitHub account is connected.');
  await account('octo');
  world.lists.octo = { owner: 503 };
  const down = await run();
  assert.deepEqual([down.ok, down.stoppedBy, down.summary], [false, 'github', 'Nothing was added to Review; the repositories of octo could not be read.']);
  world.status = () => LIMITED();
  assert.equal((await run()).stoppedBy, 'rate-limit');
  assert.equal((await read('github_accounts/octo')).status, 'ok');
  world.status = null;
  world.refused.add('TOKEN-octo');
  const auth = await run();
  assert.deepEqual([auth.ok, auth.stoppedBy, auth.summary], [false, 'auth', 'Nothing was added to Review; octo needs a new sign-in.']);
});

test('one account that cannot be listed does not stop the others', async () => {
  await account('bea');
  await account('octo');
  await workflow();
  world.lists.bea = { owner: 500 };
  world.lists.octo = { owner: [raw(1)] };
  const result = await run();
  assert.deepEqual(numbers(result), { ok: false, found: 1, known: 0, created: 1, failed: 0, left: 0, stoppedBy: null });
  assert.equal(result.summary, 'Added 1 repository to Review; the repositories of bea could not be read.');
});

test('a new sign-in made meanwhile is not undone', async () => {
  await account('octo');
  await workflow();
  let refusals = 0;
  world.status = ({ token }) => {
    if (token !== 'TOKEN-octo') return null;
    refusals += 1;
    // Signed in again after the run took its second client.
    return refusals < 2 ? answer(401) : secret('octo', { accessToken: 'TOKEN-octo-9' }).then(() => answer(401));
  };
  await run();
  assert.equal((await read('github_accounts/octo')).status, 'ok');
  assert.equal((await read('server_secrets/github_octo')).accessToken, 'TOKEN-octo-9');
});

/* ---------- the lease ---------- */

test('two runs at once: one runs, the other is told so', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: [raw(1)] };
  let other;
  world.onDraft = async () => { other = await call('runWorkflow', { id: 'wf' }); };
  const mine = await call('runWorkflow', { id: 'wf' });
  assert.deepEqual([mine.status, mine.body.created, mine.body.trigger], [200, 1, 'manual']);
  assert.deepEqual([other.status, other.body.error], [409, 'already-running']);
  assert.equal((await ids('workflow_runs')).length, 1);
  // Started at the same moment: whoever gets the lease waits for GitHub until the other has its answer.
  let release;
  const answered = new Promise((resolve) => { release = resolve; });
  world.status = ({ path }) => (path === '/user/repos' ? answered : null);
  const both = [1, 2].map(() => call('runWorkflow', { id: 'wf' }));
  assert.equal((await Promise.race(both)).status, 409);
  release(null);
  assert.deepEqual((await Promise.all(both)).map(({ status }) => status).sort(), [200, 409]);
});

test('an abandoned lease is taken over after 15 minutes, and the old run changes nothing', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: [raw(1)] };
  let newer;
  world.onDraft = async () => {
    world.onDraft = null;
    clock += 15 * MIN - 1;
    await refuses('runWorkflow', { id: 'wf' }, 'already-running', 409);
    clock += 1;
    // The newer run is still going when the old one ends.
    await db.doc('workflows/wf').update({ leaseId: 'newer', leaseUntil: new Date(clock + 15 * MIN), lastRun: { runId: 'newer' } });
    newer = await read('workflows/wf');
  };
  const old = await run();
  assert.equal(old.created, 1);
  assert.deepEqual(await read('workflows/wf'), newer);
  assert.equal((await read(`workflow_runs/${old.runId}`)).created, 1);
  clock += 15 * MIN;
  assert.equal((await run()).known, 1);
});

test('a run in progress is visible, and editing the workflow meanwhile is kept', async () => {
  await account('octo');
  await workflow({}, { enabled: true, nextRunAt: new Date(T0 - HOUR) });
  world.lists.octo = { owner: [raw(1)] };
  world.onDraft = async () => {
    const [runId] = await ids('workflow_runs');
    const going = await read(`workflow_runs/${runId}`);
    assert.deepEqual([going.finishedAt, going.ok, going.workflowId, going.trigger], [null, null, 'wf', 'manual']);
    const held = await read('workflows/wf');
    assert.equal(held.leaseUntil.toMillis(), T0 + 15 * MIN);
    // Set at the start, so a crash does not bring the same run back every hour.
    assert.equal(held.nextRunAt.toMillis(), T0 + 30 * MIN);
    await refuses('deleteWorkflow', { id: 'wf' }, 'already-running', 409);
    const saved = await call('saveWorkflow', { id: 'wf', workflow: input({}, { name: 'Renamed' }) });
    assert.equal(saved.status, 200);
    assert.equal((await read('workflows/wf')).leaseId, held.leaseId);
  };
  await run();
  const after = await read('workflows/wf');
  assert.deepEqual([after.name, after.leaseId, after.lastRun.ok, after.enabled, after.nextRunAt], ['Renamed', null, true, false, null]);
});

test('taking over from a run that was cut off closes its entry', async () => {
  await account('octo');
  const blank = { workflowId: 'wf', trigger: 'schedule', startedAt: new Date(T0 - DAY), finishedAt: null, ok: null, found: 0, known: 0, created: 0, failed: [], left: 0, stoppedBy: null, summary: '' };
  const cutOff = 'This run was cut off before it was done.';
  await db.doc('workflow_runs/old').set(blank);
  const lastRun = { runId: 'fine', at: new Date(T0 - 2 * DAY), ok: true, summary: 'Fine.' };
  await workflow({}, { leaseId: 'old', leaseUntil: new Date(T0), lastRun });
  world.lists.octo = { owner: [raw(1)] };
  world.onDraft = async () => {
    const old = await read('workflow_runs/old');
    assert.deepEqual({ ...old, startedAt: 0, finishedAt: old.finishedAt.toMillis() }, { ...blank, startedAt: 0, finishedAt: T0, ok: false, summary: cutOff });
    // Until the new run is done, or if that is cut off as well, the workflow shows this one.
    const during = (await read('workflows/wf')).lastRun;
    assert.deepEqual([during.runId, during.ok, during.summary], ['old', false, cutOff]);
  };
  const { runId } = await run();
  assert.equal((await read('workflows/wf')).lastRun.runId, runId);
  // An entry that is finished, or gone, stays as it is.
  for (const leaseId of ['old', 'gone']) {
    await db.doc('workflows/wf').update({ leaseId, leaseUntil: new Date(T0) });
    await db.doc('workflow_runs/old').update({ ok: true });
    assert.equal((await run()).ok, true);
    assert.equal((await read('workflow_runs/old')).ok, true);
    assert.equal(await read('workflow_runs/gone'), undefined);
  }
});

/* ---------- runs that cannot start ---------- */

test('an invalid stored workflow gives a failed run', async () => {
  await account('octo');
  const id = await workflow({}, { steps: [{ type: 'content.publish' }], enabled: true, nextRunAt: new Date(T0) });
  const result = await run(id);
  assert.deepEqual(numbers(result), { ok: false, found: 0, known: 0, created: 0, failed: 0, left: 0, stoppedBy: null });
  assert.equal(result.summary, 'The settings of this workflow are not valid. Open it, correct it and save it again.');
  assert.equal(world.asked.length, 0);
  assert.ok((await read(`workflows/${id}`)).nextRunAt.toMillis() > T0);
});

test('an unexpected error ends the run, with no detail', async () => {
  await account('octo');
  await workflow();
  world.lists.octo = { owner: [raw(1)] };
  const broken = { ...deps(), db: new Proxy(db, { get: (target, key) => {
    if (key === 'collection') return (name) => { if (name === 'github_accounts') throw new TypeError('README WORDS'); return target.collection(name); };
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
  } }) };
  const result = await run('wf', broken);
  assert.deepEqual([result.ok, result.summary], [false, 'Something went wrong, so this run ended early.']);
  assert.ok(logs.some(([level, , { summary }]) => level === 'ERROR' && summary.includes('TypeError')));
  assert.ok(!JSON.stringify([result, logs]).includes('README'));
  assert.equal((await read('workflows/wf')).leaseUntil, null);
});

/* ---------- keeping projects current ---------- */

// Project n links to repository n, which has a homepage and a release.
const linkTo = (n) => ({ label: 'GitHub', href: `https://github.com/octo/r${n}` });
const project = (n, over = {}) => ({
  id: `p${n}`, title: `Project ${n}`, cat: 'Web', type: '.app', image: 'i', gallery: 'g', desc: `Text ${n}.`, tags: ['CSS'], skills: [],
  links: [linkTo(n), { label: 'Try it', href: `https://h${n}.example.com` }], ...over,
});
const setProjects = (projects) => db.doc('content/draft').set({ content: { projects, expertise: [] } });
const setRepo = (n, over = {}) => { world.repos[`octo/r${n}`] = raw(n, { homepage: `https://h${n}.example.com`, ...over }); };
const allIds = (count) => Array.from({ length: count }, (_, i) => i + 1);
// `count` projects whose repositories were seen before, unless `isNew`.
async function current(count, { isNew = false, ...settings } = {}) {
  await account('octo');
  await workflow({ type: 'github.findProjectChanges', ...settings });
  await setProjects(allIds(count).map((n) => project(n)));
  for (const n of allIds(count)) { setRepo(n); world.releases[`octo/r${n}`] = 'v1'; }
  if (!isNew) await run();
  Object.assign(world, { asked: [], prompts: [] });
}
const stateOf = (n, over = {}) => ({ description: 'README WORDS', homepage: `https://h${n}.example.com`, releaseTag: 'v1', ...over });
const itemIdOf = (n, over) => `repo_${n}_${changeKeyOf(stateOf(n, over))}`;
const entryOf = (n) => read(`github_repos/${n}`);
const moved = (n, to = 'new') => { setRepo(n, { homepage: `https://${to}${n}.example.com` }); return { homepage: `https://${to}${n}.example.com` }; };
const none = { ok: true, found: 0, known: 0, created: 0, failed: 0, left: 0, stoppedBy: null };

test('the first run notes the state of every linked repository and proposes nothing', async () => {
  await current(2, { isNew: true });
  const result = await run();
  assert.deepEqual([numbers(result), result.summary], [{ ...none, found: 2, known: 2 }, 'Nothing new to add to Review.']);
  const { updatedAt, ...entry } = await entryOf(1);
  assert.deepEqual(entry, { repoId: 1, names: ['octo/r1'], status: 'linked', itemId: null, baseline: stateOf(1), decidedChangeKeys: [] });
  // Without a difference there is no AI call and no write.
  clock += 7 * DAY;
  assert.deepEqual(numbers(await run()), { ...none, found: 2, known: 2 });
  assert.deepEqual([(await entryOf(1)).updatedAt, await ids('review_items'), world.capLeft], [updatedAt, [], 1000]);
  assert.ok(world.asked.every(({ token }) => token === 'TOKEN-octo'));
  assert.deepEqual([...new Set(world.asked.map(({ path }) => path))], ['/repos/octo/r1', '/repos/octo/r2', '/repos/octo/r1/releases/latest', '/repos/octo/r2/releases/latest']);
});

test('a changed homepage gives one update item, once', async () => {
  await current(2);
  const change = moved(1);
  const before = (await db.doc('content/draft').get()).data();
  const result = await run();
  assert.deepEqual([numbers(result), result.summary], [{ ...none, found: 2, known: 1, created: 1 }, 'Added 1 project update to Review.']);
  const { proposal, ...saved } = await read(`review_items/${itemIdOf(1, change)}`);
  assert.deepEqual(proposal, { ...project(1), desc: 'MODELTEXT', links: [linkTo(1), { label: 'Try it', href: 'https://new1.example.com/' }] });
  assert.deepEqual([saved.kind, saved.targetProjectId, saved.current, saved.acceptFields, saved.workflowId, saved.relationship],
    ['update', 'p1', project(1), ['desc', 'links'], 'wf', 'owner']);
  assert.deepEqual(saved.change, { fields: ['homepage'], before: stateOf(1), after: stateOf(1, change) });
  assert.deepEqual([(await entryOf(1)).baseline, (await db.doc('content/draft').get()).data()], [stateOf(1), before]);
  assert.deepEqual(numbers(await run()), { ...none, found: 2, known: 2 });
  // Also when the repository changes further: the open update comes first.
  moved(1, 'later');
  assert.deepEqual(numbers(await run()), { ...none, found: 2, known: 2 });
  assert.deepEqual([(await ids('review_items')).length, world.prompts.length], [1, 1]);
});

test('rejecting silences that change, not a later one', async () => {
  await current(1);
  const change = moved(1);
  await run();
  await call('rejectItems', { ids: [itemIdOf(1, change)] });
  assert.deepEqual(numbers(await run()), { ...none, found: 1, known: 1 });
  assert.deepEqual([world.prompts.length, (await entryOf(1)).baseline], [1, stateOf(1)]);
  const later = moved(1, 'later');
  assert.equal((await run()).created, 1);
  assert.deepEqual((await read(`review_items/${itemIdOf(1, later)}`)).change.before, stateOf(1));
});

test('approval counts for the state the item was drafted from; what came later is proposed next', async () => {
  await current(1);
  const change = moved(1);
  await run();
  const later = moved(1, 'later');
  const id = itemIdOf(1, change);
  assert.equal((await call('approveItem', { id })).status, 200);
  assert.deepEqual((await entryOf(1)).baseline, stateOf(1, change));
  assert.equal((await run()).created, 1);
  const next = await read(`review_items/${itemIdOf(1, later)}`);
  assert.deepEqual(next.change, { fields: ['homepage'], before: stateOf(1, change), after: stateOf(1, later) });
  assert.deepEqual(next.proposal.links[1], { label: 'Try it', href: 'https://later1.example.com/' });
});

test('undoing an approval leaves the change open, and rejecting it then silences it', async () => {
  await current(1);
  const id = itemIdOf(1, moved(1));
  await run();
  await call('approveItem', { id });
  assert.deepEqual(numbers(await run()), { ...none, found: 1, known: 1 });
  await call('undoApproval', { id });
  assert.deepEqual([(await entryOf(1)).baseline, (await entryOf(1)).decidedChangeKeys], [stateOf(1), []]);
  assert.deepEqual(numbers(await run()), { ...none, found: 1, known: 1 });
  await call('rejectItems', { ids: [id] });
  assert.deepEqual(numbers(await run()), { ...none, found: 1, known: 1 });
  assert.deepEqual([await ids('review_items'), world.prompts.length], [[id], 1]);
});

test('a change that comes back after an approval is proposed again; a rejected one is not', async () => {
  await current(1);
  const to = (name) => { setRepo(1, { homepage: `https://${name}.example.com` }); return itemIdOf(1, { homepage: `https://${name}.example.com` }); };
  const there = to('there');
  await run();
  await call('approveItem', { id: there });
  const back = to('h1');
  assert.equal((await run()).created, 1);
  await call('approveItem', { id: back });
  const old = await read(`review_items/${there}`);
  to('there');
  assert.equal((await run()).created, 1);
  const again = `${there}_2`;
  assert.deepEqual(await ids('review_items'), [back, there, again].sort());
  assert.deepEqual([await read(`review_items/${there}`), (await read(`review_items/${again}`)).status], [old, 'pending']);
  assert.deepEqual(numbers(await run()), { ...none, found: 1, known: 1 });
  // Both the old and the new one can be decided by their ID.
  assert.equal((await call('undoApproval', { id: there })).status, 200);
  assert.deepEqual((await entryOf(1)).baseline, stateOf(1));
  assert.equal((await call('approveItem', { id: there })).status, 200);
  assert.deepEqual((await call('rejectItems', { ids: [again] })).body.rejected, [again]);
  assert.deepEqual((await entryOf(1)).decidedChangeKeys, [changeKeyOf(stateOf(1, { homepage: 'https://there.example.com' }))]);
  // Back once more, a new item each time; then the rejected state stays silent.
  to('h1');
  assert.equal((await run()).created, 1);
  await call('approveItem', { id: `${back}_2` });
  to('there');
  assert.deepEqual(numbers(await run()), { ...none, found: 1, known: 1 });
});

test('a new release and a new description count; a README edit, a push or a topic does not', async () => {
  await current(3);
  setRepo(1, { pushed_at: new Date(T0).toISOString(), topics: ['new'], language: 'Rust', default_branch: 'next' });
  world.releases['octo/r2'] = 'v2';
  setRepo(3, { description: 'Other words' });
  assert.deepEqual(numbers(await run()), { ...none, found: 3, known: 1, created: 2 });
  assert.deepEqual(await ids('review_items'), [itemIdOf(2, { releaseTag: 'v2' }), itemIdOf(3, { description: 'Other words' })].sort());
  assert.equal(askedFor(/readme|languages|git/).length, 0);
});

test('projects count only when they are in the draft and certainly linked', async () => {
  await current(1, { isNew: true });
  for (const n of [2, 3, 4]) setRepo(n);
  await db.doc('content/published').set({ content: { projects: [project(2)] } }); // removed from the draft
  await setProjects([
    project(1), { title: 'r3', id: 'r3', links: [{ label: 'x', href: 'https://h3.example.com' }] }, // alike only
    project(4, { id: '' }), // nothing an update could name
    { id: 'none' }, null,
  ]);
  assert.deepEqual(numbers(await run()), { ...none, found: 1, known: 1 });
  assert.deepEqual(await ids('github_repos'), ['1']);
  // A link that cannot be a repository is no failure.
  await setProjects([project(1, { links: [linkTo(1), { label: 'x', href: 'https://github.com/_nobody/x' }] })]);
  assert.deepEqual(numbers(await run()), { ...none, found: 1, known: 1 });
});

test('a stored repository ID counts more than a link, and survives a rename', async () => {
  await current(1);
  // Renamed; GitHub redirects the old name. The project has only the ID and an old link.
  world.repos['octo/r1'] = raw(1, { full_name: 'octo/better', name: 'better', html_url: 'https://github.com/octo/better', homepage: 'https://h1.example.com', description: 'Other words' });
  world.releases['octo/better'] = 'v1';
  await setProjects([project(1, { repoId: 1 })]);
  assert.equal((await run()).created, 1);
  const [id] = await ids('review_items');
  assert.deepEqual((await read(`review_items/${id}`)).proposal.links, [{ label: 'GitHub', href: 'https://github.com/octo/better' }, project(1).links[1]]);
  assert.deepEqual((await entryOf(1)).names, ['octo/r1', 'octo/better']);
  await call('rejectItems', { ids: [id] });
  // The names now belong to someone else: nothing is known of repository 1.
  for (const name of ['octo/r1', 'octo/better']) world.repos[name] = raw(77, { full_name: name });
  assert.deepEqual(numbers(await run()), none);
  // Found through its ledger entry, without any link.
  world.repos['octo/r1'] = 404;
  world.repos['octo/better'] = raw(1, { full_name: 'octo/better', name: 'better', homepage: '', description: 'Third words' });
  await setProjects([project(1, { repoId: 1, links: [] })]);
  assert.equal((await run()).created, 1);
  // The latest name on record leads nowhere, an earlier one does.
  world.repos['octo/better'] = 404;
  setRepo(1);
  assert.deepEqual(numbers(await run()), { ...none, found: 1, known: 1 });
});

test('two projects of one repository are left out without a word', async () => {
  await current(2);
  moved(1);
  world.repos['octo/renamed'] = raw(1, { homepage: 'https://new1.example.com' });
  const twin = (link) => project(3, { links: [link] });
  await setProjects([project(1), project(2), twin({ label: 'Code', href: 'https://github.com/octo/renamed' })]);
  const result = await run();
  assert.deepEqual([numbers(result), result.summary], [{ ...none, found: 1, known: 1 }, 'Nothing new to add to Review.']);
  await setProjects([project(1), project(2), project(3, { repoId: 1, links: [] })]);
  assert.deepEqual(numbers(await run()), { ...none, found: 1, known: 1 });
  // The link of the second one cannot be read just now, but the ledger knows where it leads.
  await db.doc('github_repos/1').update({ names: ['octo/r1', 'octo/renamed'] });
  world.repos['octo/renamed'] = 503;
  await setProjects([project(1), project(2), twin({ label: 'Code', href: 'https://github.com/octo/renamed' })]);
  assert.deepEqual(numbers(await run()), { ...none, found: 2, known: 1, failed: 1 });
  assert.deepEqual(await ids('review_items'), []);
  // A name that failed is asked for and listed once; the second project with it is left.
  await setProjects([project(2), project(3, { links: [{ label: 'x', href: 'https://github.com/octo/renamed' }] }), project(4, { links: [{ label: 'x', href: 'https://github.com/octo/renamed' }] })]);
  assert.deepEqual(numbers(await run()), { ...none, found: 3, known: 1, failed: 1, left: 1 });
});

test('a repository that is gone, private or unreadable keeps its baseline', async () => {
  await current(5);
  const before = await Promise.all(allIds(5).map(entryOf));
  world.repos['octo/r1'] = 404;
  setRepo(2, { private: true, homepage: '' });
  world.repos['octo/r3'] = 451;
  world.releases['octo/r4'] = 503;
  setRepo(4, { homepage: 'https://new4.example.com' });
  world.releases['octo/r5'] = 403;
  const result = await run();
  assert.deepEqual(numbers(result), { ...none, found: 3, failed: 3 });
  assert.deepEqual(result.failed.map(({ repo }) => repo), ['octo/r3', 'octo/r4', 'octo/r5']);
  assert.deepEqual([await Promise.all(allIds(5).map(entryOf)), world.prompts.length], [before, 0]);
  assert.ok(!JSON.stringify([result, logs]).includes('README WORDS'));
});

test('a change that calls for no edit costs one AI call and is then settled', async () => {
  await current(1);
  world.releases['octo/r1'] = 'v2';
  const same = deps({ generateDraft: async (prompt) => { world.prompts.push(prompt); return JSON.stringify({ desc: 'Text 1.', tags: ['CSS'] }); } });
  for (let i = 0; i < 2; i += 1) assert.deepEqual(numbers(await run('wf', same)), { ...none, found: 1, known: 1 });
  assert.deepEqual([world.prompts.length, await ids('review_items'), (await entryOf(1)).baseline], [1, [], stateOf(1, { releaseTag: 'v2' })]);
});

test('three failed drafts in a row stop updates too; one that needs no edit is a good draft', async () => {
  await current(8);
  for (const n of allIds(8)) moved(n);
  const result = await run('wf', failingAt(() => true));
  assert.deepEqual(numbers(result), { ...none, ok: false, found: 8, created: 3, left: 5, stoppedBy: 'error' });
  assert.equal(result.summary, `Added 3 project updates to Review; ${AI_DOWN}; 5 are left for the next run.`);
  assert.deepEqual(await ids('review_items'), allIds(3).map((n) => itemIdOf(n, { homepage: `https://new${n}.example.com` })));

  // The next four changes: failed, failed, no edit needed, failed, failed.
  for (const n of allIds(8)) setRepo(n);
  for (const n of allIds(8).slice(3)) world.releases[`octo/r${n}`] = 'v2';
  let n = 0;
  const use = deps({ generateDraft: async () => {
    n += 1;
    if (n !== 3) throw new Error('KEY refused');
    return JSON.stringify({ desc: 'Text 6.', tags: ['CSS'] });
  } });
  assert.deepEqual(numbers(await run('wf', use)), { ...none, found: 8, known: 4, created: 4 });
});

test('ten updates at most, and the next run goes on', async () => {
  await current(12);
  for (const n of allIds(12)) moved(n);
  const first = await run();
  assert.deepEqual(numbers(first), { ...none, found: 12, created: 10, left: 2, stoppedBy: 'limit' });
  assert.equal(first.summary, 'Added 10 project updates to Review, the limit set for one run; 2 are left for the next run.');
  assert.deepEqual(numbers(await run()), { ...none, found: 12, known: 10, created: 2 });
});

test('the AI limit and the time stop updates as they stop new repositories', async () => {
  await current(3);
  for (const n of allIds(3)) moved(n);
  world.capLeft = 1;
  assert.deepEqual(numbers(await run()), { ...none, found: 3, created: 1, left: 2, stoppedBy: 'cap' });
  world.capLeft = 100;
  world.onDraft = () => { clock += 241e3; };
  assert.deepEqual(numbers(await run()), { ...none, found: 3, known: 1, created: 1, left: 1, stoppedBy: 'time' });
  world.onDraft = null;
  // The time can also be up while the repositories are read.
  world.status = ({ path }) => { if (path === '/repos/octo/r2') clock += 241e3; return null; };
  assert.deepEqual(numbers(await run()), { ...none, found: 3, left: 3, stoppedBy: 'time' });
});

test('reading falls back to other accounts and to no sign-in, and names an account that fails', async () => {
  await current(2);
  await account('aba');
  await account('zorg', 'watched');
  moved(1);
  // One way in is refused for the release, the other for everything.
  world.refused.add('TOKEN-aba');
  world.status = ({ path, token }) => (token === 'TOKEN-octo' && path === '/repos/octo/r1/releases/latest' ? answer(403) : null);
  const result = await run();
  assert.deepEqual([numbers(result), result.summary], [
    { ...none, ok: false, found: 2, known: 1, created: 1 }, 'Added 1 project update to Review; aba needs a new sign-in.']);
  assert.ok(askedFor(/r1\/releases/).some(({ token }) => !token));
  assert.equal(askedFor(/users/).length, 0);
  // Without any account the public way in does.
  await db.recursiveDelete(db.collection('github_accounts'));
  world.status = null;
  assert.deepEqual(numbers(await run()), { ...none, found: 2, known: 2 });
  world.status = () => LIMITED();
  const limited = await run();
  assert.deepEqual(numbers(limited), { ...none, ok: false, found: 2, left: 2, stoppedBy: 'rate-limit' });
  assert.equal(limited.summary, 'Nothing was added to Review; GitHub is limiting requests; 2 are left for the next run.');
});

test('an outage while reading stops after three', async () => {
  await current(5);
  await db.doc('github_accounts/octo').delete();
  world.asked = [];
  world.status = () => answer(503);
  const result = await run();
  assert.deepEqual(numbers(result), { ...none, ok: false, found: 5, failed: 3, left: 2, stoppedBy: 'github' });
  assert.equal(world.asked.length, 3);
});

test('the ready-made workflow is off, and runs without a connected account', async () => {
  await call('prepareWorkflows');
  assert.equal((await read('workflows/keep-projects-current')).enabled, false);
  await setProjects([project(1)]);
  setRepo(1);
  const res = await call('runWorkflow', { id: 'keep-projects-current' });
  assert.deepEqual([res.status, res.body.ok, res.body.summary], [200, true, 'Nothing new to add to Review.']);
  // Without a draft there is nothing to keep current.
  await db.doc('content/draft').delete();
  assert.deepEqual(numbers((await call('runWorkflow', { id: 'keep-projects-current' })).body), none);
});

test('no text from GitHub or the model reaches the run, its record or the log', async () => {
  await current(3);
  for (const n of allIds(3)) moved(n, 'secretsite');
  world.releases['octo/r3'] = 503;
  const result = await run('wf', deps({ generateDraft: async () => { throw new Error('MODELTEXT README WORDS'); } }));
  assert.deepEqual(numbers(result), { ...none, found: 3, created: 2, failed: 1 });
  const seen = JSON.stringify([result, logs, await read(`workflow_runs/${result.runId}`), await read('workflows/wf')]);
  for (const text of ['MODELTEXT', 'README WORDS', 'secretsite', 'TOKEN', 'Text 1']) assert.ok(!seen.includes(text), text);
});

/* ---------- the schedule ---------- */

const due = (over = {}) => ({ enabled: true, nextRunAt: new Date(T0), ...over });

test('only enabled workflows that are due run on schedule', async () => {
  await account('octo');
  world.lists.octo = { owner: [raw(1)] };
  await workflow({}, due(), 'due');
  await workflow({}, due({ enabled: false }), 'off');
  await workflow({}, due({ nextRunAt: new Date(T0 + 1) }), 'later');
  await runDue(deps());
  const runs = (await db.collection('workflow_runs').get()).docs.map((doc) => doc.data());
  assert.deepEqual(runs.map(({ workflowId, trigger, created }) => [workflowId, trigger, created]), [['due', 'schedule', 1]]);
  assert.equal((await read('workflows/due')).nextRunAt.toMillis(), T0 + 30 * MIN);
  assert.equal((await run('off')).ok, true);
  assert.equal((await read('workflows/off')).nextRunAt, null);
  // Nothing is due any more.
  await runDue(deps());
  assert.equal((await ids('workflow_runs')).length, 2);
});

test('the next run moves forward when a run fails', async () => {
  await workflow({}, due());
  await runDue(deps());
  const { nextRunAt, lastRun } = await read('workflows/wf');
  assert.deepEqual([nextRunAt.toMillis(), lastRun.ok], [T0 + 30 * MIN, false]);
});

test('a broken workflow does not stop the others, nor come back every hour', async () => {
  await account('octo');
  world.lists.octo = { owner: [raw(1)] };
  await workflow({}, due({ schedule: { kind: 'hourly' }, nextRunAt: new Date(T0 - 2) }), 'a-schedule');
  await workflow({}, due({ nextRunAt: 'soon' }), 'b-date');
  await workflow({}, due({ steps: null, nextRunAt: new Date(T0 - 1) }), 'c-steps');
  await workflow({}, due(), 'd-good');
  await db.doc('workflows/e-empty').set({ enabled: true });
  await runDue(deps());
  const state = {};
  for (const id of ['a-schedule', 'b-date', 'c-steps', 'd-good', 'e-empty']) {
    const { nextRunAt, lastRun } = await read(`workflows/${id}`);
    assert.ok(nextRunAt.toMillis() > T0 && nextRunAt.toMillis() <= T0 + DAY, id);
    state[id] = lastRun.ok;
  }
  assert.deepEqual(state, { 'a-schedule': false, 'b-date': true, 'c-steps': false, 'd-good': true, 'e-empty': false });
});

test('an error thrown by one workflow does not stop the next', async () => {
  await account('octo');
  world.lists.octo = { owner: [raw(1)] };
  await workflow({}, due({ nextRunAt: new Date(T0 - 1) }), 'first');
  await workflow({}, due(), 'second');
  let failures = 0;
  const flaky = new Proxy(db, { get: (target, key) => {
    if (key === 'runTransaction') return (work) => { failures += 1; if (failures === 1) throw new Error('README WORDS'); return target.runTransaction(work); };
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  await call('prepareWorkflows');
  await runDue({ ...deps(), db: flaky });
  assert.deepEqual([(await read('workflows/first')).lastRun, (await read('workflows/second')).lastRun.ok], [null, true]);
  assert.ok(logs.some(([level]) => level === 'ERROR') && !JSON.stringify(logs).includes('README'));
});

test('one after another within one function call: none starts after 240 seconds', async () => {
  await account('octo');
  world.lists.octo = { owner: many(3) };
  for (const [i, id] of ['a', 'b', 'c'].entries()) await workflow({}, due({ nextRunAt: new Date(T0 - 10 + i) }), id);
  world.onDraft = () => { clock += 100e3; };
  // a: drafts at 0, 100 and 200 seconds. Time is up at 300.
  await runDue(deps());
  assert.equal((await read('workflows/a')).lastRun.ok, true);
  for (const id of ['b', 'c']) {
    const left = await read(`workflows/${id}`);
    assert.ok(left.lastRun === null && left.nextRunAt.toMillis() < T0, id);
  }
  // The 240 seconds are shared, so a later workflow stops when they are over.
  world.lists.octo.owner.push(...many(3, 4));
  await workflow({ find: { nameContains: 'r4' } }, due({ nextRunAt: new Date(T0 - 10) }), 'a');
  await db.doc('workflows/c').update({ enabled: false });
  await runDue(deps());
  const { lastRun } = await read('workflows/b');
  assert.deepEqual(numbers(await read(`workflow_runs/${lastRun.runId}`)), { ok: true, found: 6, known: 4, created: 2, failed: 0, left: 0, stoppedBy: null });
  world.lists.octo.owner.push(...many(4, 7));
  await workflow({ find: { nameContains: 'r7' } }, due({ nextRunAt: new Date(T0 - 10) }), 'a');
  await workflow({}, due(), 'b');
  await runDue(deps());
  const second = await read(`workflow_runs/${(await read('workflows/b')).lastRun.runId}`);
  assert.deepEqual(numbers(second), { ok: true, found: 10, known: 7, created: 2, failed: 0, left: 1, stoppedBy: 'time' });
});

test('housekeeping: templates, old sign-ins and runs older than 90 days', async () => {
  const old = db.batch();
  for (let i = 0; i < 450; i += 1) old.set(db.doc(`workflow_runs/old${i}`), { workflowId: 'x', startedAt: new Date(T0 - 90 * DAY - 1 - i) });
  old.set(db.doc('workflow_runs/kept'), { workflowId: 'x', startedAt: new Date(T0 - 90 * DAY) });
  await old.commit();
  await db.doc('server_secrets/github_device_x').set({ kind: 'device', deviceCode: 'D', expiresAt: new Date(T0 - 1) });
  await runDue(deps());
  assert.deepEqual(await ids('workflow_runs'), ['kept']);
  assert.deepEqual(await ids('server_secrets'), []);
  assert.deepEqual(await ids('workflows'), ['keep-projects-current', 'new-github-projects']);
});

test('failing housekeeping stops nothing else', async () => {
  await account('octo');
  world.lists.octo = { owner: [raw(1)] };
  await workflow({}, due());
  await db.doc('workflow_runs/old').set({ startedAt: new Date(T0 - 91 * DAY) });
  // A device record without a date breaks its cleanup.
  await db.doc('server_secrets/github_device_x').set({ kind: 'device' });
  const broken = new Proxy(db, { get: (target, key) => {
    if (key === 'getAll') return () => { throw new Error('README WORDS'); };
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  await runDue({ ...deps(), db: broken });
  assert.equal((await read('workflows/wf')).lastRun.ok, true);
  assert.equal((await db.doc('workflow_runs/old').get()).exists, false);
  assert.ok(logs.filter(([level]) => level === 'ERROR').length >= 2 && !JSON.stringify(logs).includes('README'));
});

/* ---------- saving ---------- */

test('templates are made once, as they ship, and never overwritten', async () => {
  assert.deepEqual(await call('prepareWorkflows'), { status: 200, body: { ok: true } });
  for (const { id, ...template } of TEMPLATES) {
    assert.deepEqual(await read(`workflows/${id}`), { ...template, nextRunAt: null, leaseUntil: null, leaseId: null, lastRun: null });
  }
  await db.doc('workflows/new-github-projects').update({ name: 'Changed' });
  await db.doc('workflows/keep-projects-current').delete();
  await Promise.all([call('prepareWorkflows'), call('prepareWorkflows'), call('saveWorkflow', { workflow: input() })]);
  assert.equal((await read('workflows/new-github-projects')).name, 'Changed');
  assert.equal((await ids('workflows')).length, 3);
});

test('a new workflow gets its own ID and belongs to the owner', async () => {
  const res = await call('saveWorkflow', { workflow: { ...input({}, { enabled: true, createdBy: 'system' }), lastRun: 1, leaseUntil: 5 }, createdBy: 'agent' });
  assert.equal(res.status, 200);
  const { id } = res.body;
  assert.match(id, /^\w{20}$/);
  const { nextRunAt, ...stored } = await read(`workflows/${id}`);
  assert.equal(nextRunAt.toMillis(), T0 + 30 * MIN);
  assert.deepEqual([stored.createdBy, stored.lastRun, stored.leaseUntil, stored.leaseId, stored.enabled], ['owner', null, null, null, true]);
  assert.deepEqual(res.body, { id, nextRunAt: nextRunAt.toDate(), workflow: { name: 'Mine', enabled: true, schedule: stored.schedule, steps: stored.steps } });
  // The agent's tools call the function itself.
  const byAgent = await saveWorkflow(deps(), { workflow: input(), createdBy: 'agent' });
  assert.equal((await read(`workflows/${byAgent.id}`)).createdBy, 'agent');
  await assert.rejects(saveWorkflow(deps(), { workflow: input(), createdBy: 'system' }), { code: 'invalid-request' });
});

test('editing keeps who made it, its last run and its lease', async () => {
  const lastRun = { runId: 'r', at: new Date(T0), ok: true, summary: 's' };
  await workflow({}, { createdBy: 'agent', lastRun, leaseId: 'l', leaseUntil: new Date(T0 + 1), enabled: true, nextRunAt: new Date(T0) });
  const { enabled: _, ...withoutSwitch } = input({}, { name: 'New name', schedule: { kind: 'weekly', hour: 6, weekday: 0 } });
  await call('saveWorkflow', { id: 'wf', workflow: withoutSwitch, createdBy: 'owner' });
  const saved = await read('workflows/wf');
  assert.deepEqual([saved.name, saved.createdBy, saved.lastRun.runId, saved.leaseId, saved.leaseUntil.toMillis()], ['New name', 'agent', 'r', 'l', T0 + 1]);
  // Left out, the switch stays as it was. Sunday 06:00 in India.
  assert.deepEqual([saved.enabled, saved.nextRunAt.toMillis()], [true, T0 + DAY + 30 * MIN]);
  await call('saveWorkflow', { id: 'wf', workflow: input() });
  assert.deepEqual([(await read('workflows/wf')).enabled, (await read('workflows/wf')).nextRunAt], [false, null]);
});

test('switching on sets the next run, switching off removes it', async () => {
  await workflow();
  assert.deepEqual(await call('setWorkflowEnabled', { id: 'wf', enabled: true }), { status: 200, body: { id: 'wf', enabled: true, nextRunAt: new Date(T0 + 30 * MIN) } });
  assert.deepEqual([(await read('workflows/wf')).enabled, (await read('workflows/wf')).nextRunAt.toMillis()], [true, T0 + 30 * MIN]);
  assert.deepEqual((await call('setWorkflowEnabled', { id: 'wf', enabled: false })).body, { id: 'wf', enabled: false, nextRunAt: null });
  assert.equal((await read('workflows/wf')).nextRunAt, null);
  for (const enabled of [undefined, 'true', 1, null]) await refuses('setWorkflowEnabled', { id: 'wf', enabled }, 'invalid-request', 400);
  await workflow({}, { steps: [], enabled: true });
  await refuses('setWorkflowEnabled', { id: 'wf', enabled: true }, 'invalid-workflow', 400);
  assert.equal((await call('setWorkflowEnabled', { id: 'wf', enabled: false })).status, 200);
});

test('what cannot be saved, and unknown workflows', async () => {
  const { errors } = await refuses('saveWorkflow', { workflow: input({}, { name: '', steps: [{ type: 'content.publish' }] }) }, 'invalid-workflow', 400);
  assert.ok(errors.length >= 2 && errors.every((text) => typeof text === 'string'));
  for (const value of [undefined, null, 'x', []]) await refuses('saveWorkflow', { workflow: value }, 'invalid-workflow', 400);
  for (const id of ['nope', '', 'a/b', '__x__', '..', 7, {}]) {
    await refuses('saveWorkflow', { id, workflow: input() }, 'workflow-not-found', 404);
    for (const action of ['runWorkflow', 'deleteWorkflow']) await refuses(action, { id }, 'workflow-not-found', 404);
    await refuses('setWorkflowEnabled', { id, enabled: true }, 'workflow-not-found', 404);
  }
  for (const action of ['runWorkflow', 'deleteWorkflow']) await refuses(action, {}, 'workflow-not-found', 404);
  assert.ok((await ids('workflows')).every((id) => TEMPLATES.some((template) => template.id === id)));
});

test('at most 20 workflows, the ready-made ones included', async () => {
  for (let i = 0; i < 17; i += 1) await workflow({}, {}, `w${i}`);
  const results = await Promise.all([1, 2, 3].map(() => call('saveWorkflow', { workflow: input() })));
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409, 409]);
  assert.equal((await ids('workflows')).length, 20);
  await refuses('saveWorkflow', { workflow: input() }, 'workflow-limit', 409);
  assert.equal((await call('saveWorkflow', { id: 'w1', workflow: input() })).status, 200);
});

test('deleting keeps past runs; ready-made workflows stay', async () => {
  await workflow();
  const { runId } = await run();
  assert.deepEqual(await call('deleteWorkflow', { id: 'wf' }), { status: 200, body: { ok: true } });
  assert.deepEqual([await read('workflows/wf'), !!(await read(`workflow_runs/${runId}`))], [undefined, true]);
  await call('prepareWorkflows');
  for (const { id } of TEMPLATES) await refuses('deleteWorkflow', { id }, 'workflow-is-template', 409);
});

/* ---------- links use a connected account ---------- */

test('a pasted link and drafting again use a connected sign-in, or none when it fails', async () => {
  world.repos['octo/r1'] = raw(1);
  const link = (extra) => call('draftFromLink', { url: 'https://github.com/octo/r1', ...extra });
  const tokens = () => [...new Set(world.asked.splice(0).map(({ token }) => token))];

  await account('org', 'watched');
  await account('stale', 'signed-in', { status: 'reconnect' });
  assert.equal((await link()).body.outcome, 'created');
  assert.deepEqual(tokens(), ['']);

  await account('octo');
  assert.equal((await call('draftAgain', { id: 'repo_1' })).body.outcome, 'drafted');
  assert.deepEqual(tokens(), ['TOKEN-octo']);

  world.refused.add('TOKEN-octo');
  assert.equal((await call('draftAgain', { id: 'repo_1' })).body.outcome, 'drafted');
  assert.deepEqual(tokens(), ['TOKEN-octo', '']);

  await db.doc('server_secrets/github_octo').delete();
  assert.equal((await call('draftAgain', { id: 'repo_1' })).body.outcome, 'drafted');
  assert.deepEqual(tokens(), ['']);

  await account('bea');
  world.repos['octo/hidden'] = raw(9, { private: true });
  await refuses('draftFromLink', { url: 'https://github.com/octo/hidden' }, 'github-not-found', 404);
  assert.deepEqual(tokens(), ['TOKEN-bea']);
  await account('bea', 'signed-in');
  await call('rejectItems', { ids: ['repo_1'] });
  tokens();
  assert.equal((await call('restoreItem', { id: 'repo_1' })).body.outcome, 'drafted');
  assert.deepEqual(tokens(), ['TOKEN-bea']);
});
