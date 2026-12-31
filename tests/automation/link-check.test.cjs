const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkLinks, linksOf } = require('../../functions/automation/link-check');
const { webAddress } = require('../../public/shared-schema.js');

const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
const content = {
  projects: [
    { title: 'One', links: [{ label: 'Live', href: 'https://good.test.com/' }, { label: 'GitHub', href: 'https://github.com/a/private' }, { label: 'Down', href: 'https://down.test.com/' }] },
    { title: 'Two', links: [{ label: 'Bare', href: 'two.test.com' }, { label: 'Again', href: 'https://good.test.com/' }] },
    { title: 'Hidden', hidden: true, links: [{ label: 'Gone', href: 'https://gone.test.com/' }] },
  ],
  cards: [{ title: 'Awards', items: ['plain text', { text: 'Prize', href: 'https://good.test.com/', links: ['https://gone.test.com/'] }] }],
  contact: { socials: [{ label: 'LinkedIn', href: 'https://social.test.com/' }] },
  hero: { ctas: [{ label: 'Projects', href: '#projects' }, { label: 'Mail', href: 'mailto:a@b.c' }] },
};

test('dead links are named with their place, and each address is opened once', async () => {
  const asked = [];
  const status = { 'good.test.com': 200, 'github.com': 404, 'down.test.com': 503, 'gone.test.com': 410, 'social.test.com': 999 };
  const fetchImpl = async (address) => {
    asked.push(address);
    const code = status[new URL(address).hostname];
    if (code === 999) return { status: 999, headers: new Headers(), body: null };
    return new Response('x', { status: code });
  };
  const { checked, broken } = await checkLinks({ content, fetchImpl, lookup });
  assert.equal(checked, 6);
  assert.equal(asked.length, 5); // the bare address needs no request
  assert.deepEqual(broken.map(({ where, label, route, problem }) => [where, label, route, problem]), [
    ['One', 'GitHub', 'projects', 'Not found. It may be a private repository'],
    ['One', 'Down', 'projects', 'The site is down (error 503)'],
    ['Two', 'Bare', 'projects', 'The address must start with https://'],
    ['Awards', 'Prize', 'cards', 'Page not found'],
  ]);
});

test('a site that cannot be reached is named, and an empty draft is fine', async () => {
  const fetchImpl = async () => { throw new TypeError('fetch failed'); };
  const { broken } = await checkLinks({ content: { projects: [{ title: 'One', links: [{ label: 'Live', href: 'https://off.test.com' }] }] }, fetchImpl, lookup });
  assert.equal(broken[0].problem, 'The site does not answer');
  assert.deepEqual(linksOf(undefined), []);
});

test('an address without https:// still opens the website', () => {
  assert.equal(webAddress('split-now.web.app'), 'https://split-now.web.app');
  assert.equal(webAddress(' example.com/a?b=1 '), 'https://example.com/a?b=1');
  for (const same of ['https://a.com', 'http://a.com', '#projects', '/cv.pdf', 'mailto:a@b.com', 'tel:+911234', '']) assert.equal(webAddress(same), same);
  assert.equal(webAddress(undefined), '');
});
