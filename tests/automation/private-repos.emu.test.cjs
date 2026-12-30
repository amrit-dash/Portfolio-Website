// Private repositories, from the sign-in to the approved project, against the Firestore
// emulator with a fake GitHub and model. Run: npm run test:automation:emu
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { createAutomationHandler } = require('../../functions/automation/endpoint');
const { runWorkflow } = require('../../functions/automation/runner');
const { draftFromLink } = require('../../functions/automation/pipeline');
const { rawRepo } = require('./fake-github.cjs');

const functionsRequire = createRequire(require.resolve('../../functions/index.js'));
const { initializeApp, deleteApp } = functionsRequire('firebase-admin/app');
const { getFirestore, FieldValue } = functionsRequire('firebase-admin/firestore');

const T0 = new Date('2026-12-30T00:00:00Z').getTime();
const TOKEN = 'ghu_SECRET1';
const NAME = 'acme/secret-app';
const COLLECTIONS = ['workflows', 'workflow_runs', 'review_items', 'github_repos', 'github_accounts', 'server_secrets', 'content'];
const READ = { contents: 'read', metadata: 'read' };
const secretRepo = (over = {}) => rawRepo({
  id: 7, full_name: NAME, name: 'secret-app', owner: { login: 'acme', type: 'Organization' }, html_url: `https://github.com/${NAME}`,
  private: true, homepage: 'https://platform.example.com', description: 'Inner tool', ...over,
});

let app, db, logs, asked, prompts, saved, world;

before(() => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'run through npm run test:automation:emu');
  app = initializeApp({ projectId: 'demo-amritos' }, 'private-test');
  db = getFirestore(app);
});
after(async () => { await deleteApp(app); });

beforeEach(async () => {
  [logs, asked, prompts, saved] = [[], [], [], []];
  process.env.GITHUB_OAUTH_CLIENT_ID = 'oauth-id';
  process.env.GITHUB_APP_CLIENT_ID = 'app-id';
  process.env.GITHUB_APP_SLUG = 'my-reader';
  world = { token: TOKEN, installations: [{ id: 5, permissions: READ, suspended_at: null }], repos: [secretRepo()], commits: true };
  for (const name of COLLECTIONS) await db.recursiveDelete(db.collection(name));
  await db.doc('content/draft').set({ content: { projects: [], expertise: [] } });
});

async function fetchImpl(input, init = {}) {
  const url = new URL(input);
  const token = (new Headers(init.headers).get('authorization') || '').replace('Bearer ', '');
  const form = init.body ? Object.fromEntries(new URLSearchParams(init.body)) : null;
  asked.push({ host: url.host, path: url.pathname, token, form });
  if (url.pathname === '/login/device/code') return Response.json({ device_code: 'DEVICE', user_code: 'AB-CD', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 });
  if (url.pathname === '/login/oauth/access_token') return Response.json({ access_token: world.token, refresh_token: 'ghr_SECRET2', expires_in: 28800 });
  if (url.pathname === '/user') return Response.json({ login: 'Octo', avatar_url: '' });
  if (url.pathname === '/user/installations') return Response.json({ total_count: world.installations.length, installations: world.installations });
  if (url.pathname === '/user/installations/5/repositories') return Response.json({ total_count: world.repos.length, repositories: world.repos });
  if (token === TOKEN) {
    if (url.pathname === `/repos/${NAME}`) return Response.json(world.repos[0]);
    if (url.pathname.endsWith('/commits')) return Response.json(world.commits ? [{}] : []);
    if (url.pathname.endsWith('/languages')) return Response.json({ CSS: 1 });
    if (url.pathname.endsWith('/readme')) {
      return Response.json({ path: 'README.md', encoding: 'base64', content: Buffer.from('# App\n![shot](docs/shot.png)').toString('base64') });
    }
  }
  return new Response('{}', { status: 404 });
}

const deps = () => ({
  db, FieldValue, fetchImpl, now: () => new Date(T0), alog: (...entry) => logs.push(entry), checkCap: async () => ({ ok: true }),
  bucket: { name: 'demo.appspot.com', file: (path) => ({ save: async () => { saved.push(path); }, delete: async () => {} }) },
  generateDraft: async (prompt) => { prompts.push(prompt); return JSON.stringify({ title: 'Team Planner', desc: 'Plans the week.', cat: 'Web', type: '.app', tags: [], skills: [] }); },
});
const call = (action, body = {}) => createAutomationHandler(deps())({ action, ...body });
const read = async (path) => (await db.doc(path).get()).data();

async function connect() {
  const { body } = await call('githubConnectStart', { access: 'private' });
  return call('githubConnectPoll', { id: body.id });
}
async function run(find = {}) {
  await db.doc('workflows/wf').set({
    name: 'Mine', enabled: false, schedule: { kind: 'daily', hour: 6, weekday: null }, createdBy: 'owner', nextRunAt: null, leaseUntil: null, leaseId: null, lastRun: null,
    steps: [
      { type: 'github.findRepos', params: find }, { type: 'filter.known', params: {} }, { type: 'images.collect', params: { maxCandidates: 8 } },
      { type: 'ai.draftProject', params: { guidance: '' } }, { type: 'review.submit', params: {} },
    ],
  });
  return runWorkflow(deps(), { id: 'wf', trigger: 'manual' });
}

