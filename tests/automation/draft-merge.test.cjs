const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mergeDraftEdits } = require('../../public/admin/draft-merge');

const ids = (list) => list.map(({ id }) => id);
const project = (id, over = {}) => ({ id, title: id, ...over });
const base = { hero: { name: 'A', line: 'x' }, projects: [project('p1'), project('p2')], tags: ['a'] };

test('without edits the remote draft is taken as it is', () => {
  const remote = { ...base, projects: [project('new'), ...base.projects] };
  assert.equal(mergeDraftEdits(base, structuredClone(base), remote), remote);
});

test('an edit typed while the server added a project keeps both', () => {
  const local = { ...base, hero: { ...base.hero, name: 'B' } };
  const remote = { ...base, projects: [project('new'), ...base.projects] };
  assert.deepEqual(mergeDraftEdits(base, local, remote), { ...local, projects: remote.projects });
});

test('projects are joined by ID, field by field', () => {
  const local = { ...base, projects: [project('p1', { desc: 'typed' }), project('p2'), project('mine')] };
  const remote = { ...base, projects: [project('new'), project('p1', { cat: 'Web' }), project('p2')] };
  const { projects } = mergeDraftEdits(base, local, remote);
  assert.deepEqual(ids(projects), ['new', 'p1', 'p2', 'mine']);
  assert.deepEqual(projects[1], project('p1', { desc: 'typed', cat: 'Web' }));
});

test('a project removed on either side stays removed', () => {
  const [p1, p2] = base.projects;
  assert.deepEqual(ids(mergeDraftEdits(base.projects, [p2], [project('new'), p1, p2])), ['new', 'p2']);
  assert.deepEqual(ids(mergeDraftEdits(base.projects, [project('p1', { title: 'T' }), p2], [p1])), ['p1']);
  assert.equal(mergeDraftEdits(base.projects, [project('p1', { title: 'T' }), p2], [p1])[0].title, 'T');
});

test('a new order made here is kept', () => {
  const [p1, p2] = base.projects;
  assert.deepEqual(ids(mergeDraftEdits(base.projects, [p2, p1], [project('new'), p1, p2])), ['new', 'p2', 'p1']);
});

test('where both changed the same value, the one typed here wins and is reported', () => {
  const told = [];
  const merged = mergeDraftEdits(base, { ...base, hero: { name: 'B', line: 'x' } }, { ...base, hero: { name: 'C', line: 'y' } }, (one) => told.push(one));
  assert.deepEqual(merged.hero, { name: 'B', line: 'y' });
  assert.deepEqual(told, [{ kind: 'both', path: ['hero', 'name'] }]);
});

test('a cleared field and a removed key are edits as well', () => {
  const merged = mergeDraftEdits({ a: 'x', b: 1, c: 1 }, { a: '', c: 1 }, { a: 'x', b: 1, c: 2 });
  assert.deepEqual(merged, { a: '', c: 2 });
});

test('entries that share an ID are all kept', () => {
  const twice = [project('p'), project('p', { title: 'second' })];
  const merged = mergeDraftEdits(twice, [project('p', { cat: 'c' }), twice[1]], [project('new'), ...twice]);
  assert.deepEqual(merged, [project('new'), project('p', { cat: 'c' }), twice[1]]);
});

/* ---------- lists without IDs ---------- */

const qa = (q, a = 'a') => ({ qs: [q], as: [a] });
const social = (label, href = 'h') => ({ label, icon: 'i', href });
const questions = (list) => list.map(({ qs }) => qs[0]);

test('additions from both sides are kept', () => {
  const old = [qa('one'), qa('two')];
  assert.deepEqual(questions(mergeDraftEdits(old, [...old, qa('mine')], [...old, qa('theirs')])).sort(), ['mine', 'one', 'theirs', 'two']);
  assert.deepEqual(mergeDraftEdits(['a'], ['a', 'b'], ['a', 'c']).sort(), ['a', 'b', 'c']);
});

test('the same addition on both sides is one', () => {
  assert.deepEqual(mergeDraftEdits([qa('one')], [qa('one'), qa('new')], [qa('one'), qa('new')]).length, 2);
  assert.deepEqual(mergeDraftEdits(['a'], ['a', 'n', 'mine'], ['a', 'n', 'theirs']).sort(), ['a', 'mine', 'n', 'theirs']);
});

