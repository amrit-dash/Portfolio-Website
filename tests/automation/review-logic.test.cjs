const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createItemForm, updateRows, approveBlocker, countOtherChanges, explain, describeUndo, isHttpLink } = require('../../public/admin/review-logic');

const LINK = { label: 'GitHub', href: 'https://github.com/octo/demo' };
const PROPOSAL = { id: 'demo', title: 'Demo', cat: 'Web', type: '.app', image: 'i', gallery: '', desc: 'Text', tags: ['JS'], skills: [], links: [LINK] };
const item = (over = {}) => ({ kind: 'new', proposal: PROPOSAL, roleLine: '', acceptFields: [], ...over });

// A form whose server stores what it gets. `answers` holds results to give instead, in order.
function open({ answers = [], ...over } = {}) {
  const sent = [];
  const timers = [];
  let stored = item(over).proposal;
  let gate = null;
  const form = createItemForm({
    item: item(over),
    send: async (payload) => {
      sent.push(payload);
      if (gate) await gate;
      const answer = answers.shift();
      if (answer) return answer;
      stored = { ...stored, ...payload.proposal };
      return { outcome: 'saved', proposal: stored };
    },
    later: (run) => { timers.push(run); return timers.length; },
    cancel: (id) => { timers[id - 1] = null; },
  });
  const hold = () => { let release; gate = new Promise((resolve) => { release = resolve; }); return () => { gate = null; release(); }; };
  return { form, sent, timers, hold };
}

test('only what changed is sent, once the owner stops typing', async () => {
  const { form, sent, timers } = open();
  form.edit({ title: 'A' });
  form.edit({ title: 'AB', roleLine: 'Lead' });
  assert.deepEqual([sent.length, timers.filter(Boolean).length, form.status], [0, 1, 'waiting']);
  await form.flush();
  assert.deepEqual(sent, [{ proposal: { title: 'AB' }, roleLine: 'Lead' }]);
  assert.equal(form.status, 'saved');
  await form.flush();
  assert.equal(sent.length, 1);
});

test('an answer does not replace what was typed meanwhile, and that is saved next', async () => {
  const { form, sent, hold } = open();
  const release = hold();
  form.edit({ title: 'First' });
  const saving = form.flush();
  form.edit({ title: 'Second', desc: 'More' });
  release();
  assert.deepEqual(await saving, { ok: true });
  assert.deepEqual([form.values.title, form.values.desc], ['Second', 'More']);
  assert.deepEqual(sent[1], { proposal: { title: 'Second', desc: 'More' } });
});

test('a half-filled link stays on screen and does not hold up the other edits', async () => {
  const { form, sent } = open();
  form.edit({ title: 'New', links: [LINK, { label: 'Demo', href: '' }] });
  const result = await form.flush();
  assert.equal(result.ok, false);
  assert.match(result.message, /links/);
  assert.deepEqual(sent, [{ proposal: { title: 'New' } }]);
  assert.deepEqual([form.values.links.length, form.badFields], [2, ['links']]);
  form.edit({ links: [LINK, { label: 'Demo', href: 'https://demo.example.com' }] });
  assert.deepEqual(await form.flush(), { ok: true });
  assert.equal(sent[1].proposal.links.length, 2);
});

test('an empty link row is kept on screen and is not an edit', async () => {
  const { form, sent } = open();
  form.edit({ links: [LINK, { label: '', href: '' }] });
  assert.deepEqual(await form.flush(), { ok: true });
  form.receive(item());
  assert.deepEqual([sent.length, form.values.links.length], [0, 2]);
});

test('a value the server refuses is marked, and the others are saved without it', async () => {
  const { form, sent } = open({ answers: [{ error: 'invalid-fields', fields: ['title'] }] });
  form.edit({ title: 'x'.repeat(200), cat: 'AI' });
  assert.equal((await form.flush()).ok, false);
  assert.deepEqual(sent.map(({ proposal }) => Object.keys(proposal)), [['title', 'cat'], ['cat']]);
  assert.deepEqual(form.badFields, ['title']);
  form.edit({ title: 'Short' });
  assert.deepEqual(await form.flush(), { ok: true });
});

test('a failed save keeps the edit and is repeated', async () => {
  const { form } = open({ answers: [{ error: 'unreachable' }] });
  form.edit({ title: 'A' });
  const result = await form.flush();
  assert.equal(result.ok, false);
  assert.match(result.message, /did not answer/);
  assert.deepEqual([form.status, form.values.title], ['failed', 'A']);
  assert.deepEqual(await form.flush(), { ok: true });
});

test('the listener brings changes from the server, but not over an edit', () => {
  const { form } = open();
  form.edit({ title: 'Typed' });
  form.receive(item({ proposal: { ...PROPOSAL, title: 'Server', cat: 'Server' } }));
  assert.deepEqual([form.values.title, form.values.cat], ['Typed', 'Server']);
});

test('a late report of an earlier save does not turn the form back', async () => {
  const { form } = open();
  form.edit({ title: 'One' });
  await form.flush();
  form.edit({ title: 'Two' });
  await form.flush();
  form.receive(item({ proposal: { ...PROPOSAL, title: 'One' } }));
  assert.equal(form.values.title, 'Two');
});

