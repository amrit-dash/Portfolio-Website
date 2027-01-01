// What the site shows for a work history entry and an info card.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { aboutPhotos, aboutStats, ABOUT_STATS, experienceView, roleSteps, grainsInSecond, cardView, cardItem, isShortBoot, validateCosmeticsWrite } = require('../../public/shared-schema.js');

const ENTRY = {
  id: 'x', company: 'Acme Corporation', short: 'Acme', role: 'Lead', startedOn: 'Jan 2020', endedOn: 'Feb 2024', stack: ['Shared'], logo: 'https://x.test/acme.png',
  roles: [{ id: 'a', name: 'Lead dev', date: 'Jan 2022 – Feb 2024', bullets: ['one'], stack: ['Own'], logo: 'https://x.test/a.png' }, { id: 'b', name: 'Dev', date: '', bullets: [] }],
};

test('title, logo and stack follow the sub-role only when they are told to', () => {
  const plain = experienceView(ENTRY, 'a');
  assert.deepEqual([plain.title, plain.logo, plain.logoName, plain.stack], ['Lead', 'https://x.test/acme.png', 'Acme', ['Own']]);
  const follows = experienceView({ ...ENTRY, titleFromRole: true, logoPerRole: true }, 'a');
  assert.deepEqual([follows.title, follows.logo, follows.logoName], ['Lead dev', 'https://x.test/a.png', 'Lead dev']);
});

test('a sub-role without its own stack or date shows the ones of the company, but never its logo', () => {
  const view = experienceView({ ...ENTRY, logoPerRole: true }, 'b');
  assert.deepEqual([view.stack, view.logo], [['Shared'], '']);
  assert.match(view.date, /Jan 2020/);
});

test('an entry without sub-roles ignores both switches', () => {
  const view = experienceView({ ...ENTRY, roles: [], titleFromRole: true, logoPerRole: true });
  assert.deepEqual([view.title, view.logo, view.role], ['Lead', 'https://x.test/acme.png', null]);
});

test('the path names the company and the role: current, or its number in time', () => {
  const entry = { ...ENTRY, current: true, short: 'Acme Labs', roles: [
    { id: 'now', name: 'Lead', date: 'Mar 2024 – Present' }, { id: 'mid', name: 'Dev', date: 'Jan 2022 — Feb 2024' }, { id: 'first', name: 'Intern', date: 'Jun 2021 – Dec 2021' }] };
  const path = (id) => experienceView(entry, id).path;
  assert.deepEqual(['now', 'mid', 'first'].map(path), ['current', 2, 1].map((end) => `~/work/experience/acme labs/designation.${end}`));
  assert.equal(experienceView({ ...ENTRY, roles: [] }).path, '~/work/experience/acme/designation.1');
  assert.equal(experienceView({ ...ENTRY, roles: [], current: true }).path, '~/work/experience/acme/designation.current');
  assert.equal(experienceView(entry, 'mid').date, 'Jan 2022 - Feb 2024'); // one kind of dash everywhere
});

test('the path says client when each sub-role has its own logo, with the same numbers', () => {
  const roles = [{ id: 'now', name: 'Shop', date: 'Aug 2025 - Present' }, { id: 'first', name: 'Bakery', date: 'Jan 2024 - Mar 2024' }];
  const path = (entry, id) => experienceView({ short: 'Freelance', current: true, ...entry }, id).path;
  assert.equal(path({ roles, logoPerRole: true }, 'now'), '~/work/experience/freelance/client.current');
  assert.equal(path({ roles, logoPerRole: true }, 'first'), '~/work/experience/freelance/client.1');
  assert.equal(path({ roles }, 'first'), '~/work/experience/freelance/designation.1');
  assert.equal(path({ roles: [], logoPerRole: true, current: false }), '~/work/experience/freelance/designation.1');
});

