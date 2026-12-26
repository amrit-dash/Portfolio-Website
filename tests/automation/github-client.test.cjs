const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createGithubClient, startDeviceFlow, pollDeviceFlow, refreshToken,
} = require('../../functions/automation/github-client');
const { fakeGithub, reply, rawRepo } = require('./fake-github.cjs');

const API = 'GET api.github.com';
const DEVICE = 'POST github.com/login/device/code';
const TOKEN = 'POST github.com/login/oauth/access_token';
const client = (routes, token) => {
  const gh = fakeGithub(routes);
  return { ...gh, api: createGithubClient({ fetchImpl: gh.fetchImpl, token }) };
};

test('signed-in listing asks for public repositories by affiliation and follows pages', async () => {
  const { api, calls } = client({
    [`${API}/user/repos`]: [
      reply([rawRepo()], { headers: { link: '<https://api.github.com/user/repos?page=2>; rel="next", <https://api.github.com/user/repos?page=2>; rel="last"' } }),
      reply([rawRepo({ id: 43, full_name: 'octo/two', name: 'two' })], { headers: { link: '<https://api.github.com/user/repos?page=1>; rel="prev"' } }),
    ],
  }, 'tok');
  const repos = await api.listForAccount({ kind: 'signed-in', login: 'octo', affiliation: 'owner,collaborator' });
  assert.deepEqual(repos.map((r) => r.repoId), [42, 43]);
  assert.deepEqual(calls.map((c) => c.url.searchParams.get('page')), ['1', '2']);
  for (const { url, headers } of calls) {
    assert.equal(url.searchParams.get('visibility'), 'public');
    assert.equal(url.searchParams.get('affiliation'), 'owner,collaborator');
    assert.equal(url.searchParams.has('type'), false);
    assert.equal(headers.get('authorization'), 'Bearer tok');
    assert.equal(headers.get('user-agent'), 'portfolio-automation');
  }
});

test('watched listing uses the public owned repositories of that name', async () => {
  const { api, calls } = client({ [`${API}/users/some-org/repos`]: reply([rawRepo()]) });
  assert.equal((await api.listForAccount({ kind: 'watched', login: 'some-org' })).length, 1);
  assert.equal(calls[0].url.searchParams.get('type'), 'owner');
  assert.equal(calls[0].headers.has('authorization'), false);
});

test('private repositories are dropped', async () => {
  const { api } = client({
    [`${API}/user/repos`]: reply([rawRepo({ private: true }), rawRepo({ id: 43 })]),
    [`${API}/repos/octo/hidden`]: reply(rawRepo({ private: true })),
  }, 'tok');
  assert.deepEqual((await api.listForAccount({ kind: 'signed-in', login: 'octo', affiliation: 'owner' })).map((r) => r.repoId), [43]);
  assert.equal(await api.getRepo('octo/hidden'), null);
});

test('an unknown affiliation is refused before any request', async () => {
  const { api, calls } = client({}, 'tok');
  await assert.rejects(api.listForAccount({ kind: 'signed-in', login: 'octo', affiliation: 'owner&type=all' }), /affiliation/);
  assert.equal(calls.length, 0);
});

test('getRepo maps every field, and a renamed repository keeps its ID', async () => {
  // fetch follows GitHub's redirect itself, so the old address answers with the new repository.
  const { api } = client({
    [`${API}/repos/octo/demo`]: reply(rawRepo()),
    [`${API}/repos/octo/old-name`]: reply(rawRepo()),
    [`${API}/repos/octo/gone`]: reply({ message: 'Not Found' }, { status: 404 }),
  });
  const repo = await api.getRepo('octo/demo');
  assert.deepEqual(repo, {
    repoId: 42, fullName: 'octo/demo', name: 'demo', owner: 'octo', url: 'https://github.com/octo/demo',
    description: 'A demo', homepage: '', defaultBranch: 'main', fork: false, archived: false, private: false,
    topics: ['web'], pushedAt: '2026-12-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z', language: 'JavaScript',
  });
  const renamed = await api.getRepo('octo/old-name');
  assert.equal(renamed.fullName, 'octo/demo');
  assert.equal(renamed.repoId, repo.repoId);
  assert.equal(await api.getRepo('octo/gone'), null);
});

test('names GitHub does not allow never reach a URL', async () => {
  const { api, calls } = client({});
  for (const name of ['octo', 'octo/..', 'octo/.', '../demo', 'octo/a/b', 'octo/a?b', 'octo/a#b', 'octo/a%2Fb', '-octo/demo', 'oc.to/demo', `${'a'.repeat(40)}/demo`, `octo/${'a'.repeat(101)}`, '', null]) {
    await assert.rejects(api.getRepo(name), { code: 'github-not-found' }, String(name));
  }
  await assert.rejects(api.getAccount('a/b'), { code: 'github-not-found' });
  await assert.rejects(api.hasCommitsBy('octo/demo', 'x&y'), { code: 'github-not-found' });
  await assert.rejects(api.listFiles('octo/demo', '../../../user'), { code: 'github-not-found' });
  assert.equal(calls.length, 0);
});