test('replace takes the links of the server, so none of them reads as removed', async () => {
  const { form, sent } = open({ kind: 'update' });
  form.replace(item({ proposal: { ...PROPOSAL, links: [LINK, { label: 'New', href: 'https://new.example.com' }] } }));
  form.edit({ title: 'T' });
  assert.equal(form.values.links.length, 2);
  await form.flush();
  assert.deepEqual(sent, [{ proposal: { title: 'T' } }]);
});

test('a decided item is not saved any more', async () => {
  const { form, sent } = open();
  form.edit({ title: 'T' });
  form.stop();
  await form.flush();
  assert.equal(sent.length, 0);
});

test('an update shows only the fields that differ, against the live project', () => {
  const values = { ...PROPOSAL, title: 'New title', acceptFields: ['title'] };
  const live = { ...PROPOSAL, gallery: undefined, cat: 'Edited', links: [LINK] };
  const rows = updateRows({ values, live, current: { ...live, cat: 'Web' } });
  assert.deepEqual(rows.map(({ field, hasMoved }) => [field, hasMoved]), [['title', false], ['cat', true]]);
});

test('what keeps an item from being approved', () => {
  const values = (over) => ({ ...PROPOSAL, acceptFields: [], ...over });
  assert.equal(approveBlocker({ item: item(), values: values() }), '');
  assert.equal(approveBlocker({ item: item(), values: values({ image: '', desc: '  ' }) }), 'Add this first: description, thumbnail.');
  const update = item({ kind: 'update' });
  const live = { ...PROPOSAL, title: 'Old' };
  assert.match(approveBlocker({ item: update, values: values() }), /not in your draft/);
  assert.match(approveBlocker({ item: update, values: values({ acceptFields: ['links'] }), live }), /Tick/);
  assert.equal(approveBlocker({ item: update, values: values({ acceptFields: ['title'], image: '' }), live }), '');
});

test('other changes are counted by section and by project', () => {
  const published = { hero: { name: 'A' }, about: { x: 1 }, projects: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] };
  const draft = { hero: { name: 'B' }, about: { x: 1 }, projects: [{ id: 'mine' }, { id: 'a', t: 1 }, { id: 'b' }, { id: 'd' }] };
  assert.equal(countOtherChanges({ draft, published, projectId: 'mine' }), 4); // hero, a, c, d
  assert.equal(countOtherChanges({ draft: { ...published, projects: [{ id: 'mine' }, ...published.projects] }, published, projectId: 'mine' }), 0);
  assert.equal(countOtherChanges({ draft: { ...published, projects: [...published.projects].reverse() }, published, projectId: 'mine' }), 1);
});

test('messages are plain, and an unknown answer is never shown raw', () => {
  assert.match(explain({ error: 'changed-since', fields: ['desc', 'image'] }), /description, thumbnail/);
  assert.match(explain({ error: 'github-rate-limit', resetAt: '2026-12-26T10:00:00Z' }), /after \d/);
  assert.match(explain({ outcome: 'cap' }), /limit/);
  assert.match(explain({ error: 'review-busy', message: 'Being drafted.' }), /Wait a minute/);
  assert.match(explain({ error: 'github-auth', message: 'x' }), /Connect your GitHub account/);
  assert.match(explain({ error: 'not-signed-in' }), /Sign in again/);
  assert.equal(explain({ message: 'Written for this page.' }), 'Written for this page.');
  for (const error of ['http-500', 'http-404', 'bad-response', 'internal', 'constructor', 'unknown']) {
    assert.equal(explain({ error, message: 'HTTP 500 from /automation — <html>raw body' }), 'The server did not finish. Check this list in a minute, then try again.');
  }
  assert.match(describeUndo({ removed: true, restored: [], kept: [], published: true }, 'T'), /cannot approve it again/);
  assert.match(describeUndo({ removed: false, restored: ['desc'], kept: ['title'], published: false }, 'T'), /edited it after approving: title/);
});

test('only http and https links are clickable', () => {
  // eslint-disable-next-line no-script-url
  assert.deepEqual(['https://a.b', ' HTTP://a.b', 'javascript:alert(1)', 'data:x', '//a.b', '', null].map(isHttpLink), [true, true, false, false, false, false, false]);
});

test('closing twice at once gives both the same warning', async () => {
  const { form } = open({ answers: [{ error: 'unreachable' }] });
  form.edit({ title: 'Lost' });
  const [first, second] = await Promise.all([form.leave(), form.leave()]);
  assert.match(first, /not saved.*Close this item again/);
  assert.equal(second, first);
  assert.equal(await form.leave(), '');
  form.edit({ links: [{ label: 'Half', href: '' }] });
  const both = await Promise.all([form.leave(), form.leave()]);
  assert.match(both[0], /links/);
  assert.equal(both[1], both[0]);
});

test('closing an item with something unsaved is held up once', async () => {
  const { form } = open({ answers: [undefined, { error: 'unreachable' }, { error: 'unreachable' }] });
  form.edit({ title: 'Fine' });
  assert.equal(await form.leave(), '');
  form.edit({ title: 'Lost' });
  assert.match(await form.leave(), /not saved.*did not answer.*Close this item again/);
  assert.equal(await form.leave(), '');
  form.edit({ links: [{ label: 'Half', href: '' }] });
  assert.match(await form.leave(), /links/);
  assert.equal(await form.leave(), '');
});