test('private access is an account of its own, signed in with the GitHub App', async () => {
  const { status, body } = await connect();
  const account = { login: 'Octo', avatarUrl: '', kind: 'private', status: 'ok', installUrl: 'https://github.com/apps/my-reader/installations/new' };
  assert.deepEqual([status, body], [200, { state: 'done', account }]);
  assert.deepEqual(await read('github_accounts/octo~private'), account);
  assert.equal((await read('server_secrets/github_octo~private')).accessToken, TOKEN);
  assert.equal(await read('github_accounts/octo'), undefined);
  assert.deepEqual([...new Set(asked.filter(({ form }) => form).map(({ form }) => form.client_id))], ['app-id']);

  assert.equal((await call('githubDisconnect', { login: 'octo~private' })).status, 200);
  assert.equal(await read('server_secrets/github_octo~private'), undefined);
});

test('without its client ID private access says so, and nothing is asked', async () => {
  delete process.env.GITHUB_APP_CLIENT_ID;
  assert.deepEqual(await call('githubConnectStart', { access: 'private' }), { status: 400, body: { error: 'github-app-not-configured' } });
  assert.deepEqual(asked, []);
});

test('a sign-in that could write, or is none of a GitHub App, is not saved', async () => {
  world.installations = [{ id: 5, permissions: { ...READ, contents: 'write' } }];
  assert.equal((await connect()).body.error, 'github-auth');
  world.installations = [];
  world.token = 'gho_OTHER';
  assert.equal((await connect()).body.error, 'github-auth');
  assert.equal((await db.collection('github_accounts').get()).size, 0);
  assert.equal((await db.collection('server_secrets').get()).size, 0);
});

test('a private repository goes to Review without its link, its pictures or its name in the logs', async () => {
  await connect();
  const result = await run();
  assert.equal(result.created, 1, result.summary);
  const item = await read('review_items/repo_7');
  assert.equal(item.repo.private, true);
  assert.equal(item.relationship, 'organization_member');
  assert.deepEqual(item.proposal.links, [{ label: 'Platform', href: 'https://platform.example.com/' }]);
  assert.deepEqual([item.images, item.proposal.image, item.flags], [[], '', ['needs-images']]);
  assert.deepEqual(saved, []);
  assert.match(prompts[0].systemPrompt, /repository is private/);
  assert.doesNotMatch(JSON.stringify(logs), /secret-app|SECRET/);
  assert.deepEqual((await read('content/draft')).content.projects, []);
});

test('the settings of a workflow count for private repositories too', async () => {
  await connect();
  assert.equal((await run({ relationship: ['owner'] })).found, 0);
  assert.equal((await run({ accounts: ['octo~private'], nameContains: 'other' })).found, 0);
  world.commits = false;
  assert.equal((await run()).created, 0);
  world.installations[0].suspended_at = '2026-12-01T00:00:00Z';
  assert.equal((await run()).found, 0);
});

test('an installation that may write later on is left out', async () => {
  await connect();
  world.installations[0].permissions = { ...READ, contents: 'write' };
  assert.equal((await run()).found, 0);
});

test('a failure keeps the private name out of the logs and marks it for the agent', async () => {
  await connect();
  world.repos[0] = secretRepo();
  const bad = { ...deps(), checkCap: async () => { throw new Error(`broken for ${NAME}`); } };
  await run({ nameContains: 'none' });
  await db.doc('workflows/wf').update({ 'steps': (await read('workflows/wf')).steps.map((step, i) => (i ? step : { ...step, params: {} })) });
  const { failed } = await runWorkflow(bad, { id: 'wf', trigger: 'manual' });
  assert.deepEqual(failed.map(({ repo, private: isPrivate }) => [repo, isPrivate]), [[NAME, true]]);
  assert.doesNotMatch(JSON.stringify(logs), /secret-app/);
});

test('a pasted link works for the owner after signing in, never for the agent', async () => {
  const url = `https://github.com/${NAME}`;
  assert.equal((await call('draftFromLink', { url })).body.error, 'github-not-found');
  await connect();
  await assert.rejects(draftFromLink(deps(), { url }), { code: 'github-not-found' });
  const { body } = await call('draftFromLink', { url });
  assert.deepEqual([body.outcome, body.itemId], ['created', 'repo_7']);
  assert.equal((await call('draftAgain', { id: 'repo_7' })).body.outcome, 'drafted');
});

test('approving refuses the private name, and the project has no trace of it', async () => {
  await connect();
  await run();
  const ref = db.doc('review_items/repo_7');
  await ref.update({ 'proposal.image': 'assets/a.png', 'proposal.links': [{ label: 'Code', href: `https://github.com/${NAME.toUpperCase()}` }] });
  const refused = await call('approveItem', { id: 'repo_7' });
  assert.deepEqual([refused.status, refused.body.error, refused.body.fields], [409, 'private-name', ['links']]);
  await ref.update({ 'proposal.links': [] });
  assert.equal((await call('approveItem', { id: 'repo_7' })).body.outcome, 'approved');
  const { projects } = (await read('content/draft')).content;
  assert.equal(projects.length, 1);
  assert.doesNotMatch(JSON.stringify(projects), /secret-app|acme/i);
  // It is known now, so the next run leaves it alone.
  assert.equal((await run()).created, 0);
});
