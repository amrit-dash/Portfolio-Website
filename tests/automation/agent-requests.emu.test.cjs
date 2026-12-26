// One message starts at most one turn, against the Firestore emulator.
// Run: npm run test:automation:emu
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const nodeCrypto = require('node:crypto');
const { createRequire } = require('node:module');
const { runOnce, clearResults, KEEP_MS } = require('../../functions/agent/requests');
const { executeTool } = require('../../functions/agent/tools');
const providers = require('../../functions/agent/providers');

const functionsRequire = createRequire(require.resolve('../../functions/index.js'));
const { initializeApp, deleteApp } = functionsRequire('firebase-admin/app');
const { getFirestore } = functionsRequire('firebase-admin/firestore');

const T0 = new Date('2026-12-26T00:00:00Z').getTime();
const MIN = 60e3;
const ID = 'request-id-0123456789';
const KEY = 'AIzaSECRETSECRETSECRET';

let app, db, clock, runs;
before(() => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'run through npm run test:automation:emu');
  app = initializeApp({ projectId: 'demo-amritos' }, 'agent-requests-test');
  db = getFirestore(app);
});
after(async () => { await deleteApp(app); });
beforeEach(async () => {
  clock = T0;
  runs = 0;
  for (const name of ['agent_requests', 'agent_chats', 'agent_daily', 'agent_snapshots', 'agent_audit', 'config', 'content']) await db.recursiveDelete(db.collection(name));
});

const answer = { status: 200, body: { reply: 'Done.', turnId: 'turn_1', changedPaths: ['hero.title'], toolCalls: [] } };
const work = async () => { runs += 1; return answer; };
const final = ({ status, body }) => ({ status, body: { ...body, isFinal: true } }); // how the turn's own answer is marked
const once = (run = work, over = {}) => runOnce({
  db, requestId: ID, chatId: 't', endsAt: clock + 9 * MIN, now: () => clock, sleep: async (ms) => { clock += ms; }, ...over,
}, run);
const stored = async (id = ID) => (await db.doc(`agent_requests/${id}`).get()).data();

test('without an ID a request runs as before and leaves nothing', async () => {
  for (const requestId of [undefined, null]) assert.deepEqual(await once(work, { requestId }), answer);
  assert.deepEqual([runs, (await db.collection('agent_requests').get()).size], [2, 0]);
});

test('an ID in another format is refused before anything runs', async () => {
  for (const requestId of ['', 'a/b', 'short', 5, 'x'.repeat(65)]) {
    const result = await once(work, { requestId });
    assert.deepEqual([result.status, result.body.error], [400, 'bad-request-id']);
  }
  assert.equal(runs, 0);
});

test('the same ID later returns the stored answer, an error too', async () => {
  assert.deepEqual(await once(), final(answer));
  assert.deepEqual(await once(), final(answer));
  const failed = { status: 502, body: { error: 'provider-error', message: 'Down' } };
  const requestId = 'another-request-0001';
  assert.deepEqual(await once(async () => failed, { requestId }), final(failed));
  assert.deepEqual(await once(work, { requestId }), final(failed));
  assert.equal(runs, 1);
});

test('of many at the same moment one runs, and the others get its answer', async () => {
  const slow = async () => { runs += 1; await new Promise((r) => { setTimeout(r, 300); }); return answer; };
  const wait = { now: Date.now, endsAt: Date.now() + 9 * MIN, sleep: () => new Promise((r) => { setTimeout(r, 50); }) };
  const results = await Promise.all(Array.from({ length: 5 }, () => once(slow, wait)));
  assert.equal(runs, 1);
  results.forEach((result) => assert.deepEqual(result, final(answer)));
});

// The first turn is claimed, and its function call is gone or still busy.
const claimOnly = (over) => new Promise((resolve) => { once(() => { resolve(); return new Promise(() => {}); }, over); });

test('waiting stops before its own time is up', async () => {
  await claimOnly();
  const endsAt = clock + 2 * MIN; // shorter than the first turn has
  const result = await once(work, { endsAt });
  assert.deepEqual([result.body.error, result.body.isFinal], ['still-working', undefined]);
  assert.ok(clock < endsAt - 5e3 && clock > T0 + MIN);
  assert.equal(runs, 0);
});

// `db` whose reads of a request fail while `isDown()`.
const failing = (isDown) => ({
  runTransaction: (job) => db.runTransaction(job),
  collection: (name) => ({
    where: (...args) => db.collection(name).where(...args),
    doc: (id) => {
      const ref = db.collection(name).doc(id);
      const get = ref.get.bind(ref);
      ref.get = async () => { if (isDown()) throw new Error('14 UNAVAILABLE'); return get(); };
      return ref;
    },
  }),
});

