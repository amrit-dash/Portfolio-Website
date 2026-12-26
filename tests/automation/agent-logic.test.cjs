const { test } = require('node:test');
const assert = require('node:assert/strict');
const { requestIdForRetry, bubbleText, applyTurnMeta, addAudits, answerToMessage } = require('../../public/admin/agent-logic');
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

/* ---------- messages ---------- */

const REPLY = 'The agent stopped early: overloaded. Before that it published the site. Stored in the draft: projects. Not stored: hero.line. If something is missing, ask only for that in a new message.';

test('a turn that stopped early shows all of its text, live and after a reload', () => {
  const live = answerToMessage({ reply: REPLY, turnId: 't1', changedPaths: ['projects'], stoppedEarly: true });
  const reloaded = applyTurnMeta({ role: 'assistant', text: REPLY, turnId: 't1', turnMeta: { turnId: 't1', changedPaths: ['projects'], stoppedEarly: true } }, {});
  for (const message of [live, reloaded]) assert.equal(bubbleText(message), REPLY);
});

test('a long echo of other turns is still cut short', () => {
  assert.equal(bubbleText({ text: REPLY, changedPaths: ['projects'] }), 'Changes applied to your draft — see the diff below.');
});

test('a turn without changes does not get the ID and changes of another one', () => {
  const call = [{ name: 'readContent' }];
  const audits = [{ id: 'a1', turnId: 't1', changedPaths: ['hero.title'] }, { id: 'a2', turnId: 't2', changedPaths: [] }, { id: 'a0', turnId: 't0', changedPaths: ['hero.line'] }];
  const [one, two, legacy] = addAudits([
    { role: 'assistant', turnId: 't1', turnMeta: { turnId: 't1', changedPaths: ['hero.title'] }, toolCalls: call },
    { role: 'assistant', turnId: 't2', turnMeta: { turnId: 't2', changedPaths: [] }, toolCalls: call },
    { role: 'assistant', turnMeta: null, toolCalls: call },
  ], audits);
  assert.deepEqual([one, two, legacy].map(({ turnMeta }) => turnMeta.turnId), ['t1', 't2', 't0']);
});
