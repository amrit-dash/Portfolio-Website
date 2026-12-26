// GitHub accounts against the Firestore emulator. Run: npm run test:automation:emu
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { createAccounts } = require('../../functions/automation/accounts');
const { createAutomationHandler } = require('../../functions/automation/endpoint');
const { fakeGithub, reply } = require('./fake-github.cjs');

// firebase-admin is installed for the functions, not at the repository root.
const functionsRequire = createRequire(require.resolve('../../functions/index.js'));
const { initializeApp, deleteApp } = functionsRequire('firebase-admin/app');
const { getFirestore, FieldValue } = functionsRequire('firebase-admin/firestore');

const DEVICE = 'POST github.com/login/device/code';
const TOKEN = 'POST github.com/login/oauth/access_token';
const VIEWER = 'GET api.github.com/user';
const HOUR = 3600e3;
const T0 = new Date('2026-12-26T00:00:00Z').getTime();

let app, db, clock, logs;

before(() => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'run through npm run test:automation:emu');
  app = initializeApp({ projectId: 'demo-amritos' }, 'accounts-test');
  db = getFirestore(app);
});
after(async () => { await deleteApp(app); });

beforeEach(async () => {
  clock = T0;
  logs = [];
  process.env.GITHUB_OAUTH_CLIENT_ID = 'cid';
  for (const name of ['server_secrets', 'github_accounts']) await db.recursiveDelete(db.collection(name));
});

const deps = (fetchImpl) => ({ db, FieldValue, fetchImpl, now: () => new Date(clock), alog: (...args) => logs.push(args) });
const noSleep = async () => {};
// The real database, with chosen runTransaction calls (counted from 1) failing.
function flakyDb(failing) {
  const flaky = {
    transactions: 0,
    collection: (name) => db.collection(name),
    batch: () => db.batch(),
    async runTransaction(fn) {
      flaky.transactions += 1;
      if (failing.includes(flaky.transactions)) throw new Error('write failed ACCESS-2 REFRESH-2');
      return db.runTransaction(fn);
    },
  };
  return flaky;
}
const read = async (path) => (await db.doc(path).get()).data();
const deviceDocs = async () => (await db.collection('server_secrets').get()).docs.filter((d) => d.id.startsWith('github_device_'));
const started = () => reply({ device_code: 'DEVICE-SECRET', user_code: 'AB-CD', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 });
const viewer = (scopes = '') => reply({ login: 'Octo', avatar_url: 'https://a.test/1' }, { headers: scopes === null ? {} : { 'x-oauth-scopes': scopes } });
const expiring = (n) => reply({ access_token: `ACCESS-${n}`, refresh_token: `REFRESH-${n}`, expires_in: 28800 });
const bearer = async (gh, client) => {
  await client.getLanguages('octo/demo');
  return gh.calls.at(-1).headers.get('authorization');
};
const LANGS = { 'GET api.github.com/repos/octo/demo/languages': () => reply({}) };

async function seed(over = {}) {
  await db.doc('server_secrets/github_octo').set({
    kind: 'token', accessToken: 'ACCESS-1', refreshToken: 'REFRESH-1', expiresAt: new Date(T0 + 8 * HOUR), refreshLease: null, ...over,
  });
  await db.doc('github_accounts/octo').set({ login: 'Octo', avatarUrl: 'https://a.test/1', kind: 'signed-in', status: 'ok' });
}

