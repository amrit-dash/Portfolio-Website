/* One sent message starts at most one turn.

   A browser can send a POST again after a dropped connection. Each message has an ID, and the
   first request with it claims agent_requests/{requestId} before anything else happens. A later
   one waits for that turn and returns its stored answer.

   state: 'running' until the turn ends, 'done' with its answer in `result`, 'cleared' when the
   chat was cleared since. A record that is still 'running' after its time is one that was cut
   off. None of them ever runs again.

   `isFinal` in an answer says that the turn is over, so that Retry may start a new one. Every
   other error is only about this request. */

const crypto = require('node:crypto');
const { stripKeyFields } = require('./audit');
const { pack, unpack } = require('./pack');

const KEEP_MS = 7 * 24 * 3600e3; // long enough for a tab that was left open
const POLL_MS = 2000;
const STOP_EARLY_MS = 15e3; // so that a waiting call can still answer
const GRACE_MS = 5e3; // clocks differ, and the last write takes a moment
const READ_MS = 10e3;
const REMOVE_MAX = 20;
const CLEAR_MAX = 300;
const MAX_REPLY = 20e3;

const isRequestId = (id) => typeof id === 'string' && /^[\w-]{16,64}$/.test(id);
const requestsOf = (db) => db.collection('agent_requests');
const failure = (status, error, message) => ({ status, body: { error, message } });

const asFinal = ({ status, body }) => ({ status, body: { ...body, isFinal: true } });

const interrupted = () => failure(409, 'interrupted', 'The agent was cut off before it finished this message. The draft may already have the change, so check it before you send the message again.');
const cleared = () => failure(409, 'cleared', 'This message was already answered, and the chat was cleared since. It was not run again.');
const stillWorking = () => failure(202, 'still-working', 'The agent is still working on this message. Press Retry in a moment to get its answer. It does not run twice.');

function withoutKeys(body, secrets) {
  let text = JSON.stringify(stripKeyFields(body, 0));
  for (const secret of secrets.filter(Boolean)) text = text.split(JSON.stringify(secret).slice(1, -1)).join('[redacted]');
  return JSON.parse(text);
}

// For an answer too large to store: what was said and changed, without the details.
const shorten = (body) => ({
  ...body,
  ...(body.reply ? { reply: body.reply.slice(0, MAX_REPLY) } : {}),
  perPathUndo: (body.perPathUndo || []).map(({ path }) => ({ path })),
  toolCalls: (body.toolCalls || []).map(({ name, result }) => ({ name, result: { ok: !(result && result.ok === false) } })),
});

function packResult({ status, body }, secrets) {
  const safe = withoutKeys(body, secrets);
  const packed = pack({ status, body: safe }) || pack({ status, body: shorten(safe) });
  if (!packed) throw new Error('answer too large');
  return packed;
}

async function removeOld(db, now) {
  const { docs } = await requestsOf(db).where('expiresAt', '<', new Date(now())).limit(REMOVE_MAX).get();
  await Promise.all(docs.map(({ ref }) => ref.delete()));
}

// -> the snapshot, or null when it could not be read in time
async function tryRead(ref) {
  let timer;
  const tooSlow = new Promise((resolve, reject) => { timer = setTimeout(reject, READ_MS, new Error('no answer in time')); });
  try {
    return await Promise.race([ref.get(), tooSlow]);
  } catch (e) {
    console.error('[agent/requests] read', e && e.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function waitForFirst(ref, { endsAt, now, sleep }) {
  for (;;) {
    const snap = await tryRead(ref);
    if (snap) { // a failed read says nothing about the turn, so the wait goes on
      const record = snap.data();
      if (record && record.state === 'done') return asFinal(unpack(record.result));
      if (record && record.state === 'cleared') return asFinal(cleared());
      if (!record || now() >= record.endsAt.toMillis() + GRACE_MS) return asFinal(interrupted());
    }
    if (now() + POLL_MS >= endsAt - STOP_EARLY_MS) return stillWorking();
    await sleep(POLL_MS);
  }
}

/* `run()` does the turn and returns { status, body }. `endsAt` is when this function call is cut
   off, and `secrets()` lists the keys the turn used. -> { status, body } */
async function runOnce({
  db, requestId, chatId, endsAt, secrets = () => [], now = Date.now, sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
}, run) {
  if (requestId === undefined || requestId === null) return run(); // a page from before there were IDs
  if (!isRequestId(requestId)) return failure(400, 'bad-request-id', 'The request ID is not valid. Reload the page, then try again.');

  const ref = requestsOf(db).doc(requestId);
  const claimId = crypto.randomUUID();
  const kept = { chatId, expiresAt: new Date(now() + KEEP_MS) };
  const isFirst = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    // The transaction can run again after its claim was stored and the answer got lost.
    if (snap.exists) return snap.data().claimId === claimId;
    tx.create(ref, { ...kept, state: 'running', claimId, endsAt: new Date(endsAt) });
    return true;
  });
  if (!isFirst) return waitForFirst(ref, { endsAt, now, sleep });

  const cleaning = removeOld(db, now).catch((e) => console.error('[agent/requests] clean-up', e && e.message));
  const result = await run().catch((e) => {
    console.error('[agent]', e && e.message);
    return failure(500, 'internal', (e && e.message) || 'Internal error');
  });
  // The turn is over either way. Without a stored answer, a second request hears that it was cut off.
  try {
    await ref.set({ ...kept, state: 'done', result: packResult(result, secrets()) });
  } catch (e) {
    console.error('[agent/requests] answer not stored', e && e.message);
  }
  await cleaning;
  return asFinal(result);
}

/* Drops the stored answers of a chat. The records stay, or a request that arrives late would
   run its message again. */
async function clearResults({ db, chatId }) {
  const done = requestsOf(db).where('chatId', '==', chatId).where('state', '==', 'done').limit(CLEAR_MAX);
  for (let round = 0; round < 10; round += 1) {
    const { docs } = await done.get();
    if (!docs.length) return;
    const batch = db.batch();
    docs.forEach((doc) => batch.set(doc.ref, { chatId, state: 'cleared', expiresAt: doc.data().expiresAt }));
    await batch.commit();
  }
}

module.exports = { KEEP_MS, isRequestId, runOnce, clearResults };
