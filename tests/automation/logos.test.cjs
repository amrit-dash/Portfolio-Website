const { test } = require('node:test');
const assert = require('node:assert/strict');
const { findLogos, saveLogo, logoAddresses, isPlainSvg } = require('../../functions/automation/logos');
const { createAutomationHandler } = require('../../functions/automation/endpoint');
const { ALL_TOOLS, executeTool } = require('../../functions/agent/tools');
const { filterToolsForMode } = require('../../functions/agent/guards');
const { DraftSession } = require('../../functions/agent/content-ops');

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 60" width="200" height="60"><path d="M0 0h200v60H0z"/></svg>';
const PAGE = '<html><head><link rel="icon" href="/icon.svg"></head><body><header><img src="/img/acme-logo.svg" alt="Acme logo"></header></body></html>';

function world(over = {}) {
  const asked = [];
  const saved = [];
  const pages = {
    'https://acme.test.com/': () => new Response(PAGE, { headers: { 'content-type': 'text/html' } }),
    'https://acme.test.com/img/acme-logo.svg': () => new Response(SVG),
    ...over,
  };
  const fetchImpl = async (address) => {
    asked.push(String(address));
    const { hostname } = new URL(address);
    if (hostname === 'autocomplete.clearbit.com') return Response.json([{ name: 'Acme', domain: 'acme.test.com' }]);
    const page = pages[String(address)];
    return page ? page() : new Response('', { status: 404 });
  };
  const lookup = async (host) => [{ address: host.startsWith('inside') ? '10.0.0.5' : '93.184.216.34', family: 4 }];
  const bucket = { name: 'demo.test', file: (path) => ({ save: async (data, options) => { saved.push({ path, data, options }); } }) };
  return { asked, saved, fetchImpl, lookup, bucket };
}

test('a company name leads to the logo on its website', async () => {
  const w = world();
  const { sites, logos } = await findLogos({ query: 'Acme', ...w });
  assert.deepEqual(sites, ['acme.test.com']);
  assert.equal(logos[0].url, 'https://acme.test.com/img/acme-logo.svg');
  assert.deepEqual([logos[0].width, logos[0].height], [200, 60]);
  assert.match(logos[0].preview, /^data:image\/svg\+xml;base64,/);
});

test('the symbol comes before the logo with the company name', async () => {
  const symbol = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><path d="M0 0h64v64H0z"/></svg>';
  const { logos } = await findLogos({ query: 'Acme', ...world({ 'https://acme.test.com/icon.svg': () => new Response(symbol) }) });
  assert.deepEqual(logos.map(({ url }) => url), ['https://acme.test.com/icon.svg', 'https://acme.test.com/img/acme-logo.svg']);
});

test('a shop icon is asked for in its original size', () => {
  const html = '<link rel="icon" href="//acme.test.com/cdn/shop/files/icon.png?crop=center&height=32&v=17&width=32">';
  assert.deepEqual(logoAddresses(html, 'https://acme.test.com/', 'Acme').map(({ address }) => address), ['https://acme.test.com/cdn/shop/files/icon.png?v=17']);
});

test('an empty name is refused before any request', async () => {
  const w = world();
  await assert.rejects(findLogos({ query: '  ', ...w }), { code: 'invalid-request' });
  assert.equal(w.asked.length, 0);
});

test('saving copies the image and answers with the address of the copy', async () => {
  const w = world();
  const { url, width } = await saveLogo({ url: 'https://acme.test.com/img/acme-logo.svg', ...w });
  assert.equal(w.saved.length, 1);
  assert.match(w.saved[0].path, /^public\/logos\/[0-9a-f]{24}\.svg$/);
  assert.equal(url, `https://firebasestorage.googleapis.com/v0/b/demo.test/o/${encodeURIComponent(w.saved[0].path)}?alt=media`);
  assert.equal(width, 200);
});

test('addresses inside a private network are never asked, not even after a redirect', async () => {
  const w = world({ 'https://acme.test.com/go.png': () => new Response(null, { status: 302, headers: { location: 'https://inside.test.com/x.png' } }) });
  for (const url of ['https://inside.test.com/a.png', 'https://127.0.0.1/a.png', 'https://localhost/a.png', 'http://[::1]/a.png', 'https://acme.test.com:8080/a.png', 'file:///etc/passwd', '', undefined, 'https://acme.test.com/go.png']) {
    await assert.rejects(saveLogo({ url, ...w }), { code: 'logo-unusable' }, String(url));
  }
  assert.deepEqual(w.asked, ['https://acme.test.com/go.png']);
  assert.equal(w.saved.length, 0);
});

test('an SVG that can run or load something is refused', () => {
  assert.equal(isPlainSvg(SVG), true);
  for (const inside of ['<script>alert(1)</script>', '<path onload="x()"/>', '<image href="https://evil.test/a.png"/>', '<foreignObject/>', '<a href="javascript:x()"/>']) {
    assert.equal(isPlainSvg(SVG.replace('</svg>', `${inside}</svg>`)), false, inside);
  }
});

