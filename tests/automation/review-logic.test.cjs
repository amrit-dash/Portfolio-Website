const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createItemForm, badgeOf, changeLines, releaseAddress, draftFailedText, unsureText, draftAgainText, draftedText, updateRows, withTicks, approveBlocker, blockerOf, approveEach, countOtherChanges, explain, describeUndo, isHttpLink,
} = require('../../public/admin/review-logic');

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

// A title that is typed, and put back while its save is running. `during` comes before the answer.
async function putBack({ answers, during = () => {} } = {}) {
  const all = open({ acceptFields: ['desc'], kind: 'update', answers });
  const { form, hold } = all;
  form.edit({ title: 'Typo', acceptFields: ['desc', 'title'] });
  const release = hold();
  const saving = form.flush();
  form.edit({ title: PROPOSAL.title, acceptFields: ['desc'] });
  const approving = form.flush(); // what Approve waits for
  during(form);
  release();
  const [, answer] = await Promise.all([saving, approving]);
  return { ...all, answer };
}
const stored = (over, acceptFields) => item({ kind: 'update', proposal: { ...PROPOSAL, ...over }, acceptFields });
const LAST = { proposal: { title: PROPOSAL.title }, acceptFields: ['desc'] };
const isLast = ({ form, sent, answer }) => {
  assert.deepEqual([form.values.title, form.values.acceptFields], [PROPOSAL.title, ['desc']]);
  assert.deepEqual([sent.length, sent.at(-1), answer, form.status], [2, LAST, { ok: true }, 'saved']);
};

test('a value put back during its save stays, and Approve waits until it is stored: the answer first', async () => {
  const done = await putBack();
  isLast(done);
  done.form.receive(stored({ title: 'Typo' }, ['desc', 'title'])); // the listener, late
  isLast(done);
});

test('a value put back during its save stays, and Approve waits until it is stored: the listener first', async () => {
  isLast(await putBack({ during: (form) => form.receive(stored({ title: 'Typo' }, ['desc', 'title'])) }));
});

test('a change made elsewhere during the save does not replace a value put back', async () => {
  // Both saves come after that change, so the server answers with its category.
  const answers = ['Typo', PROPOSAL.title].map((title) => ({ outcome: 'saved', proposal: { ...PROPOSAL, title, cat: 'Theirs' } }));
  const done = await putBack({ answers, during: (form) => form.receive(stored({ title: 'Elsewhere', cat: 'Theirs' }, ['desc'])) });
  isLast(done);
  assert.equal(done.form.values.cat, 'Theirs', 'other fields come in');
});

test('a value put back during a save whose answer was lost is sent again', async () => {
  isLast(await putBack({ answers: [{ error: 'unreachable' }] })); // Approve sends it at once
  // Without Approve: the server had stored the other value, and the listener says so later.
  const { form, sent, hold } = open({ answers: [{ error: 'unreachable' }] });
  form.edit({ title: 'Typo' });
  const release = hold();
  const saving = form.flush();
  form.edit({ title: PROPOSAL.title });
  release();
  assert.equal((await saving).ok, false);
  assert.equal(form.isUnsaved, true);
  form.receive(stored({ title: 'Typo' }, []));
  assert.equal(form.values.title, PROPOSAL.title);
  assert.deepEqual(await form.flush(), { ok: true });
  assert.deepEqual([sent.at(-1), form.status], [{ proposal: { title: PROPOSAL.title } }, 'saved']);
});