test('connecting stores the token server-side only', async () => {
  const gh = fakeGithub({
    ...LANGS, [DEVICE]: started(), [VIEWER]: viewer(),
    [TOKEN]: [reply({ error: 'authorization_pending' }), reply({ error: 'slow_down', interval: 10 }), expiring(1)],
  });
  const handle = createAutomationHandler(deps(gh.fetchImpl));
  const start = await handle({ action: 'githubConnectStart' });
  assert.equal(start.status, 200);
  assert.deepEqual(Object.keys(start.body).sort(), ['expiresIn', 'id', 'interval', 'userCode', 'verificationUri']);
  assert.equal(start.body.expiresIn, 900);
  assert.equal((await read(`server_secrets/github_device_${start.body.id}`)).deviceCode, 'DEVICE-SECRET');

  const poll = () => handle({ action: 'githubConnectPoll', id: start.body.id });
  assert.deepEqual(await poll(), { status: 200, body: { state: 'pending' } });
  assert.deepEqual(await poll(), { status: 200, body: { state: 'slow-down', interval: 10 } });
  const done = await poll();
  const account = { login: 'Octo', avatarUrl: 'https://a.test/1', kind: 'signed-in', status: 'ok' };
  assert.deepEqual(done, { status: 200, body: { state: 'done', account } });

  assert.equal((await read('server_secrets/github_octo')).accessToken, 'ACCESS-1');
  assert.deepEqual(await read('github_accounts/octo'), account);
  assert.equal((await deviceDocs()).length, 0);
  assert.ok(!/ACCESS|REFRESH|DEVICE-SECRET/.test(JSON.stringify([start, done, logs])));

  const accounts = createAccounts(deps(gh.fetchImpl));
  assert.equal(await bearer(gh, await accounts.clientFor('Octo')), 'Bearer ACCESS-1');
});

test('without a client ID, connecting says it is not configured', async () => {
  delete process.env.GITHUB_OAUTH_CLIENT_ID;
  const gh = fakeGithub({});
  assert.deepEqual(await createAccounts(deps(gh.fetchImpl)).connectStart(), { error: 'github-not-configured' });
  assert.equal(gh.calls.length, 0);
});

test('a token with scopes, or with unknown scopes, is rejected and not stored', async () => {
  for (const scopes of ['repo', null]) {
    const gh = fakeGithub({ [DEVICE]: started(), [TOKEN]: expiring(1), [VIEWER]: viewer(scopes) });
    const accounts = createAccounts(deps(gh.fetchImpl));
    const { id } = await accounts.connectStart();
    await assert.rejects(accounts.connectPoll({ id }), (e) => e.code === 'github-auth' && /permission/.test(e.message));
    assert.equal((await db.collection('server_secrets').get()).size, 0);
    assert.equal((await db.collection('github_accounts').get()).size, 0);
  }
});

test('a brief GitHub failure after sign-in does not waste it', async () => {
  const down = () => reply({}, { status: 503 });
  const gh = fakeGithub({ [DEVICE]: started(), [TOKEN]: expiring(1), [VIEWER]: [down(), down(), viewer()] });
  const accounts = createAccounts({ ...deps(gh.fetchImpl), sleep: noSleep });
  const { id } = await accounts.connectStart();
  assert.equal((await accounts.connectPoll({ id })).state, 'done');
  assert.equal((await read('server_secrets/github_octo')).accessToken, 'ACCESS-1');
});

test('reading the signed-in account stops after three failures, and at once when refused', async () => {
  for (const [status, code, tries] of [[503, 'github-unavailable', 3], [401, 'github-auth', 1]]) {
    const gh = fakeGithub({ [DEVICE]: started(), [TOKEN]: expiring(1), [VIEWER]: () => reply({}, { status }) });
    const accounts = createAccounts({ ...deps(gh.fetchImpl), sleep: noSleep });
    const { id } = await accounts.connectStart();
    await assert.rejects(accounts.connectPoll({ id }), { code });
    assert.equal(gh.calls.filter((c) => c.url.pathname === '/user').length, tries);
    assert.equal((await db.collection('server_secrets').get()).size, 0);
  }
});