test('a card line can be text or have a link and a photo; other addresses are dropped', () => {
  assert.deepEqual(cardItem('Won'), { text: 'Won', note: '', links: [], images: [], photoLinks: [], photoTitles: [], otherLinks: [] });
  assert.deepEqual(cardItem({ text: 'Won', href: ' https://a.test/x ', image: 'https://a.test/p.png' }), { text: 'Won', note: '', links: [{ href: 'https://a.test/x', label: 'a.test' }], images: ['https://a.test/p.png'], photoLinks: [{ href: 'https://a.test/x', label: 'a.test' }], photoTitles: [''], otherLinks: [] });
  assert.deepEqual(cardItem({ text: 'Won | by | me' }), { text: 'Won', note: 'by · me', links: [], images: [], photoLinks: [], photoTitles: [], otherLinks: [] });
  assert.deepEqual(cardItem({ text: 'Won', href: 'javascript:alert(1)', image: 'data:x' }), { text: 'Won', note: '', links: [], images: [], photoLinks: [], photoTitles: [], otherLinks: [] });
  assert.deepEqual(cardItem(null), { text: '', note: '', links: [], images: [], photoLinks: [], photoTitles: [], otherLinks: [] });
  // Further links and photos: empty, unsafe and repeated ones are left out.
  const many = cardItem({ text: 'Won', href: 'https://www.a.test/1', links: ['', 'https://a.test/2', 'javascript:x', 'https://b.test'], image: 'https://a.test/p.png', images: ['https://a.test/p.png', 'https://a.test/q.png', null] });
  assert.deepEqual(many.links.map((l) => l.label), ['a.test', 'a.test 2', 'b.test']);
  assert.deepEqual(many.images, ['https://a.test/p.png', 'https://a.test/q.png']);
  assert.deepEqual(cardItem({ text: 'Won', image: '', images: ['https://a.test/q.png'], links: 'x' }).images, ['https://a.test/q.png']);
});

test('each photo of a card line has its own link; a link without a photo stands alone', () => {
  const item = cardItem({ text: 'Won', href: 'https://a.test/1', image: 'https://p.test/1.png', links: ['', 'https://a.test/3', 'https://b.test/4'], images: ['https://p.test/2.png', 'https://p.test/3.png'] });
  assert.deepEqual(item.photoLinks.map((link) => link && link.href), ['https://a.test/1', null, 'https://a.test/3']);
  assert.deepEqual(item.otherLinks.map((link) => link.href), ['https://b.test/4']);
});

test('a company has a short and a full logo, and with a logo per sub-role each of those has its own', () => {
  const logos = { ...ENTRY, logo: 'short.png', logoFull: 'full.png' };
  assert.deepEqual([experienceView(logos).logo, experienceView(logos).logoFull], ['short.png', 'full.png']);
  assert.equal(experienceView({ ...logos, logoPerRole: true }).logoFull, '');
  const roles = [ENTRY.roles[0], { ...ENTRY.roles[1], logoFull: 'b-full.png' }];
  assert.equal(experienceView({ ...logos, logoPerRole: true, roles }, 'b').logoFull, 'b-full.png');
  assert.equal(experienceView({ ...logos, roles }, 'b').logoFull, 'full.png');
  assert.equal(experienceView({ ...logos, logoPerRole: true, roles: [] }).logoFull, 'full.png');
  assert.equal(experienceView(ENTRY).logoFull, '');
});

test('a title names a photo and its link; without one the link has the name of its site', () => {
  const item = cardItem({ text: 'Make', title: 'Level 1', href: 'https://a.test/1', image: 'https://p.test/1', titles: ['', ' Level 3 ', 'Only a link', 7], links: ['https://a.test/2', '', 'https://a.test/4'], images: ['https://p.test/2', 'https://p.test/3'] });
  assert.deepEqual(item.photoTitles, ['Level 1', '', 'Level 3']);
  assert.deepEqual(item.photoLinks.map((link) => link && link.label), ['Level 1', 'a.test 2', null]);
  assert.deepEqual(item.otherLinks, [{ href: 'https://a.test/4', label: 'Only a link' }]);
});

test('a list hides title and subtitle, a text keeps them and can have more points', () => {
  const list = cardView({ id: 'achievements', title: 'T', sub: 'S', body: '', items: ['One · N', '', 'Two'] });
  assert.deepEqual([list.points, list.lead.text, list.items.map((i) => i.text), list.sign], [[], 'One', ['Two'], 'trophy']);
  assert.equal(cardView({ id: 'certifications', items: ['One'], icon: 'none' }).sign, '');
  assert.equal(list.side, 'left');
  const text = cardView({ id: 'offduty', title: 'T', sub: 'S', body: 'B', items: [], more: [{ title: 'Second' }, { title: 'Third', icon: 'cap' }, { title: 'Fourth', icon: 'none' }, {}] });
  assert.deepEqual(text.points.map((p) => [p.title, p.sign]), [['T', 'mic'], ['Second', 'wand'], ['Third', 'cap'], ['Fourth', '']]);
  assert.deepEqual([text.sign, text.lead, text.side], ['', null, 'right']);
});

