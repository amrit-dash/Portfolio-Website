const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseRepoUrl, githubNamesIn, normaliseName, matchRepo } = require('../../functions/automation/repo-identity');

const project = (id, title, ...hrefs) => ({ id, title, links: hrefs.map((href) => ({ label: 'Link', href })) });
const repo = (name, over = {}) => ({ repoId: 42, name, fullName: `amrit-dash/${name}`, homepage: '', ...over });

const TEST_MADE_EASY = project('test-made-easy', 'Test Made Easy', 'https://github.com/amrit-dash/dtp-ai', 'https://testmadeeasy.web.app');
const AMRIT_OS = project('amrit-os-portfolio', 'Amrit OS', 'https://amritdash.web.app', 'https://amritos-admin.web.app');
const COFFEE = project('coffee-mapper', 'Coffee Mapper', 'https://play.google.com/store/apps/details?id=com.coffee.mapper', 'https://github.com/amrit-dash/coffee-mapper-android');
const COFFEE_DASHBOARD = project('coffee-mapper-dashboard', 'Coffee Mapper Dashboard', 'https://github.com/amrit-dash/coffee-mapper-web');
const LIVE = [TEST_MADE_EASY, AMRIT_OS, COFFEE, COFFEE_DASHBOARD];

// [match, projectId], after checking that a reason comes with every match.
function match(r, projects = LIVE, names = [r.fullName]) {
  const res = matchRepo({ repo: r, projects, names });
  assert.deepEqual(Object.keys(res).sort(), ['match', 'projectId', 'reason']);
  assert.equal(typeof res.reason, res.match === 'none' ? 'object' : 'string');
  return [res.match, res.projectId];
}

test('parseRepoUrl reads repository links and nothing else', () => {
  assert.equal(parseRepoUrl('https://github.com/amrit-dash/live-house/tree/main/src'), 'amrit-dash/live-house');
  assert.equal(parseRepoUrl('github.com/amrit-dash/live-house.git'), 'amrit-dash/live-house');
  assert.equal(parseRepoUrl('https://github.com/amrit-dash'), null);
  assert.equal(parseRepoUrl('https://github.com.evil.test/a/b'), null);
  for (const text of [
    ' http://WWW.GitHub.com/amrit-dash/live-house/ ', '//github.com/amrit-dash/live-house?tab=readme#top',
  ]) assert.equal(parseRepoUrl(text), 'amrit-dash/live-house', text);
  for (const text of [
    'https://github.com@evil.test/a/b', 'https://evil.test/github.com/a/b', 'https://gist.github.com/a/b',
    'https://github.com/a/.git', 'https://github.com/a/%2e%2e%2fb', 'ftp://github.com/a/b',
    'a/b', '#', '', '   ', null, undefined, 7, {},
  ]) assert.equal(parseRepoUrl(text), null, String(text));
});

test('normaliseName keeps lowercase letters and digits', () => {
  assert.equal(normaliseName('Test Made Easy'), normaliseName('testmadeeasy'));
  assert.equal(normaliseName('Café_Mapper-2.0'), 'cafemapper20');
  for (const text of ['--', '', null, undefined, 7]) assert.equal(normaliseName(text), '');
});

test('githubNamesIn reads href and url', () => {
  const links = [
    { href: 'https://github.com/Amrit-Dash/One' }, { url: 'github.com/amrit-dash/Two' },
    { href: 'https://one.test', url: 'https://github.com/amrit-dash/three' },
    { href: 'https://github.com/amrit-dash/one', url: 'https://github.com/amrit-dash/one' }, null, 'text', {},
  ];
  assert.deepEqual(githubNamesIn({ links }), ['amrit-dash/one', 'amrit-dash/two', 'amrit-dash/three']);
  for (const p of [null, undefined, {}, { links: null }, { links: 'x' }, { links: {} }]) assert.deepEqual(githubNamesIn(p), []);
});

test('a stored repository ID is an exact match', () => {
  assert.deepEqual(match(repo('renamed'), [AMRIT_OS, { ...project('p', 'Other'), repoId: 42 }]), ['exact', 'p']);
  assert.deepEqual(match(repo('renamed', { repoId: undefined }), [project('p', 'Other')]), ['none', null]);
});

test('a link from a project with another repository ID is only probable', () => {
  const link = 'https://github.com/amrit-dash/reused';
  const other = { ...project('other', 'Other', link), repoId: 7 };
  const unknown = project('unknown', 'Unknown', link);
  assert.deepEqual(match(repo('reused'), [other]), ['probable', 'other']);
  assert.deepEqual(match(repo('reused'), [{ ...other, repoId: 42 }]), ['exact', 'other']);
  assert.deepEqual(match(repo('reused'), [{ ...unknown, repoId: null }]), ['exact', 'unknown']);
  for (const projects of [[other, unknown], [unknown, other]]) {
    assert.deepEqual(match(repo('reused'), projects), ['exact', 'unknown']);
  }
});

test('a link to any name the repository has had is an exact match', () => {
  const p = project('p', 'Other', 'https://github.com/Amrit-Dash/Old-Name');
  assert.deepEqual(match(repo('new-name'), [p], ['amrit-dash/new-name', 'AMRIT-dash/old-name']), ['exact', 'p']);
  assert.deepEqual(match(repo('Old-Name'), [p], undefined), ['exact', 'p']);
  assert.deepEqual(match(repo('new-name'), [p]), ['none', null]);
});