test('denied, expired and unknown sign-ins leave nothing behind', async () => {
  const gh = fakeGithub({ [DEVICE]: () => started(), [TOKEN]: reply({ error: 'access_denied' }) });
  const accounts = createAccounts(deps(gh.fetchImpl));
  const first = await accounts.connectStart();
  assert.deepEqual(await accounts.connectPoll({ id: first.id }), { state: 'denied' });
  assert.equal((await deviceDocs()).length, 0);

  const second = await accounts.connectStart();
  clock += 16 * 60e3;
  const before = gh.calls.length;
  assert.deepEqual(await accounts.connectPoll({ id: second.id }), { state: 'expired' });
  assert.equal(gh.calls.length, before);
  assert.equal((await deviceDocs()).length, 0);

  for (const id of ['../octo', 'octo', undefined, 7]) assert.deepEqual(await accounts.connectPoll({ id }), { state: 'expired' });
});

test('an abandoned sign-in is removed by the next one, without touching tokens', async () => {
  await seed();
  const gh = fakeGithub({ [DEVICE]: () => started() });
  const accounts = createAccounts(deps(gh.fetchImpl));
  const old = await accounts.connectStart();
  clock += 16 * 60e3;
  const fresh = await accounts.connectStart();
  assert.deepEqual((await deviceDocs()).map((d) => d.id), [`github_device_${fresh.id}`]);
  assert.notEqual(old.id, fresh.id);
  assert.equal((await read('server_secrets/github_octo')).accessToken, 'ACCESS-1');
});

test('clientFor leaves a token alone when it has time left or never expires', async () => {
  const gh = fakeGithub(LANGS);
  const accounts = createAccounts(deps(gh.fetchImpl));
  await seed({ expiresAt: new Date(T0 + 6 * 60e3) });
  assert.equal(await bearer(gh, await accounts.clientFor('octo')), 'Bearer ACCESS-1');
  await seed({ expiresAt: null, refreshToken: null });
  assert.equal(await bearer(gh, await accounts.clientFor('octo')), 'Bearer ACCESS-1');
});

test('simultaneous calls from separate instances refresh once and save the new pair', async () => {
  await seed({ expiresAt: new Date(T0 + 4 * 60e3) });
  const gh = fakeGithub({
    ...LANGS,
    [TOKEN]: [async () => { await new Promise((r) => setTimeout(r, 300)); return expiring(2); }],
  });
  const clients = await Promise.all([1, 2, 3].map(() => createAccounts(deps(gh.fetchImpl)).clientFor('octo')));
  assert.equal(gh.calls.length, 1);
  assert.equal(gh.calls[0].form.refresh_token, 'REFRESH-1');
  for (const c of clients) assert.equal(await bearer(gh, c), 'Bearer ACCESS-2');
  const secret = await read('server_secrets/github_octo');
  assert.equal(secret.refreshToken, 'REFRESH-2');
  assert.equal(secret.expiresAt.toMillis(), T0 + 8 * HOUR);
  assert.equal(secret.refreshLease, null);
});

test('a lease left by a crashed refresh expires', async () => {
  await seed({ expiresAt: new Date(T0 - HOUR), refreshLease: { id: 'crashed', until: new Date(T0 - 1) } });
  const gh = fakeGithub({ ...LANGS, [TOKEN]: expiring(2) });
  assert.equal(await bearer(gh, await createAccounts(deps(gh.fetchImpl)).clientFor('octo')), 'Bearer ACCESS-2');
});

test('a live lease is waited for, not ignored', async () => {
  await seed({ expiresAt: new Date(T0), refreshLease: { id: 'other', until: new Date(T0 + 30e3) } });
  const gh = fakeGithub({ ...LANGS, [TOKEN]: expiring(2) });
  const counted = flakyDb([]);
  const waiting = createAccounts({ ...deps(gh.fetchImpl), db: counted }).clientFor('octo');
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(gh.calls.length, 0);
  assert.equal(counted.transactions, 1, 'waiting uses plain reads');
  clock += 31e3;
  assert.equal(await bearer(gh, await waiting), 'Bearer ACCESS-2');
});

