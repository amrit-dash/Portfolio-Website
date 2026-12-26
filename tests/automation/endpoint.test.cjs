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

// Runs one message through the handler and returns what the caller would see.
async function redacted(t, message) {
  t.after(() => { delete ACTIONS.boom; });
  ACTIONS.boom = async () => { throw new Error(message); };
  const logs = [];
  const res = await createAutomationHandler({ alog: (...args) => logs.push(args) })({ action: 'boom' });
  assert.ok(logs[0][2].summary.endsWith(res.body.message));
  return res.body.message;
}

test('secrets in quoted JSON, object dumps and key parameters are removed', async (t) => {
  const names = ['access_token', 'refresh_token', 'device_code', 'client_secret', 'api_key', 'apikey',
    'accessToken', 'refreshToken', 'deviceCode', 'clientSecret'];
  for (const name of names) {
    for (const text of [
      `{"${name}":"opaqueValue"}`,
      `{"${name}": "opaqueValue", "a": 1}`,
      `{\\"${name}\\":\\"opaqueValue\\"}`,
      `{ ${name}: 'opaqueValue' }`,
      `https://x.test/?a=1&${name}=opaqueValue&b=2`,
    ]) {
      const out = await redacted(t, `failed ${text}`);
      assert.ok(!out.includes('opaqueValue'), `leaked from ${text}: ${out}`);
      assert.ok(out.includes(name) && out.includes('[redacted]'), out);
    }
  }
});

test('authorization values are removed', async (t) => {
  for (const text of [
    'Authorization: token opaqueValue', 'Authorization: Bearer opaqueValue', 'Authorization: Basic opaqueValue',
    '{"authorization":"token opaqueValue"}', 'Bearer opaqueValue',
  ]) {
    const out = await redacted(t, `failed ${text} end`);
    assert.ok(!out.includes('opaqueValue'), `leaked from ${text}: ${out}`);
  }
});

test('ordinary wording is left alone', async (t) => {
  for (const text of ['token exchange failed', 'Basic knowledge of the token endpoint', 'the refresh_token was refused', 'the refreshToken was refused', 'missing key: projects']) {
    assert.equal(await redacted(t, text), text);
  }
});