test('a read that fails while waiting does not end the wait', async () => {
  let finish;
  const first = once(() => new Promise((resolve) => { finish = () => resolve(answer); }));
  while (!finish) await new Promise((r) => { setTimeout(r, 10); });
  let reads = 0;
  const sleep = async (ms) => { clock += ms; if (reads === 3) { finish(); await first; } };
  const result = await once(work, { db: failing(() => { reads += 1; return reads <= 3; }), sleep });
  assert.deepEqual([result, runs], [final(answer), 0]);
});

test('when no read works, the answer is "still working" and not an end of the turn', async () => {
  await claimOnly();
  const result = await once(work, { db: failing(() => true), endsAt: clock + 2 * MIN });
  assert.deepEqual([result.body.error, result.body.isFinal, runs], ['still-working', undefined, 0]);
});

test('a turn that was cut off is never run again', async () => {
  await claimOnly();
  clock = T0 + 10 * MIN;
  for (let i = 0; i < 2; i += 1) {
    const result = await once();
    assert.deepEqual([result.status, result.body.error, result.body.isFinal], [409, 'interrupted', true]);
    assert.match(result.body.message, /may already have the change/);
  }
  assert.equal(runs, 0);
});

test('one that waits while the first is cut off says so', async () => {
  await claimOnly();
  clock += MIN;
  assert.equal((await once()).body.error, 'interrupted');
  assert.ok(clock < T0 + 10 * MIN);
});

test('a turn that throws is answered and stored as an error', async () => {
  const result = await once(async () => { runs += 1; throw new Error('Broken'); });
  assert.deepEqual([result.status, result.body.error], [500, 'internal']);
  assert.deepEqual(await once(), result);
  assert.equal(runs, 1);
});

test('a result that cannot be stored is still answered', async () => {
  const broken = { collection: (name) => {
    const col = db.collection(name);
    return { doc: (id) => Object.assign(Object.create(col.doc(id)), { set: async () => { throw new Error('unavailable'); } }), where: (...args) => col.where(...args) };
  }, runTransaction: (job) => db.runTransaction((tx) => job({ get: (ref) => tx.get(db.doc(ref.path)), create: (ref, data) => tx.create(db.doc(ref.path), data) })) };
  assert.deepEqual(await once(work, { db: broken }), final(answer));
  clock += 10 * MIN;
  assert.equal((await once()).body.error, 'interrupted');
  assert.equal(runs, 1);
});

test('no key is stored, wherever it is in the answer', async () => {
  const body = { reply: `It is ${KEY}`, toolCalls: [{ name: 'x', args: { apiKey: 'typed-key' }, result: { deep: [[{ note: KEY }]] } }] };
  const result = await once(async () => ({ status: 200, body }), { secrets: () => [KEY, '', undefined] });
  assert.deepEqual(result.body, { ...body, isFinal: true });
  const again = JSON.stringify(await once(work, { secrets: () => [KEY] }));
  assert.ok(!again.includes(KEY) && !again.includes('typed-key'));
  assert.match(again, /redacted/);
  assert.ok(!JSON.stringify(await stored()).includes(KEY));
});

test('an answer of any size is stored, the largest without details', async () => {
  const noise = () => nodeCrypto.randomBytes(100e3).toString('base64');
  const changes = Array.from({ length: 30 }, (_, i) => ({ path: `projects.${i}`, before: noise(), after: noise() }));
  const body = { reply: 'Done.', turnId: 'turn_1', changedPaths: changes.map(({ path }) => path), perPathUndo: changes, toolCalls: [] };
  await once(async () => ({ status: 200, body }));
  const again = (await once()).body;
  assert.deepEqual([again.reply, again.turnId, again.changedPaths], ['Done.', 'turn_1', body.changedPaths]);

  const requestId = 'another-request-0002';
  const many = Array.from({ length: 300 }, () => ({ name: 'readContent', args: {}, result: { text: nodeCrypto.randomBytes(5e3).toString('base64') } }));
  await once(async () => ({ status: 200, body: { ...body, perPathUndo: [], toolCalls: many } }), { requestId });
  const short = (await once(work, { requestId })).body;
  assert.deepEqual([short.reply, short.turnId, short.toolCalls.length], ['Done.', 'turn_1', 300]);
  assert.equal(runs, 0);
});