test('a refused refresh asks for a new sign-in', async () => {
  await seed({ expiresAt: new Date(T0) });
  const gh = fakeGithub({ [TOKEN]: reply({ error: 'bad_refresh_token' }) });
  const accounts = createAccounts(deps(gh.fetchImpl));
  await assert.rejects(accounts.clientFor('octo'), { code: 'github-auth' });
  assert.equal((await read('github_accounts/octo')).status, 'reconnect');
  await assert.rejects(accounts.clientFor('octo'), { code: 'github-auth' });
  assert.equal(gh.calls.length, 1);
});

test('a refreshed pair is saved even when the first writes fail', async () => {
  await seed({ expiresAt: new Date(T0) });
  const gh = fakeGithub({ ...LANGS, [TOKEN]: [expiring(2)] });
  // Call 1 claims the lease; 2 and 3 are the first two saves.
  const accounts = createAccounts({ ...deps(gh.fetchImpl), db: flakyDb([2, 3]), sleep: noSleep });
  assert.equal(await bearer(gh, await accounts.clientFor('octo')), 'Bearer ACCESS-2');
  assert.equal((await read('server_secrets/github_octo')).refreshToken, 'REFRESH-2');
});

test('the lease outlasts a slow refresh and every save retry', async () => {
  await seed({ expiresAt: new Date(T0) });
  const gh = fakeGithub({ [TOKEN]: () => { clock += 15e3; return expiring(2); } });
  let other;
  let pauses = 0;
  const sleep = async (ms) => {
    clock += ms + 20e3; // each failed save also took 20 s
    pauses += 1;
    if (pauses < 3) return;
    other = createAccounts(deps(gh.fetchImpl)).clientFor('octo');
    await new Promise((r) => setTimeout(r, 300));
  };
  await createAccounts({ ...deps(gh.fetchImpl), db: flakyDb([2, 3, 4]), sleep }).clientFor('octo');
  await other;
  assert.equal(gh.calls.length, 1);
});

test('a pair that cannot be saved is reported without quoting it', async () => {
  await seed({ expiresAt: new Date(T0) });
  const gh = fakeGithub({ [TOKEN]: [expiring(2)] });
  const flaky = flakyDb([2, 3, 4, 5, 6, 7, 8, 9]);
  const accounts = createAccounts({ ...deps(gh.fetchImpl), db: flaky, sleep: noSleep });
  await assert.rejects(accounts.clientFor('octo'), (e) => e.code === 'github-unavailable' && !/ACCESS|REFRESH/.test(e.stack));
  assert.equal(flaky.transactions, 5);
});

test('a refused refresh uses a newer stored pair instead of asking for a new sign-in', async () => {
  // The second case is a pair stored while this caller still holds the lease.
  for (const keepLease of [false, true]) {
    await seed({ expiresAt: new Date(T0) });
    const gh = fakeGithub({
      ...LANGS,
      [TOKEN]: [async () => {
        await db.doc('server_secrets/github_octo').update({
          accessToken: 'ACCESS-9', refreshToken: 'REFRESH-9', expiresAt: new Date(T0 + 8 * HOUR),
          ...(keepLease ? {} : { refreshLease: null }),
        });
        return reply({ error: 'bad_refresh_token' });
      }],
    });
    assert.equal(await bearer(gh, await createAccounts(deps(gh.fetchImpl)).clientFor('octo')), 'Bearer ACCESS-9');
    assert.equal((await read('github_accounts/octo')).status, 'ok');
    assert.equal((await read('server_secrets/github_octo')).refreshLease, null);
  }
});

test('a refused refresh waits when another instance now holds the lease', async () => {
  await seed({ expiresAt: new Date(T0) });
  const secret = db.doc('server_secrets/github_octo');
  const gh = fakeGithub({
    ...LANGS,
    [TOKEN]: [async () => {
      await secret.update({ refreshLease: { id: 'other', until: new Date(T0 + 30e3) } });
      return reply({ error: 'bad_refresh_token' });
    }],
  });
  const sleep = () => secret.update({
    accessToken: 'ACCESS-9', refreshToken: 'REFRESH-9', expiresAt: new Date(T0 + 8 * HOUR), refreshLease: null,
  });
  const accounts = createAccounts({ ...deps(gh.fetchImpl), sleep });
  assert.equal(await bearer(gh, await accounts.clientFor('octo')), 'Bearer ACCESS-9');
});