test('failures carry a code and never the response body', async () => {
  const reset = 1798300000;
  const cases = [
    [reply({ message: 'BODY' }, { status: 401 }), 'github-auth'],
    [reply({ message: 'BODY' }, { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } }), 'github-rate-limit'],
    [reply({ message: 'BODY' }, { status: 429, headers: { 'retry-after': '30' } }), 'github-rate-limit'],
    [reply({ message: 'BODY secondary rate limit' }, { status: 403 }), 'github-rate-limit'],
    [reply({ message: 'BODY' }, { status: 403 }), 'github-unavailable'],
    [reply({ message: 'BODY' }, { status: 502 }), 'github-unavailable'],
    [reply('BODY not json'), 'github-unavailable'],
    [() => { throw new Error('BODY socket'); }, 'github-unavailable'],
  ];
  for (const [route, code] of cases) {
    const { api } = client({ [`${API}/repos/octo/demo`]: route }, 'tok-secret');
    await assert.rejects(api.getRepo('octo/demo'), (e) => {
      assert.equal(e.code, code);
      assert.ok(!/BODY|tok-secret/.test(`${e.message}${e.stack}${e.cause}`));
      if (code === 'github-rate-limit') assert.ok(e.resetAt instanceof Date && !Number.isNaN(e.resetAt.getTime()));
      return true;
    });
  }
  const { api } = client({ [`${API}/repos/octo/demo`]: cases[1][0] });
  await assert.rejects(api.getRepo('octo/demo'), (e) => e.resetAt.getTime() === reset * 1000);
});

test('getReadme decodes the text, and gives null when there is none', async () => {
  const { api } = client({
    [`${API}/repos/octo/demo/readme`]: reply({ path: 'docs/README.md', encoding: 'base64', content: Buffer.from('# Héllo').toString('base64') }),
    [`${API}/repos/octo/none/readme`]: reply({}, { status: 404 }),
  });
  assert.deepEqual(await api.getReadme('octo/demo'), { path: 'docs/README.md', text: '# Héllo' });
  assert.equal(await api.getReadme('octo/none'), null);
});

test('listFiles returns files only and treats an empty repository as no files', async () => {
  const { api, calls } = client({
    [`${API}/repos/octo/demo/git/trees/feature%2Fx`]: reply({ tree: [{ type: 'tree', path: 'a' }, { type: 'blob', path: 'a/b.png', size: 9 }] }),
    [`${API}/repos/octo/empty/git/trees/main`]: reply({}, { status: 409 }),
  });
  assert.deepEqual(await api.listFiles('octo/demo', 'feature/x'), [{ path: 'a/b.png', size: 9 }]);
  assert.equal(calls[0].url.searchParams.get('recursive'), '1');
  assert.deepEqual(await api.listFiles('octo/empty', 'main'), []);
});

test('listFiles says when GitHub cut the list short', async () => {
  const tree = [{ type: 'blob', path: 'a.png', size: 9 }];
  const { api } = client({
    [`${API}/repos/octo/demo/git/trees/main`]: [reply({ tree, truncated: true }), reply({ tree, truncated: false })],
    [`${API}/repos/octo/empty/git/trees/main`]: reply({}, { status: 409 }),
  });
  const cut = await api.listFiles('octo/demo', 'main');
  assert.equal(cut.truncated, true);
  assert.deepEqual(cut, [{ path: 'a.png', size: 9 }]);
  assert.equal((await api.listFiles('octo/demo', 'main')).truncated, false);
  assert.equal((await api.listFiles('octo/empty', 'main')).truncated, false);
});

test('release, commits and languages', async () => {
  const { api, calls } = client({
    [`${API}/repos/octo/demo/releases/latest`]: reply({ tag_name: 'v2' }),
    [`${API}/repos/octo/none/releases/latest`]: reply({}, { status: 404 }),
    [`${API}/repos/octo/demo/commits`]: [reply([{ sha: 'a' }]), reply([])],
    [`${API}/repos/octo/none/commits`]: reply({}, { status: 409 }),
    [`${API}/repos/octo/demo/languages`]: reply({ TypeScript: 10, CSS: 2 }),
  });
  assert.equal(await api.getLatestReleaseTag('octo/demo'), 'v2');
  assert.equal(await api.getLatestReleaseTag('octo/none'), null);
  assert.equal(await api.hasCommitsBy('octo/demo', 'me'), true);
  assert.equal(calls[2].url.searchParams.get('author'), 'me');
  assert.equal(await api.hasCommitsBy('octo/demo', 'me'), false);
  assert.equal(await api.hasCommitsBy('octo/none', 'me'), false);
  assert.deepEqual(await api.getLanguages('octo/demo'), ['TypeScript', 'CSS']);
});