test('an answer edited here and a question added there are both kept', () => {
  const merged = mergeDraftEdits([qa('one'), qa('two')], [qa('one', 'typed'), qa('two')], [qa('one'), qa('two'), qa('new')]);
  assert.deepEqual(merged, [qa('one', 'typed'), qa('two'), qa('new')]);
});

test('a question reworded here does not come back in its old form', () => {
  assert.deepEqual(mergeDraftEdits([qa('one'), qa('two')], [qa('One, please'), qa('two')], [qa('one'), qa('two'), qa('new')]), [qa('One, please'), qa('two'), qa('new')]);
});

test('entries edited on different sides, and one entry edited on both', () => {
  const old = [social('Mail'), social('Git')];
  assert.deepEqual(mergeDraftEdits(old, [social('Mail', 'mine'), old[1]], [old[0], social('Git', 'theirs')]), [social('Mail', 'mine'), social('Git', 'theirs')]);
  const told = [];
  assert.deepEqual(mergeDraftEdits(old, [social('Mail', 'mine'), old[1]], [social('Mail', 'theirs'), old[1]], (one) => told.push(one)), [social('Mail', 'mine'), old[1]]);
  assert.deepEqual(told, [{ kind: 'both', path: ['Mail', 'href'] }]);
});

test('a removal holds against an unchanged entry, not against an edited one', () => {
  const old = [qa('one'), qa('two')];
  assert.deepEqual(questions(mergeDraftEdits(old, [old[0]], [...old, qa('new')])), ['one', 'new']);
  assert.deepEqual(questions(mergeDraftEdits(old, [...old, qa('mine')], [old[1]])), ['two', 'mine']);
  assert.deepEqual(mergeDraftEdits(old, [old[0]], [old[0], qa('two', 'theirs'), qa('new')]), [old[0], qa('two', 'theirs'), qa('new')]);
});

test('duplicates are counted, and an unclear one is never dropped', () => {
  assert.deepEqual(mergeDraftEdits(['a', 'a'], ['a', 'a', 'b'], ['a']).sort(), ['a', 'b']);
  assert.deepEqual(mergeDraftEdits(['a'], ['a', 'x', 'x'], ['a', 'x']), ['a', 'x', 'x']);
  const twice = [qa('same', '1'), qa('same', '2')];
  const merged = mergeDraftEdits(twice, [qa('same', 'mine 1'), qa('same', 'mine 2')], [qa('same', '1'), qa('same', 'theirs')]);
  ['mine 1', 'mine 2', 'theirs'].forEach((answer) => assert.ok(merged.some(({ as }) => as[0] === answer), answer));
});

test('a new order here and an edit there are both kept', () => {
  const old = [qa('one'), qa('two'), qa('three')];
  assert.deepEqual(mergeDraftEdits(old, [old[2], old[0], old[1]], [old[0], qa('two', 'theirs'), old[2], qa('new')]), [old[2], qa('new'), old[0], qa('two', 'theirs')]);
  assert.deepEqual(mergeDraftEdits(old, [old[0], qa('two', 'mine'), old[2]], [old[2], old[0], old[1]]), [old[2], old[0], qa('two', 'mine')]);
});

test('empty and missing lists', () => {
  assert.deepEqual(mergeDraftEdits([], [qa('mine')], [qa('theirs')]).length, 2);
  assert.deepEqual(mergeDraftEdits(undefined, [qa('mine')], [qa('theirs')]).length, 2);
  assert.deepEqual(mergeDraftEdits([qa('one')], [], [qa('one'), qa('new')]), [qa('new')]);
  assert.deepEqual(mergeDraftEdits([qa('one')], [qa('one'), qa('mine')], []), [qa('mine')]);
});

/* ---------- entries with IDs ---------- */

test('a project edited here and removed there is reported by name', () => {
  const told = [];
  const [p1, p2] = base.projects;
  assert.deepEqual(ids(mergeDraftEdits({ projects: base.projects }, { projects: [{ ...p1, desc: 'typed' }, p2] }, { projects: [p2] }, (one) => told.push(one)).projects), ['p2']);
  assert.deepEqual(told, [{ kind: 'removed-there', path: ['projects'], name: 'p1' }]);
});

test('two different new projects with one ID are both kept', () => {
  const merged = mergeDraftEdits([], [project('x', { title: 'Mine' })], [project('x', { title: 'Theirs' })]);
  assert.deepEqual(merged.map(({ id, title }) => `${id} ${title}`).sort(), ['x Theirs', 'x-2 Mine']);
});

/* ---------- undoing: `local` is the draft as it is now, and it is never touched ---------- */