test('GitHub being down during a refresh keeps the account and frees the lease', async () => {
  await seed({ expiresAt: new Date(T0) });
  const gh = fakeGithub({ ...LANGS, [TOKEN]: [reply({}, { status: 503 }), expiring(2)] });
  const accounts = createAccounts(deps(gh.fetchImpl));
  await assert.rejects(accounts.clientFor('octo'), { code: 'github-unavailable' });
  assert.equal((await read('github_accounts/octo')).status, 'ok');
  assert.equal(await bearer(gh, await accounts.clientFor('octo')), 'Bearer ACCESS-2');
});

test('an expired token with nothing to refresh it asks for a new sign-in', async () => {
  await seed({ expiresAt: new Date(T0), refreshToken: null });
  await assert.rejects(createAccounts(deps(fakeGithub({}).fetchImpl)).clientFor('octo'), { code: 'github-auth' });
  assert.equal((await read('github_accounts/octo')).status, 'reconnect');
});

test('disconnecting during a refresh does not bring the token back', async () => {
  await seed({ expiresAt: new Date(T0) });
  let accounts;
  const gh = fakeGithub({ [TOKEN]: async () => { await accounts.disconnect({ login: 'Octo' }); return expiring(2); } });
  accounts = createAccounts(deps(gh.fetchImpl));
  await assert.rejects(accounts.clientFor('octo'), { code: 'github-not-found' });
  assert.equal(await read('server_secrets/github_octo'), undefined);
  assert.equal(await read('github_accounts/octo'), undefined);
});

test('watching confirms the name, and gives an unsigned client', async () => {
  const gh = fakeGithub({
    ...LANGS,
    'GET api.github.com/users/some-org': reply({ login: 'Some-Org', avatar_url: 'https://a.test/2', type: 'Organization' }),
    'GET api.github.com/users/nobody': reply({}, { status: 404 }),
    'GET api.github.com/users/robot': reply({ login: 'robot', type: 'Bot' }),
  });
  const handle = createAutomationHandler(deps(gh.fetchImpl));
  const account = { login: 'Some-Org', avatarUrl: 'https://a.test/2', kind: 'watched', status: 'ok' };
  assert.deepEqual(await handle({ action: 'githubWatch', login: ' some-org ' }), { status: 200, body: { account } });
  assert.deepEqual(await read('github_accounts/some-org'), account);
  for (const login of ['nobody', 'robot', 'a/b', undefined]) {
    const res = await handle({ action: 'githubWatch', login });
    assert.equal(res.status, 404);
    assert.equal(res.body.error, 'github-not-found');
  }
  assert.equal((await db.collection('github_accounts').get()).size, 1);
  assert.equal(await bearer(gh, await createAccounts(deps(gh.fetchImpl)).clientFor('some-org')), null);
});

test('watching a signed-in account keeps it signed in; disconnecting removes both records', async () => {
  await seed();
  const gh = fakeGithub({ 'GET api.github.com/users/octo': reply({ login: 'Octo', type: 'User' }) });
  const handle = createAutomationHandler(deps(gh.fetchImpl));
  assert.equal((await handle({ action: 'githubWatch', login: 'octo' })).body.account.kind, 'signed-in');
  assert.deepEqual(await handle({ action: 'githubDisconnect', login: 'Octo' }), { status: 200, body: { ok: true } });
  assert.equal(await read('server_secrets/github_octo'), undefined);
  assert.equal(await read('github_accounts/octo'), undefined);
});