test('getViewer tells empty scopes from an absent header', async () => {
  const me = { login: 'octo', avatar_url: 'https://a.test/1' };
  const { api } = client({
    [`${API}/user`]: [reply(me, { headers: { 'x-oauth-scopes': '' } }), reply(me, { headers: { 'x-oauth-scopes': 'repo, gist' } }), reply(me)],
  }, 'tok');
  assert.deepEqual(await api.getViewer(), { login: 'octo', avatarUrl: 'https://a.test/1', scopes: [] });
  assert.deepEqual((await api.getViewer()).scopes, ['repo', 'gist']);
  assert.equal((await api.getViewer()).scopes, null);
});

test('startDeviceFlow sends the client ID and no scope', async () => {
  const { fetchImpl, calls } = fakeGithub({
    [DEVICE]: reply({ device_code: 'dev', user_code: 'AB-CD', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }),
  });
  assert.deepEqual(await startDeviceFlow({ fetchImpl, clientId: 'cid' }), {
    deviceCode: 'dev', userCode: 'AB-CD', verificationUri: 'https://github.com/login/device', expiresIn: 900, interval: 5,
  });
  assert.deepEqual(calls[0].form, { client_id: 'cid' });
  assert.equal(calls[0].headers.get('accept'), 'application/json');
});

test('startDeviceFlow explains a disabled or unknown app', async () => {
  for (const route of [reply({ error: 'device_flow_disabled' }), reply({ error: 'Not Found' }, { status: 404 })]) {
    const { fetchImpl } = fakeGithub({ [DEVICE]: route });
    await assert.rejects(startDeviceFlow({ fetchImpl, clientId: 'cid' }), { code: 'github-not-configured' });
  }
});

test('pollDeviceFlow reports each state, with tokens only when done', async () => {
  const cases = [
    [{ error: 'authorization_pending' }, { state: 'pending' }],
    [{ error: 'slow_down', interval: 10 }, { state: 'slow-down', interval: 10 }],
    [{ error: 'expired_token' }, { state: 'expired' }],
    [{ error: 'incorrect_device_code' }, { state: 'expired' }],
    [{ error: 'access_denied' }, { state: 'denied' }],
    [{ access_token: 'a', token_type: 'bearer', scope: '' }, { state: 'done', tokens: { accessToken: 'a', refreshToken: null, expiresIn: null } }],
    [{ access_token: 'a', refresh_token: 'r', expires_in: 28800 }, { state: 'done', tokens: { accessToken: 'a', refreshToken: 'r', expiresIn: 28800 } }],
  ];
  for (const [body, expected] of cases) {
    const { fetchImpl, calls } = fakeGithub({ [TOKEN]: reply(body) });
    assert.deepEqual(await pollDeviceFlow({ fetchImpl, clientId: 'cid', deviceCode: 'dev' }), expected);
    assert.deepEqual(calls[0].form, { client_id: 'cid', device_code: 'dev', grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
  }
  for (const [body, code] of [[{ error: 'device_flow_disabled' }, 'github-not-configured'], [{ error: 'surprise', error_description: 'dev' }, 'github-unavailable'], [{}, 'github-unavailable']]) {
    const { fetchImpl } = fakeGithub({ [TOKEN]: reply(body) });
    await assert.rejects(pollDeviceFlow({ fetchImpl, clientId: 'cid', deviceCode: 'dev' }), { code });
  }
});

test('refreshToken sends no secret, and a refusal is an auth error', async () => {
  const { fetchImpl, calls } = fakeGithub({
    [TOKEN]: [
      reply({ access_token: 'a2', refresh_token: 'r2', expires_in: 28800 }),
      reply({ error: 'bad_refresh_token', error_description: 'r1' }),
      reply({}, { status: 503 }),
    ],
  });
  const go = () => refreshToken({ fetchImpl, clientId: 'cid', refreshToken: 'r1' });
  assert.deepEqual(await go(), { accessToken: 'a2', refreshToken: 'r2', expiresIn: 28800 });
  assert.deepEqual(calls[0].form, { client_id: 'cid', grant_type: 'refresh_token', refresh_token: 'r1' });
  await assert.rejects(go(), { code: 'github-auth' });
  await assert.rejects(go(), { code: 'github-unavailable' });
});

test('an unavailable answer carries its HTTP status', async () => {
  for (const status of [451, 503]) {
    const { fetchImpl } = fakeGithub({ 'GET api.github.com/repos/octo/demo': () => reply({}, { status }) });
    await assert.rejects(createGithubClient({ fetchImpl }).getRepo('octo/demo'), { code: 'github-unavailable', status });
  }
});
