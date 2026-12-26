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

test('where both changed the same value, the one typed here wins', () => {
  const merged = mergeDraftEdits(base, { ...base, tags: ['a', 'b'] }, { ...base, tags: ['a', 'c'] });
  assert.deepEqual(merged.tags, ['a', 'b']);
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