test('a rate limit reaches the caller with its reset time', async () => {
  const gh = fakeGithub({ 'GET api.github.com/users/octo': reply({}, { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1798300000' } }) });
  const res = await createAutomationHandler(deps(gh.fetchImpl))({ action: 'githubWatch', login: 'octo' });
  assert.equal(res.status, 429);
  assert.equal(res.body.error, 'github-rate-limit');
  assert.equal(res.body.resetAt, new Date(1798300000e3).toISOString());
});

/* ---------- a client GitHub refused ---------- */

test('a refused token is renewed although it has time left, by one caller only', async () => {
  await seed();
  const gh = fakeGithub({ ...LANGS, [TOKEN]: [async () => { await new Promise((r) => setTimeout(r, 300)); return expiring(2); }] });
  const callers = [1, 2].map(() => createAccounts(deps(gh.fetchImpl)));
  const refused = await Promise.all(callers.map((accounts) => accounts.clientFor('octo')));
  const fresh = await Promise.all(callers.map((accounts, i) => accounts.clientFor('octo', { refused: refused[i] })));
  assert.deepEqual(gh.calls.map((c) => c.form.refresh_token), ['REFRESH-1']);
  for (const client of fresh) assert.equal(await bearer(gh, client), 'Bearer ACCESS-2');
  // Somebody who is refused later finds the new pair.
  assert.equal(await bearer(gh, await callers[0].clientFor('octo', { refused: refused[0] })), 'Bearer ACCESS-2');
  assert.equal(gh.calls.filter((c) => c.form).length, 1);
});

test('only a refused renewal asks for a new sign-in; an outage does not', async () => {
  for (const [answer, code, status] of [
    [reply({}, { status: 503 }), 'github-unavailable', 'ok'],
    [reply({ error: 'bad_refresh_token' }), 'github-auth', 'reconnect'],
  ]) {
    await seed();
    const accounts = createAccounts(deps(fakeGithub({ [TOKEN]: answer }).fetchImpl));
    const refused = await accounts.clientFor('octo');
    await assert.rejects(accounts.clientFor('octo', { refused }), { code });
    assert.equal((await read('github_accounts/octo')).status, status);
    const secret = await read('server_secrets/github_octo');
    if (status === 'ok') assert.deepEqual([secret.refreshToken, secret.refreshLease], ['REFRESH-1', null]);
    else assert.equal(secret, undefined);
  }
});

test('requireSignIn leaves alone what may still work', async () => {
  const accounts = createAccounts(deps(fakeGithub({}).fetchImpl));
  const lease = { id: 'other', until: new Date(T0 + 30e3) };
  const cases = [
    [{ refreshToken: null, expiresAt: null }, true],
    [{ refreshToken: null, expiresAt: null, refreshLease: lease }, false],
    [{}, false], // its refresh token was not refused
    [{ accessToken: 'ACCESS-9', refreshToken: null }, false],
  ];
  for (const [now, expected] of cases) {
    await seed();
    const client = await accounts.clientFor('octo');
    await seed(now);
    assert.equal(await accounts.requireSignIn('octo', client), expected);
    assert.equal((await read('github_accounts/octo')).status, expected ? 'reconnect' : 'ok');
    assert.equal(!!(await read('server_secrets/github_octo')), !expected);
  }
  await db.doc('github_accounts/octo').update({ status: 'ok' });
  await db.doc('server_secrets/github_octo').delete();
  assert.equal(await accounts.requireSignIn('octo'), true);
});

test('a refusal while the new pair is not saved yet loses nothing', async () => {
  await seed({ expiresAt: new Date(T0 + 6 * 60e3) });
  let runner;
  let old;
  const gh = fakeGithub({ ...LANGS, [TOKEN]: async () => { await runner.requireSignIn('octo', old); return expiring(2); } });
  runner = createAccounts(deps(gh.fetchImpl));
  old = await runner.clientFor('octo');
  clock += 2 * 60e3;
  assert.equal(await bearer(gh, await createAccounts(deps(gh.fetchImpl)).clientFor('octo')), 'Bearer ACCESS-2');
  assert.equal((await read('github_accounts/octo')).status, 'ok');
});