test('the splash takes the known animations and styles', () => {
  for (const anim of ['click', 'rows', 'drop', 'scan', 'type', 'flicker', 'still']) assert.ok(!(validateCosmeticsWrite('cosmetics.bootAnim', anim) || {}).error);
  assert.equal(validateCosmeticsWrite('cosmetics.bootAnim', 'spin').error, 'invalid-cosmetics');
  for (const style of ['terminal', 'clean', 'grid', 'accent']) assert.ok(!(validateCosmeticsWrite('cosmetics.bootStyle', style) || {}).error);
  assert.equal(validateCosmeticsWrite('cosmetics.bootStyle', 'video').error, 'invalid-cosmetics');
});

test('the menu bar has its own choices in light and dark mode', () => {
  for (const bar of ['accent', 'dark', 'cream']) assert.ok(!(validateCosmeticsWrite('cosmetics.menuBarLight', bar) || {}).error);
  for (const bar of ['accent', 'dark']) assert.ok(!(validateCosmeticsWrite('cosmetics.menuBarDark', bar) || {}).error);
  assert.equal(validateCosmeticsWrite('cosmetics.menuBarDark', 'cream').error, 'invalid-cosmetics');
  assert.equal(validateCosmeticsWrite('cosmetics.menuBarLight', '#ff0000').error, 'invalid-cosmetics');
});

test('the steps inside a company go from the latest role to the first; clients are no steps', () => {
  const roles = [{ id: 'now', date: 'Aug 2026 - Present' }, { id: 'first', date: 'Apr 2020 - Jun 2021' }, { id: 'then', date: 'Jul 2021 - Dec 2022' }];
  assert.deepEqual(roleSteps({ roles }).map((r) => r.id), ['now', 'then', 'first']);
  assert.deepEqual(roleSteps({ roles, logoPerRole: true }), []);
  assert.deepEqual(roleSteps({ roles: [roles[0]] }), []);
  assert.deepEqual(roleSteps({}), []);
});

test('every grain of the hour falls, in whole numbers that differ by one at most', () => {
  for (const total of [30000, 36720, 41999]) {
    const seconds = Array.from({ length: 3600 }, (_, second) => grainsInSecond(total, second));
    assert.equal(seconds.reduce((sum, n) => sum + n, 0), total);
    assert.ok(Math.max(...seconds) - Math.min(...seconds) <= 1);
  }
});

test('the chat look takes two values', () => {
  assert.ok(!(validateCosmeticsWrite('cosmetics.botLook', 'modern') || {}).error);
  assert.equal(validateCosmeticsWrite('cosmetics.botLook', 'neon').error, 'invalid-cosmetics');
  for (const layout of ['timeline', 'folders']) assert.ok(!(validateCosmeticsWrite('cosmetics.workLayout', layout) || {}).error);
  assert.equal(validateCosmeticsWrite('cosmetics.workLayout', 'grid').error, 'invalid-cosmetics');
  assert.ok(!(validateCosmeticsWrite('cosmetics.workFullLogo', true) || {}).error);
  assert.equal(validateCosmeticsWrite('cosmetics.workFullLogo', 'yes').error, 'invalid-cosmetics');
});

test('the About photos: the first one, then the others, with a caption that counts up', () => {
  const about = { photo: 'https://a.test/1.jpg', photos: ['https://a.test/2.jpg', '', 'https://a.test/1.jpg', null], photoStamp: 'PHOTO_009.JPG' };
  assert.deepEqual(aboutPhotos(about), [
    { src: 'https://a.test/1.jpg', stamp: 'PHOTO_009.JPG' },
    { src: 'https://a.test/2.jpg', stamp: 'PHOTO_010.JPG' },
  ]);
  assert.deepEqual(aboutPhotos({ photo: 'x.jpg' }), [{ src: 'x.jpg', stamp: '' }]);
  assert.deepEqual(aboutPhotos(undefined), []);
});

test('the whole boot plays on the first visit and again after three days away', () => {
  const now = Date.UTC(2026, 11, 30);
  const days = (n) => String(now - n * 24 * 60 * 60 * 1000);
  assert.deepEqual([null, '', 'junk', days(3), days(7)].map((last) => isShortBoot(last, now)), [false, false, false, false, false]);
  assert.deepEqual([days(0), days(1), days(2.9), 'seen'].map((last) => isShortBoot(last, now)), [true, true, true, true]);
});

test('key facts: the defaults until a list is saved, an empty list hides them, a row without a number is left out', () => {
  assert.deepEqual(aboutStats({}), ABOUT_STATS);
  assert.deepEqual(aboutStats({ stats: [] }), []);
  assert.deepEqual(aboutStats({ stats: [{ value: ' 7 ', label: 'x' }, { label: 'y' }, null] }), [{ value: '7', label: 'x' }]);
});
