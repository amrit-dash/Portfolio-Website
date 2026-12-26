const { test } = require('node:test');
const assert = require('node:assert/strict');
const { requestIdForRetry } = require('../../public/admin/agent-logic');
const { isRequestId } = require('../../functions/agent/requests');

const retry = (code) => requestIdForRetry('first', code, () => 'fresh');

test('a retry without a certain answer asks for the first turn again', () => {
  for (const code of ['connection-lost', 'unreachable', 'still-working', 'not-signed-in', 'bad-response', 'http-200', 'http-502', 'http-504', undefined]) {
    assert.equal(retry(code), 'first', code);
  }
});

test('a retry after an error of the server really runs again', () => {
  for (const code of ['provider-error', 'stale-draft', 'daily-cap', 'interrupted', 'internal', 'no-config']) assert.equal(retry(code), 'fresh', code);
});

test('a message without an ID gets one', () => {
  assert.equal(requestIdForRetry(undefined, 'unreachable', () => 'fresh'), 'fresh');
});

test('what the browser makes is a valid request ID', () => {
  assert.equal(isRequestId(crypto.randomUUID()), true);
  for (const bad of ['', 'short', 'a/b'.repeat(8), '../'.repeat(8), 'x'.repeat(65), 7, null, {}, ['x'.repeat(20)]]) assert.equal(isRequestId(bad), false);
});
