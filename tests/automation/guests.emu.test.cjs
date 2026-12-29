// Visitors by number, against the Firestore emulator. Run: npm run test:automation:emu
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { seeGuest, guestNumber, VISIT_GAP_MS } = require('../../functions/guests');
const { readAnalytics } = require('../../functions/agent/insights');

const functionsRequire = createRequire(require.resolve('../../functions/index.js'));
const { initializeApp, deleteApp } = functionsRequire('firebase-admin/app');
const { getFirestore } = functionsRequire('firebase-admin/firestore');

const T0 = new Date('2026-12-28T00:00:00Z').getTime();
const DELHI = { country: 'India', region: 'Delhi', city: 'New Delhi' };

let app, db;
before(() => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'run through npm run test:automation:emu');
  app = initializeApp({ projectId: 'demo-amritos' }, 'guests-test');
  db = getFirestore(app);
});
after(async () => { await deleteApp(app); });
beforeEach(async () => { for (const name of ['guests', 'stats']) await db.recursiveDelete(db.collection(name)); });

const view = (over = {}) => seeGuest({ db, type: 'view', mayAdd: true, now: T0, ...over });
const totals = async () => (await db.doc('stats/guests').get()).data();

test('each new visitor gets the next number', async () => {
  assert.equal((await view()).number, 1);
  assert.equal((await view()).number, 2);
  assert.deepEqual(await totals(), { last: 2, visits: 2 });
});

test('visitors who arrive together never share a number', async () => {
  const all = await Promise.all(Array.from({ length: 6 }, () => view()));
  assert.deepEqual(all.map((g) => g.number).sort(), [1, 2, 3, 4, 5, 6]);
});

test('a visitor keeps the number; only a return after the gap is a new visit', async () => {
  const { id } = await view({ geo: DELHI, source: 'google' });
  const again = await view({ id, now: T0 + 60e3 });
  assert.deepEqual([again.number, again.visits, again.isVisit], [1, 1, false]);
  const back = await view({ id, now: T0 + 60e3 + VISIT_GAP_MS + 1 });
  assert.deepEqual([back.number, back.visits, back.isVisit], [1, 2, true]);
  await view({ id, now: T0 + 10 * VISIT_GAP_MS });
  assert.deepEqual(await totals(), { last: 1, visits: 3, returning: 1 });
  const stored = (await db.doc(`guests/${id}`).get()).data();
  assert.deepEqual([stored.city, stored.country, stored.source, stored.visits], ['New Delhi', 'India', 'google', 3]); // an unknown place does not erase a known one
});

test('an ID that is not ours gets no record of its own', async () => {
  for (const id of ['x', '../stats/guests', 'A'.repeat(20), { a: 1 }, null]) {
    assert.equal(await guestNumber(db, id), null);
    assert.equal(await view({ id, mayAdd: false }), null);
  }
  const { id, number } = await view({ id: 'A'.repeat(20) });
  assert.equal(number, 1);
  assert.notEqual(id, 'A'.repeat(20));
  assert.equal(await guestNumber(db, id), 1);
});

test('the agent sees who came, without the IDs', async () => {
  const { id } = await view({ geo: DELHI });
  await seeGuest({ db, id, type: 'bot:chat', now: T0 + 1000 });
  const { guests } = await readAnalytics(db);
  assert.deepEqual([guests.total, guests.visits, guests.returning], [1, 1, 0]);
  assert.deepEqual([guests.latest[0].name, guests.latest[0].chats, guests.latest[0].city], ['guest1', 1, 'New Delhi']);
  assert.ok(!JSON.stringify(guests).includes(id));
});
