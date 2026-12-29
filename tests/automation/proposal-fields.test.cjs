const { test } = require('node:test');
const assert = require('node:assert/strict');
const { applyEdits, readAcceptFields } = require('../../functions/automation/proposal-fields');
const { normalizeProjectItem } = require('../../functions/shared-schema');

const edit = (edits) => applyEdits({ item: { proposal: { title: 'One' }, current: null, images: [] }, edits, bucketName: 'b', skills: [] });

test('the layout of the project window can be edited, with a known value only', () => {
  for (const layout of ['side', 'stacked', 'auto']) assert.deepEqual(edit({ layout }), { proposal: { title: 'One', layout }, invalid: [] });
  assert.deepEqual(edit({ layout: 'top' }).invalid, ['layout']);
  assert.deepEqual(readAcceptFields(['layout'], { kind: 'update' }), ['layout']);
});

test('a project keeps a known layout and loses any other', () => {
  assert.equal(normalizeProjectItem({ layout: 'stacked', tags: [] }).layout, 'stacked');
  assert.ok(!('layout' in normalizeProjectItem({ layout: 'grid', tags: [] })));
  assert.ok(!('layout' in normalizeProjectItem({ tags: [] })));
});

test('a result is one short text, and only `true` features a project', () => {
  assert.deepEqual(edit({ result: '150+ active users' }).proposal.result, '150+ active users');
  assert.deepEqual(edit({ result: 'x'.repeat(161) }).invalid, ['result']);
  assert.deepEqual(edit({ featured: true }).invalid, ['featured']);
  const { result, featured } = normalizeProjectItem({ result: '  Live  ', featured: true, tags: [] });
  assert.deepEqual([result, featured], ['Live', true]);
  const plain = normalizeProjectItem({ result: ' ', featured: 'yes', tags: [] });
  assert.ok(!('result' in plain) && !('featured' in plain));
});
