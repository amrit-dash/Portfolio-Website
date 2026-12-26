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

test('an unexpected error gives a fixed message, and only its code or class is logged', async (t) => {
  t.after(() => { delete ACTIONS.boom; });
  const cases = [
    [new TypeError('README TEXT'), 'TypeError'],
    [Object.assign(new Error('README TEXT'), { code: 5 }), '5'],
    [Object.assign(new Error('README TEXT'), { code: 'ECONNRESET' }), 'ECONNRESET'],
    [Object.assign(new Error('x'), { code: 'README TEXT', name: 'README TEXT' }), 'unknown'],
    ['README TEXT', 'unknown'],
    [undefined, 'unknown'],
  ];
  const messages = new Set();
  for (const [thrown, label] of cases) {
    ACTIONS.boom = async () => { throw thrown; };
    const logs = [];
    const res = await createAutomationHandler({ alog: (...args) => logs.push(args) })({ action: 'boom' });
    assert.deepEqual([res.status, res.body.error], [500, 'internal']);
    messages.add(res.body.message);
    assert.deepEqual(logs, [['ERROR', 'automation', { ok: false, action: 'boom', summary: `boom failed: ${label}` }]]);
    assert.ok(!JSON.stringify(res).includes('README'));
  }
  assert.equal(messages.size, 1);
});

test('the details of an error do not replace its code or message', async (t) => {
  t.after(() => { delete ACTIONS.boom; });
  const details = { fields: ['desc'], error: 'other', message: 'Other.' };
  ACTIONS.boom = async () => { throw Object.assign(new Error('Not now.'), { code: 'review-busy', details }); };
  const res = await createAutomationHandler({ alog: () => {} })({ action: 'boom' });
  assert.deepEqual(res, { status: 409, body: { error: 'review-busy', message: 'Not now.', fields: ['desc'] } });
});

// Runs one expected failure through the handler and returns what the caller would see.
async function redacted(t, message) {
  t.after(() => { delete ACTIONS.boom; });
  ACTIONS.boom = async () => { throw Object.assign(new Error(message), { code: 'github-unavailable' }); };
  const logs = [];
  const res = await createAutomationHandler({ alog: (...args) => logs.push(args) })({ action: 'boom' });
  assert.equal(res.status, 502);
  assert.ok(logs[0][2].summary.endsWith(res.body.message));
  return res.body.message;
}

test('tokens are removed from the message of an expected failure', async (t) => {
  const secrets = ['ghu_abcDEF1234567890', 'github_pat_11AA_bbCC', 'sk-proj-abc123def456', 'AIzaSyA-abc123', 'xyz.opaque-token', 'qs-secret'];
  const out = await redacted(t, `failed ${secrets.slice(0, 4).join(' ')} Bearer ${secrets[4]} https://x.test/?key=${secrets[5]}`);
  assert.match(out, /^failed /);
  for (const s of secrets) assert.ok(!out.includes(s), `leaked ${s}`);
});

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
