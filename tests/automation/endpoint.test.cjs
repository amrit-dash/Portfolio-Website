const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAutomationHandler, ACTIONS } = require('../../functions/automation/endpoint');

test('unknown, missing and inherited action names return 400', async () => {
  const handle = createAutomationHandler({ alog: () => {} });
  for (const body of [{ action: 'nope' }, { action: 'toString' }, { action: 7 }, {}, undefined]) {
    assert.deepEqual(await handle(body), { status: 400, body: { error: 'unknown-action' } });
  }
});

test('a known action gets the body and deps', async (t) => {
  t.after(() => { delete ACTIONS.echo; });
  ACTIONS.echo = async (body, deps) => ({ status: 200, body: { got: body.value, at: deps.now() } });
  const handle = createAutomationHandler({ now: () => 5, alog: () => {} });
  assert.deepEqual(await handle({ action: 'echo', value: 'a' }), { status: 200, body: { got: 'a', at: 5 } });
});

test('a thrown error becomes a logged 500 with tokens removed', async (t) => {
  t.after(() => { delete ACTIONS.boom; });
  const secrets = ['ghu_abcDEF1234567890', 'github_pat_11AA_bbCC', 'sk-proj-abc123def456', 'AIzaSyA-abc123', 'xyz.opaque-token', 'qs-secret'];
  ACTIONS.boom = async () => {
    throw new Error(`failed ${secrets.slice(0, 4).join(' ')} Bearer ${secrets[4]} https://x.test/?key=${secrets[5]}`);
  };
  const logs = [];
  const handle = createAutomationHandler({ alog: (...args) => logs.push(args) });
  const res = await handle({ action: 'boom' });
  assert.equal(res.status, 500);
  assert.equal(res.body.error, 'internal');
  assert.match(res.body.message, /^failed /);
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], 'ERROR');
  const out = JSON.stringify([res, logs]);
  for (const s of secrets) assert.ok(!out.includes(s), `leaked ${s}`);
});