test('only logos that name the company are taken from a page', () => {
  const found = logoAddresses(`${PAGE}<img src="/clients/other-logo.png" alt="Other Corp">`, 'https://acme.test.com/', 'Acme').map(({ address }) => address);
  assert.ok(found.includes('https://acme.test.com/img/acme-logo.svg'));
  assert.ok(!found.some((address) => address.includes('other-logo')));
});

test('the endpoint knows both actions and explains a bad image', async () => {
  const w = world();
  const handle = createAutomationHandler({ ...w, alog: () => {} });
  const found = await handle({ action: 'findLogos', query: 'Acme' });
  assert.equal(found.status, 200);
  assert.equal(found.body.logos.length > 0, true);
  const bad = await handle({ action: 'saveLogo', url: 'https://acme.test.com/none.png' });
  assert.deepEqual([bad.status, bad.body.error], [422, 'logo-unusable']);
});

/* ---------- agent tools ---------- */

async function turn(w) {
  const content = { experience: [
    { id: 'acme', company: 'Acme', short: 'Acme', roles: [] },
    { id: 'free', company: 'Freelance', roles: [{ id: 'r1', name: 'Acme', bullets: ['a'] }, { id: 'r2', name: 'Other', logo: 'https://x.test/o.png' }] },
  ] };
  const db = { doc: () => ({ get: async () => ({ exists: true, data: () => ({ content }), updateTime: null }) }) };
  const session = new DraftSession({ db, FieldValue: null, chatId: 't' });
  await session.load();
  const ctx = { session, chatId: 't', automation: { ...w, alog: () => {}, now: () => new Date() }, inboxMode: false };
  return { session, use: (name, args) => executeTool(name, args, ctx) };
}

test('the agent finds a logo and puts it on a company', async () => {
  const w = world();
  const { session, use } = await turn(w);
  const found = await use('findCompanyLogo', { query: 'Acme' });
  assert.equal(found.ok, true);
  assert.equal('preview' in found.logos[0], false);
  assert.equal(session.content.experience[0].logo, undefined);
  const set = await use('setCompanyLogo', { company: 'acme' });
  assert.equal(set.ok, true, JSON.stringify(set));
  assert.equal(session.content.experience[0].logo, set.logo);
  assert.equal(session.content.experience[0].logoPerRole, undefined);
});

test('a logo for a sub-role switches on a logo per sub-role and keeps the rest', async () => {
  const { session, use } = await turn(world());
  const set = await use('setCompanyLogo', { company: 'Freelance', subRole: 'acme' });
  assert.equal(set.ok, true, JSON.stringify(set));
  const [, entry] = session.content.experience;
  assert.equal(entry.logoPerRole, true);
  assert.deepEqual(entry.roles, [{ id: 'r1', name: 'Acme', bullets: ['a'], logo: set.logo }, { id: 'r2', name: 'Other', logo: 'https://x.test/o.png' }]);
});

test('a full logo goes beside the short one, on a company or on a sub-role', async () => {
  const { session, use } = await turn(world());
  const set = await use('setCompanyLogo', { company: 'acme', kind: 'full', url: 'https://acme.test.com/img/acme-logo.svg' });
  assert.equal(set.ok, true, JSON.stringify(set));
  assert.equal(session.content.experience[0].logoFull, set.logo);
  assert.equal(session.content.experience[0].logo, undefined);
  const sub = await use('setCompanyLogo', { company: 'Freelance', subRole: 'acme', kind: 'full', url: 'https://acme.test.com/img/acme-logo.svg' });
  assert.equal(sub.ok, true, JSON.stringify(sub));
  assert.deepEqual([session.content.experience[1].roles[0].logoFull, session.content.experience[1].roles[0].logo], [sub.logo, undefined]);
});

test('unknown names and bad images change nothing', async () => {
  const w = world();
  const { session, use } = await turn(w);
  const before = JSON.stringify(session.content);
  assert.equal((await use('setCompanyLogo', { company: 'Nobody' })).error, 'company-not-found');
  assert.equal((await use('setCompanyLogo', { company: 'Freelance', subRole: 'Nobody' })).error, 'sub-role-not-found');
  assert.equal((await use('setCompanyLogo', { company: 'Acme', url: 'https://inside.test.com/a.png' })).error, 'logo-unusable');
  assert.equal(JSON.stringify(session.content), before);
  assert.equal(w.saved.length, 0);
});

test('visitor questions never reach the logo tools', () => {
  const names = filterToolsForMode(ALL_TOOLS, { inboxMode: true }).map(({ name }) => name);
  assert.ok(ALL_TOOLS.some(({ name }) => name === 'setCompanyLogo'));
  assert.ok(!names.includes('findCompanyLogo') && !names.includes('setCompanyLogo'));
});
