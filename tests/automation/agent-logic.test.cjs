const { test } = require('node:test');
const assert = require('node:assert/strict');
const { requestIdForRetry } = require('../../public/admin/agent-logic');
const { isRequestId } = require('../../functions/agent/requests');

const retry = (isFinal) => requestIdForRetry('first', isFinal, () => 'fresh');

test('a retry without a certain answer asks for the first turn again', () => {
  // Whatever the error is called: a 403 or a failed read says nothing about the turn.
  for (const isFinal of [undefined, false, null]) assert.equal(retry(isFinal), 'first');
});

test('a retry after the turn itself ended really runs again', () => {
  assert.equal(retry(true), 'fresh');
});

test('a message without an ID gets one', () => {
  assert.equal(requestIdForRetry(undefined, undefined, () => 'fresh'), 'fresh');
});

test('what the browser makes is a valid request ID', () => {
  assert.equal(isRequestId(crypto.randomUUID()), true);
  for (const bad of ['', 'short', 'a/b'.repeat(8), '../'.repeat(8), 'x'.repeat(65), 7, null, {}, ['x'.repeat(20)]]) assert.equal(isRequestId(bad), false);
});