test('a value put back while the server refuses the other one needs no save', async () => {
  const { form, sent, answer } = await putBack({ answers: [{ error: 'invalid-fields', fields: ['title', 'acceptFields'] }] });
  assert.deepEqual([sent.length, answer, form.values.title, form.status], [1, { ok: true }, PROPOSAL.title, 'saved']);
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

test('closing the tab is held up only while an edit is not saved', async () => {
  const { form, hold } = open({ answers: [undefined, { error: 'unreachable' }] });
  assert.equal(form.isUnsaved, false);
  form.edit({ title: 'T' });
  assert.equal(form.isUnsaved, true, 'waiting');
  const release = hold();
  const saving = form.flush();
  assert.equal(form.isUnsaved, true, 'on its way');
  release();
  await saving;
  assert.equal(form.isUnsaved, false);
  form.edit({ title: 'U' });
  assert.equal((await form.flush()).ok, false);
  assert.equal(form.isUnsaved, true, 'the save failed');
  await form.flush();
  assert.equal(form.isUnsaved, false);
  form.edit({ links: [{ label: 'Demo', href: '' }] });
  await form.flush();
  assert.equal(form.isUnsaved, true, 'cannot be saved as it is');
  form.edit({ links: [LINK, { label: '', href: '' }] });
  assert.equal(form.isUnsaved, false, 'an empty row is no edit');
  form.edit({ title: 'T' });
  form.stop();
  assert.equal(form.isUnsaved, false, 'decided, so there is nothing left to save');
});

test('an update shows only the fields that differ, against the live project', () => {
  const values = { ...PROPOSAL, title: 'New title', acceptFields: ['title'] };
  const live = { ...PROPOSAL, gallery: undefined, cat: 'Edited', links: [LINK] };
  const rows = updateRows({ values, live, current: { ...live, cat: 'Web' } });
  assert.deepEqual(rows.map(({ field, hasMoved }) => [field, hasMoved]), [['title', false], ['cat', true]]);
});

test('an edited field of an update is ticked by itself, and not when it is as on the site again', () => {
  const live = { ...PROPOSAL, gallery: 'old.png' };
  const tick = (changes, ticked) => withTicks(changes, { ticked, live }).acceptFields;
  assert.deepEqual(withTicks({ gallery: 'new.png' }, { ticked: ['links'], live }), { gallery: 'new.png', acceptFields: ['links', 'gallery'] });
  assert.deepEqual(tick({ gallery: 'new.png' }, ['gallery', 'links']), ['links', 'gallery'], 'never twice');
  assert.deepEqual(tick({ gallery: 'old.png' }, ['links', 'gallery']), ['links']);
  assert.deepEqual(tick({ links: [...live.links, { label: '', href: '' }] }, []), [], 'an empty link row is no change');
  assert.deepEqual(tick({ title: 'New', desc: live.desc }, []), ['title']);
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

test('an item of the list is checked against the draft, with the values of its open form', () => {
  const content = { projects: [{ ...PROPOSAL, title: 'Old' }] };
  const update = item({ kind: 'update', targetProjectId: 'demo', acceptFields: ['title'] });
  assert.equal(blockerOf(update, content), '');
  assert.match(blockerOf(update, { projects: [] }), /not in your draft/);
  const bare = item({ proposal: { ...PROPOSAL, image: '' } });
  assert.equal(blockerOf(bare, content), 'Add this first: thumbnail.');
  assert.equal(blockerOf(bare, content, { ...PROPOSAL, acceptFields: [] }), '', 'the picture was just chosen');
});

test('approving several: one that is refused does not stop the others', async () => {
  const items = ['a', 'b', 'c'].map((id) => item({ id }));
  const asked = [];
  const result = await approveEach(items, async ({ id }) => {
    asked.push(id);
    return id === 'b' ? { error: 'already-project' } : { outcome: 'approved' };
  });
  assert.deepEqual(asked, ['a', 'b', 'c']);
  assert.deepEqual([result.approved, result.failed.map(({ id, error }) => [id, error]), result.left], [['a', 'c'], [['b', 'already-project']], []]);
});

test('approving several stops when the next one would fail too, or nobody knows what happened', async () => {
  const items = ['a', 'b', 'c'].map((id) => item({ id }));
  for (const error of ['unreachable', 'github-rate-limit', 'forbidden', 'internal']) {
    const result = await approveEach(items, async ({ id }) => (id === 'b' ? { error } : { outcome: 'approved' }));
    assert.deepEqual([result.approved, result.failed.map(({ id }) => id), result.left], [['a'], ['b'], ['c']], error);
  }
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
  assert.match(describeUndo({ removed: false, restored: ['desc'], kept: ['title'], published: false }, 'T'), /Not undone, because it was changed again after this approval: title/);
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

/* ---------- a change on GitHub ---------- */

const REPO = { url: 'https://github.com/octo/demo' };
const state = (over = {}) => ({ description: 'A quiz maker', homepage: '', releaseTag: null, ...over });
const changed = (fields, before, after, over = {}) => item({
  kind: 'update', changeKey: '0123456789ab', repo: REPO, change: { fields, before: state(before), after: state(after) }, ...over,
});

test('the badge tells a change on GitHub from a probable match and from a new project', () => {
  assert.equal(badgeOf(changed(['homepage'])), 'Repository changed');
  assert.equal(badgeOf(item({ kind: 'update', changeKey: null })), 'UPDATE EXISTING?');
  assert.equal(badgeOf(item()), 'NEW');
});

test('each change is one line with the old and the new value', () => {
  const lines = changeLines(changed(
    ['releaseTag', 'description', 'homepage'],
    { homepage: 'https://old.example.com', releaseTag: 'v1.0' },
    { description: 'A <b>quiz</b> maker', homepage: 'http://new.example.com', releaseTag: 'v2.0' },
  ));
  assert.deepEqual(lines, [
    { field: 'description', label: 'Description', before: { text: 'A quiz maker', href: '' }, after: { text: 'A <b>quiz</b> maker', href: '' } },
    { field: 'homepage', label: 'Website', before: { text: 'https://old.example.com', href: 'https://old.example.com' }, after: { text: 'http://new.example.com', href: 'http://new.example.com' } },
    { field: 'releaseTag', label: 'Latest release', before: { text: 'v1.0', href: '' }, after: { text: 'v2.0', href: 'https://github.com/octo/demo/releases/tag/v2.0' } },
  ]);
});

test('only the changed fields are listed, and an empty value reads none', () => {
  const none = { text: 'none', href: '' };
  const first = changeLines(changed(['releaseTag'], {}, { releaseTag: 'v1' }));
  assert.deepEqual(first.map(({ field, before }) => [field, before]), [['releaseTag', none]]);
  const gone = changeLines(changed(['description', 'homepage', 'releaseTag'], { homepage: 'https://a.example', releaseTag: 'v1' }, { description: ' ', homepage: '', releaseTag: null }));
  assert.deepEqual(gone.map(({ after }) => after), [none, none, none]);
});

test('a website is a link only when it starts with http or https', () => {
  const hrefs = ['example.com', 'javascript:alert(1)', '//example.com', 'HTTPS://example.com']
    .flatMap((homepage) => changeLines(changed(['homepage'], {}, { homepage })).map(({ after }) => after));
  assert.deepEqual(hrefs, [
    { text: 'example.com', href: '' }, { text: 'javascript:alert(1)', href: '' }, { text: '//example.com', href: '' },
    { text: 'HTTPS://example.com', href: 'HTTPS://example.com' },
  ]);
});

test('a release address stays inside the repository, or there is none', () => {
  assert.equal(releaseAddress(REPO, '@octo/demo@1.0?x#y'), 'https://github.com/octo/demo/releases/tag/%40octo%2Fdemo%401.0%3Fx%23y');
  for (const url of ['javascript:alert(1)', 'https://evil.example/octo/demo', 'https://github.com.evil.example/octo/demo', 'https://github.com/octo', '', undefined]) {
    assert.equal(releaseAddress({ url }, 'v1'), '', String(url));
  }
  assert.equal(releaseAddress(undefined, 'v1'), '');
  assert.equal(releaseAddress(REPO, ''), '');
  assert.equal(releaseAddress(REPO, 'v1\ud800'), ''); // cannot be encoded
});

test('a change that is missing or unknown gives no lines and no error', () => {
  for (const change of [undefined, null, {}, 'x', { fields: null }, { fields: 'homepage' }, { fields: ['stars', 'constructor', null] }]) {
    assert.deepEqual(changeLines(changed([], {}, {}, { change })), [], JSON.stringify(change));
  }
  const known = changeLines(changed([], {}, {}, { change: { fields: ['stars', 'homepage'], after: { homepage: { a: 1 } } } }));
  assert.deepEqual(known.map(({ field, before, after }) => [field, before.text, after.text]), [['homepage', 'none', 'none']]);
});

test('the notice for a failed draft says where the text comes from', () => {
  const failed = { flags: ['draft-failed'] };
  assert.equal(draftFailedText(changed(['homepage'], {}, {}, failed)),
    'The AI could not suggest new text, so the text of your project is unchanged. Edit it here, or choose Draft again.');
  const usual = 'The AI could not draft this one. The text comes from GitHub. Edit it here, or choose Draft again.';
  assert.equal(draftFailedText(item(failed)), usual);
  assert.equal(draftFailedText(item({ kind: 'update', ...failed })), usual);
  for (const flags of [undefined, [], ['needs-images']]) assert.equal(draftFailedText(changed([], {}, {}, { flags })), '');
});

test('a project that is gone: only a probable match can become a new project', () => {
  const start = 'The project this would update is not in your draft any more. ';
  assert.equal(explain({ error: 'target-missing', changeKey: null }), `${start}Make this a new project, or reject it.`);
  assert.equal(explain({ error: 'target-missing', changeKey: '0123456789ab' }), `${start}Reject this item.`);
});

test('fields to check: a change does not call a text unsure that nobody changed', () => {
  assert.equal(unsureText(item({ unsure: ['cat', 'desc'] })), 'Unsure: category, description');
  assert.equal(unsureText(item({ unsure: [] })), '');
  assert.equal(unsureText(item()), '');
  const kept = { unsure: ['desc', 'tags'], current: { ...PROPOSAL, tags: ['Old'] } };
  assert.equal(unsureText(changed(['homepage'], {}, {}, kept)), 'Check: description (not changed), tags');
  assert.equal(unsureText(changed(['homepage'], {}, {}, { ...kept, current: null })), 'Check: description, tags');
});

test('drafting again says what is lost', () => {
  const usual = 'This replaces the text, tags, links and images above, with your edits. It uses one AI call and can take a few minutes.';
  assert.equal(draftAgainText(item()), usual);
  assert.equal(draftAgainText(item({ kind: 'update' })), usual);
  const ofChange = (relationship) => draftAgainText(changed(['homepage'], {}, {}, { relationship }));
  assert.equal(ofChange('collaborator'), 'This suggests a description, tags and links again. Your edits above are lost, except your role. It uses one AI call and can take a few minutes.');
  assert.equal(ofChange('owner'), 'This suggests a description, tags and links again. Your edits above are lost. It uses one AI call and can take a few minutes.');
});

test('after drafting again, new text is only claimed when there is some', () => {
  const failed = { flags: ['draft-failed'] };
  assert.deepEqual(draftedText(item()), { message: 'Drafted again. Check the new text and images.', tone: 'ok' });
  assert.deepEqual(draftedText(item(failed)), { message: 'The AI could not draft this one again. Check the text and images.', tone: 'warn' });
  const ofChange = (over) => draftedText(changed(['homepage'], {}, {}, over));
  assert.deepEqual(ofChange({ acceptFields: ['desc'] }), { message: 'Drafted again. Check the suggested changes.', tone: 'ok' });
  assert.deepEqual(ofChange({ acceptFields: [] }), { message: 'Drafted again. The AI suggests no changes.', tone: 'ok' });
  assert.deepEqual(ofChange({ acceptFields: ['links'], ...failed }), { message: 'The AI could not suggest new text this time.', tone: 'warn' });
  assert.deepEqual(draftedText(undefined), { message: 'Drafted again. Check this item.', tone: 'ok' }); // it could not be read
});