const undo = (after, before, now, told = []) => mergeDraftEdits(after, now, before, (one) => told.push(one), [], true);

test('undoing: an ID in the draft now is never renamed, the one that comes back is', () => {
  const merged = undo([], [project('x', { title: 'Old' })], [project('x', { title: 'Approved' })]);
  assert.deepEqual(merged.map(({ id, title }) => `${id} ${title}`).sort(), ['x Approved', 'x-2 Old']);
});

test('undoing: an added entry goes, unless it was edited since', () => {
  const [p1, p2] = base.projects;
  const told = [];
  assert.deepEqual(undo([p1, p2], [p1], [project('new'), p1, p2], told), [project('new'), p1]);
  assert.deepEqual(told, []);
  assert.deepEqual(undo({ projects: [p1, p2] }, { projects: [p1] }, { projects: [p1, { ...p2, desc: 'typed' }] }, told).projects, [p1, { ...p2, desc: 'typed' }]);
  assert.deepEqual(told, [{ kind: 'removed-there', path: ['projects'], name: 'p2' }]);
});

test('undoing: what was deleted since stays deleted, with or without an ID', () => {
  const told = [];
  assert.deepEqual(undo([qa('one', 'agent'), qa('two')], [qa('one'), qa('two')], [qa('two')], told), [qa('two')]);
  assert.deepEqual(undo([project('p1', { desc: 'agent' })], [project('p1')], [], told), []);
  assert.deepEqual(told.map(({ kind }) => kind), ['removed-here', 'removed-here']);
});

test('undoing: a later order stays and is reported', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((id) => project(id));
  const told = [];
  assert.deepEqual(ids(undo([c, a, b], [a, b, c], [c, a, b], told)), ['a', 'b', 'c']);
  assert.deepEqual(told, []);
  assert.deepEqual(ids(undo([c, a, b], [a, b, c], [b, c, a], told)), ['b', 'c', 'a']);
  assert.deepEqual(told, [{ kind: 'both', path: [] }]);
});

test('undoing: a list whose entries cannot be recognised goes back only as a whole', () => {
  const p = (text) => ({ text });
  const cases = [
    [['agent', 'two'], ['one', 'two'], ['agent, fixed', 'two']],
    [['agent', 'two'], ['one', 'two'], ['agent', 'two, mine']], // gave "two, mine" before "one"
    [['agent', 'two'], ['one', 'two'], ['two']],
    [['one', 'agent'], ['one'], ['one', 'agent', 'mine']],
    [[], ['one', 'two'], ['one, mine']],
    [[p('agent'), p('two')], [p('one'), p('two')], [p('agent'), p('two, mine')]],
    [[{ id: 'i', ...p('agent') }], [p('one')], [{ id: 'i', ...p('agent, fixed') }]],
    [[social('A', 'agent'), social('A', 'two')], [social('A', 'one'), social('A', 'two')], [social('A', 'agent'), social('A', 'mine')]], // one label twice
    [[social('New')], [social('Old')], [social('New', 'mine')]], // a label the agent changed
    [[social('New')], [social('Old')], [social('New'), social('Old', 'mine')]],
    [[social('A', 'agent')], [social('A')], [social('Mine', 'agent')]], // a label the owner changed
    [[], [social('A')], [social('A', 'mine'), social('B')]], // removed, and added again by the owner
  ];
  for (const [after, before, now] of cases) {
    const told = [];
    assert.deepEqual(undo({ list: after }, { list: before }, { list: now }, told).list, now);
    assert.deepEqual(told, [{ kind: 'both', path: ['list'] }]);
    assert.deepEqual(undo({ list: after }, { list: before }, { list: after }).list, before);
  }
});

test('undoing: entries known by a label or a question are still joined one by one', () => {
  const told = [];
  const [a, b, c] = ['A', 'B', 'C'].map((label) => social(label));
  assert.deepEqual(undo([social('A', 'agent'), b], [a, b], [social('A', 'agent'), social('B', 'mine'), c], told), [a, social('B', 'mine'), c]);
  assert.deepEqual(undo([a, b], [a], [a, b, c], told), [a, c]);
  assert.deepEqual(told, []);
});

test('the copy for the functions is the same file', () => {
  const read = (file) => require('node:fs').readFileSync(require('node:path').join(__dirname, '../..', file), 'utf8');
  assert.equal(read('functions/draft-merge.js'), read('public/admin/draft-merge.js'));
});