test('old records are removed a few at a time', async () => {
  const batch = db.batch();
  for (let i = 0; i < 30; i += 1) batch.set(db.doc(`agent_requests/old-${i}`), { chatId: 't', state: 'done', expiresAt: new Date(T0 - 1 - i) });
  await batch.commit();
  await once();
  const left = (await db.collection('agent_requests').get()).size;
  assert.ok(left > 1 && left < 31, String(left));
  await once(work, { requestId: 'another-request-0003' });
  assert.equal((await db.collection('agent_requests').get()).size, 2);
  assert.equal((await stored()).expiresAt.toMillis(), T0 + KEEP_MS);
});

test('clearing the chat drops the answers, but the message still does not run again', async () => {
  await once();
  await once(work, { requestId: 'another-request-0004', chatId: 'other' });
  await claimOnly({ requestId: 'another-request-0005' });
  await clearResults({ db, chatId: 't' });
  assert.deepEqual(Object.keys(await stored()).sort(), ['chatId', 'expiresAt', 'state']);
  const result = await once();
  assert.deepEqual([result.status, result.body.error], [409, 'cleared']);
  assert.deepEqual(await once(work, { requestId: 'another-request-0004' }), final(answer));
  assert.equal((await stored('another-request-0005')).state, 'running');
  assert.equal(runs, 2);
});

test('the clear chat tool drops them as well', async () => {
  await once();
  assert.equal((await executeTool('clearChatHistory', {}, { db, chatId: 't', session: { content: {}, changedPaths: [], pathBefore: {} } })).ok, true);
  assert.equal((await stored()).state, 'cleared');
});

/* ---------- the endpoint itself ---------- */

test('POST /agent twice with one ID: one turn, one edit, one use of the daily limit', async (t) => {
  process.env.GCLOUD_PROJECT = 'demo-amritos';
  const functions = require('../../functions/index.js');
  const admin = functionsRequire('firebase-admin');
  const auth = admin.auth();
  t.mock.method(auth, 'verifyIdToken', async () => ({ email: 'amrit.dash60@gmail.com' }));
  t.after(() => admin.app().delete());
  await db.doc('config/agent').set({ active: 'gemini', byProvider: { gemini: { apiKey: KEY, model: 'm' } } });
  await db.doc('content/draft').set({ content: { expertise: [] }, updatedAt: new Date(T0) });
  let calls = 0;
  t.mock.method(providers, 'generate', async () => {
    calls += 1;
    if (calls % 2) return { text: '', toolCalls: [{ id: 'a', name: 'addItem', args: { collection: 'expertise', item: { title: 'New', icon: 'automation' } } }] };
    return { text: 'Added.', toolCalls: [] };
  });
  const post = (body) => new Promise((resolve) => {
    const res = {
      code: 200, headers: {}, set() {}, setHeader() {}, getHeader() {}, on() {}, once() {}, emit() {},
      status(code) { this.code = code; return this; }, json(data) { resolve({ status: this.code, body: data }); }, send() { resolve({ status: this.code }); },
    };
    functions.agent({ method: 'POST', headers: { authorization: 'Bearer x' }, body, on() {} }, res);
  });
  const message = { message: 'add it', chatId: 't', requestId: ID };
  const [one, two] = await Promise.all([post(message), post(message)]);
  assert.equal(one.status, 200, JSON.stringify(one));
  assert.equal(one.body.turnId, two.body.turnId);
  assert.deepEqual([one.body.isFinal, two.body.isFinal], [true, true]);
  const count = async () => [(await db.doc('content/draft').get()).data().content.expertise.length, (await db.collection('agent_daily').get()).docs[0].data().count];
  assert.deepEqual([calls, await count()], [2, [1, 1]]);
  assert.equal((await post({ ...message, requestId: 'no/good' })).status, 400);
  // Refused before the turn: nothing claimed the ID, so the same one runs once it is right.
  const early = await post({ ...message, message: '', requestId: 'another-request-0006' });
  assert.deepEqual([early.status, early.body.isFinal], [400, undefined]);
  // Refused inside the turn: marked, so Retry takes a new ID.
  await db.doc('config/settings').set({ agentDailyTurnCap: 1 });
  const capped = await post({ ...message, requestId: 'another-request-0007' });
  assert.deepEqual([capped.status, capped.body.error, capped.body.isFinal], [429, 'daily-cap', true]);
  await db.doc('config/settings').delete();
  assert.deepEqual(await count(), [1, 1]);
  assert.equal((await post({ message: 'add it', chatId: 't' })).status, 200); // an old open tab
  assert.deepEqual(await count(), [2, 2]);
  assert.equal((await post({ action: 'clear-requests', chatId: 't' })).status, 200);
  assert.equal((await stored()).state, 'cleared');
});
