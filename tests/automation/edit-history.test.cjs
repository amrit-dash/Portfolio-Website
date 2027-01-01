const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHistory, findChange } = require('../../public/admin/edit-history.js');

const START = { hero: { name: 'A' }, projects: [{ id: 'p1', title: 'One', hidden: false }, { id: 'p2', title: 'Two' }], bot: { providers: { gemini: { apiKey: 'k' } }, intro: 'Hi' } };
const withName = (draft, name) => ({ ...draft, hero: { ...draft.hero, name } });
const withTitle = (draft, i, title) => ({ ...draft, projects: draft.projects.map((p, j) => (j === i ? { ...p, title } : p)) });

test('the change is found as deep as it goes, with the entry it is in', () => {
  const { path, name, id } = findChange(START, withTitle(START, 1, 'Two!'));
  assert.deepEqual([path, name, id], [['projects', 1, 'title'], 'Two!', 'p2']);
  assert.equal(findChange(START, structuredClone(START)), null);
});

test('steps go back and forward in order, and a new edit drops the way forward', () => {
  const history = createHistory();
  const [one, two] = [withName(START, 'B'), withTitle(withName(START, 'B'), 0, 'First')];
  history.record(START, one, { now: 0 });
  history.record(one, two, { now: 5000 });
  assert.equal(history.undo(two).content, one);
  assert.equal(history.undo(one).content, START);
  assert.equal(history.undo(START), null);
  assert.equal(history.redo(START).content, one);
  history.record(one, withName(one, 'C'), { now: 9000 });
  assert.equal(history.next().redo, null);
});

test('typing is one step until a pause, and another field is another step', () => {
  const history = createHistory();
  let draft = START;
  const to = (next, now) => { history.record(draft, next, { now }); draft = next; };
  to(withName(draft, 'Ab'), 0);
  to(withName(draft, 'Abc'), 300);
  to(withTitle(draft, 0, 'Onee'), 500);
  to(withName(draft, 'Abcd'), 700);
  to(withName(draft, 'Abcd e'), 3000);
  const names = [];
  for (let back = history.undo(draft); back; back = history.undo(draft)) { draft = back.content; names.push(`${draft.hero.name}/${draft.projects[0].title}`); }
  assert.deepEqual(names, ['Abcd/Onee', 'Abc/Onee', 'Abc/One', 'A/One']);
});

test('what one click sets in several places is one step, and typing something away again is none', () => {
  const history = createHistory();
  const [one, two] = [withName(START, 'B'), withTitle(withName(START, 'B'), 0, 'First')];
  history.record(START, one, { now: 0 });
  history.record(one, two, { now: 1, isSameEvent: true });
  assert.equal(history.undo(two).content, START);
  history.record(START, one, { now: 10 });
  history.record(one, withName(one, 'A'), { now: 20 });
  assert.equal(history.next().undo, null);
});

test('a change made elsewhere since stays when a step is taken back', () => {
  const history = createHistory();
  const edited = withName(START, 'B');
  history.record(START, edited);
  const joined = { ...edited, projects: [{ id: 'new', title: 'From Review' }, ...edited.projects] };
  const { content } = history.undo(joined);
  assert.deepEqual([content.hero.name, content.projects.length], ['A', 3]);
  assert.deepEqual(history.redo(content).content, joined);
  const again = withName(joined, 'Elsewhere');
  assert.equal(history.undo(again).content, null);
  assert.equal(history.next().undo, null);
});

test('API keys are no step, and no other step brings old ones back', () => {
  const history = createHistory();
  const edited = withName(START, 'B');
  history.record(START, edited);
  const keyed = { ...edited, bot: { ...edited.bot, providers: { gemini: { apiKey: 'new' } } } };
  history.record(edited, keyed);
  const { content } = history.undo(keyed);
  assert.deepEqual([content.hero.name, content.bot.providers.gemini.apiKey], ['A', 'new']);
  assert.equal(history.next().undo, null);
});

test('a deleted and a moved entry come back where they were, and 100 steps are kept', () => {
  const history = createHistory();
  const gone = { ...START, projects: [START.projects[1]] };
  history.record(START, gone);
  assert.equal(history.undo(gone).content, START);
  let draft = START;
  for (let i = 0; i < 130; i += 1) { const next = withName(draft, `N${i}`); history.record(draft, next, { now: i * 5000 }); draft = next; }
  let count = 0;
  for (let back = history.undo(draft); back; back = history.undo(draft)) { draft = back.content; count += 1; }
  assert.equal(count, 100);
});