test('the live projects match their repositories', () => {
  assert.deepEqual(match(repo('testmadeeasy', { homepage: 'https://testmadeeasy.tech' })), ['probable', 'test-made-easy']);
  assert.deepEqual(match(repo('dtp-ai')), ['exact', 'test-made-easy']);
  assert.deepEqual(match(repo('Portfolio-Website', { homepage: 'https://amritdash.web.app' })), ['probable', 'amrit-os-portfolio']);
  assert.deepEqual(match(repo('coffee-mapper-web')), ['exact', 'coffee-mapper-dashboard']);
  assert.deepEqual(match(repo('coffee-mapper-ios')), ['none', null]);
});

test('an exact match wins over a probable one in any order', () => {
  const sameName = project('coffee-mapper-web', 'Coffee Mapper Web');
  for (const projects of [[sameName, COFFEE_DASHBOARD], [COFFEE_DASHBOARD, sameName]]) {
    assert.deepEqual(match(repo('coffee-mapper-web'), projects), ['exact', 'coffee-mapper-dashboard']);
  }
});

test('names match on the title or the ID, only when equal and not empty', () => {
  assert.deepEqual(match(repo('Amrit_OS')), ['probable', 'amrit-os-portfolio']);
  assert.deepEqual(match(repo('amrit-os-portfolio')), ['probable', 'amrit-os-portfolio']);
  assert.deepEqual(match(repo('coffee')), ['none', null]);
  assert.deepEqual(match(repo('app'), [project('app', 'App')]), ['probable', 'app']);
  assert.deepEqual(match(repo('gcw'), [...LIVE, project('gcw', 'Some Client Site')]), ['probable', 'gcw']);
  assert.deepEqual(match(repo('--'), [project('', '!!'), {}]), ['none', null]);
});

test('homepages match on host and path', () => {
  const at = (homepage, href) => match(repo('some-repo', { homepage }), [project('p', 'Other', href)])[0];
  assert.equal(at('http://www.Site.test/app/', 'site.test/app'), 'probable');
  assert.equal(at('site.test', 'https://site.test/?utm_source=x#top'), 'probable');
  assert.equal(match(repo('some-repo', { homepage: 'site.test' }), [{ id: 'p', links: [{ url: 'https://site.test' }] }])[0], 'probable');
  assert.equal(at('https://site.test/a', 'https://site.test/b'), 'none');
  assert.equal(at('https://site.test', 'https://site.test.evil.test'), 'none');
  assert.equal(at('https://github.com/a/b', 'https://github.com/a/b'), 'none');
  assert.equal(at('https://www.github.com', 'https://github.com/'), 'none');
  for (const empty of ['', null, undefined, '#', 'n/a', '/cv']) assert.equal(at(empty, empty), 'none', String(empty));
});

test('two Play Store apps are told apart by their app ID', () => {
  const play = 'https://play.google.com/store/apps/details';
  assert.deepEqual(match(repo('android', { homepage: `${play}?id=com.other.app` })), ['none', null]);
  assert.deepEqual(match(repo('android', { homepage: `${play}?hl=en&id=com.coffee.mapper` })), ['probable', 'coffee-mapper']);
});

test('two YouTube videos are told apart by their ID', () => {
  const at = (homepage) => match(repo('some-repo', { homepage }), [project('p', 'Other', 'https://www.youtube.com/watch?v=one&t=5')])[0];
  assert.equal(at('https://youtube.com/watch?v=two'), 'none');
  assert.equal(at('https://youtube.com/watch?v=one'), 'probable');
});

test('mail, phone and signed-in addresses are not web pages', () => {
  const at = (homepage, href) => match(repo('some-repo', { homepage }), [project('p', 'Other', href)])[0];
  assert.equal(at('https://amritdash.com', 'mailto:me@amritdash.com'), 'none');
  assert.equal(at('https://amritdash.com', 'https://me@amritdash.com'), 'none');
  for (const same of ['mailto:me@amritdash.com', 'MAILTO:me@amritdash.com', 'tel:+15551234', 'tel:555.1234']) {
    assert.equal(at(same, same), 'none', same);
  }
  assert.equal(parseRepoUrl('https://me@github.com/a/b'), null);
});

test('unrelated repositories and malformed projects do not match or throw', () => {
  const blank = { ...project('p', 'Other', ''), homepage: '' };
  for (const name of ['first-repo', 'second-repo']) assert.deepEqual(match(repo(name), [blank]), ['none', null]);
  const malformed = [null, undefined, 'text', 7, {}, { id: 7, title: null, links: null }, { links: [null, 'x', { href: 7 }] }];
  assert.deepEqual(match(repo('some-repo', { homepage: 'https://site.test' }), malformed), ['none', null]);
  assert.deepEqual(match(repo('coffee-mapper-web'), [...malformed, ...LIVE]), ['exact', 'coffee-mapper-dashboard']);
  for (const projects of [null, undefined, {}]) assert.deepEqual(match(repo('some-repo'), projects), ['none', null]);
});
