/* Takes back what one agent turn changed, or one path of it, and nothing else.

   A snapshot holds the sections of the draft the turn changed, as they were before and after
   it. The way back (after -> before) is joined with the draft as it is now, so a project
   approved since, or a later edit, stays. See mergeDraftEdits in draft-merge.js. */

const { isSame, mergeDraftEdits } = require('../draft-merge');
const { renumberExpertise, normalizeProjectItem, coerceExperienceArray } = require('../shared-schema');
const { deepClone, firestoreSafeValue } = require('./content-ops');
const { pathString } = require('./guards');
const { unpack } = require('./pack');

const MAX_NAMED = 8;
const refuse = (error, message) => ({ ok: false, error, message: `${message} Nothing was changed.` });

const turnsOf = (db, chatId) => db.collection(`agent_snapshots/${chatId || 'default'}/turns`);
const isTurnId = (turnId) => typeof turnId === 'string' && /^[\w-]{1,80}$/.test(turnId);

async function findSnapshot(tx, turns, { turnId, exceptTurnId }) {
  if (turnId !== undefined) {
    const snap = isTurnId(turnId) ? await tx.get(turns.doc(turnId)) : null;
    return snap && snap.exists ? snap : null;
  }
  const { docs } = await tx.get(turns.orderBy('createdAt', 'desc').limit(2));
  return docs.find(({ id }) => id !== exceptTurnId) || null;
}

/* ---------- joining ---------- */

/* The admin fills these in when it saves the draft, which is no edit of the owner. The numbers
   of the expertise modules only follow their order. */
function tidy(content) {
  const next = { ...content };
  if (Array.isArray(next.projects)) next.projects = next.projects.map(normalizeProjectItem);
  if (Array.isArray(next.experience)) next.experience = coerceExperienceArray(next.experience);
  if (Array.isArray(next.expertise)) {
    next.expertise = next.expertise.map((entry) => {
      if (!entry || typeof entry !== 'object') return entry;
      const { num, ...rest } = entry;
      return rest;
    });
  }
  return next;
}

// -> { content, left }: the new draft, and what was changed since and so was left as it is
function takeBack({ before, after, now }) {
  const left = [];
  const note = ({ path, name }) => left.push([...path, name].filter(Boolean).join(' › '));
  const content = mergeDraftEdits(tidy(after), tidy(now), tidy(before), note, [], true);
  if (Array.isArray(content.expertise)) content.expertise = renumberExpertise(content.expertise);
  return { content, left: [...new Set(left)] };
}

function messageOf({ isChanged, left, done }) {
  const more = left.length > MAX_NAMED ? ` and ${left.length - MAX_NAMED} more` : '';
  const kept = left.length ? ` Changed again since, so left as it is: ${left.slice(0, MAX_NAMED).join(', ')}${more}.` : '';
  if (isChanged) return done + kept;
  return `Nothing was changed.${kept || ' The draft no longer has this change.'}`;
}

/* `plan(states)` returns { before, after } to go back between, or a refusal. Everything is read
   and written in one transaction, so two undos cannot both use one snapshot. */
function undoWith({ db, FieldValue, chatId, turnId, exceptTurnId, isUsedUp, done }, plan) {
  const draftRef = db.doc('content/draft');
  return db.runTransaction(async (tx) => {
    const snap = await findSnapshot(tx, turnsOf(db, chatId), { turnId, exceptTurnId });
    if (!snap) {
      return refuse('no-snapshot', turnId === undefined
        ? 'There is no earlier change to undo.'
        : 'This change can no longer be undone. It was undone already, or ten newer changes came after it.');
    }
    const { states, tooLarge } = snap.data();
    if (tooLarge) return refuse('too-large', 'This change was too large to be kept for Undo.');
    // Older versions stored the whole draft only, and that would overwrite everything since.
    if (!states) return refuse('old-snapshot', 'This change was made before Undo could keep later edits, so it cannot be undone safely.');
    const back = plan(unpack(states));
    if (back.error) return back;

    const draft = await tx.get(draftRef);
    const now = deepClone((draft.data() || {}).content || {});
    const { content, left } = takeBack({ ...back, now });
    const isChanged = !isSame(content, now);
    if (isChanged) tx.set(draftRef, { content: firestoreSafeValue(content), updatedAt: FieldValue.serverTimestamp() });
    if (isUsedUp) tx.delete(snap.ref);
    return { ok: true, restoredFrom: snap.id, left, message: messageOf({ isChanged, left, done }) };
  });
}

/* `turnId` names the turn. Without it, it is the latest one that changed the draft, except
   `exceptTurnId`. */
function undoLastChange(options) {
  return undoWith({ ...options, isUsedUp: true, done: 'The change was undone.' }, (states) => states);
}

/* ---------- one path ---------- */

const LOST = Symbol('lost');

// `after` with the value at `keys` as it is in `before`. An index is a number, or { id }.
// -> LOST when the entry was added or removed in the same turn
function putBack(before, after, [key, ...rest]) {
  if (key === undefined) return before;
  if (!Array.isArray(before) && !Array.isArray(after)) {
    const from = before && typeof before === 'object' ? before : {};
    const to = after && typeof after === 'object' ? after : {};
    const value = putBack(from[key], to[key], rest);
    return value === LOST ? LOST : { ...to, [key]: value };
  }
  const placeIn = (list) => {
    if (!Array.isArray(list)) return -1;
    if (typeof key === 'object') return list.findIndex((entry) => entry && String(entry.id) === key.id);
    return Number(key) < list.length ? Number(key) : -1;
  };
  const [from, to] = [placeIn(before), placeIn(after)];
  if (to < 0 || (from < 0 && rest.length)) return LOST;
  if (from < 0) return after.toSpliced(to, 1);
  const value = putBack(before[from], after[to], rest);
  return value === LOST ? LOST : after.with(to, value);
}

function revertPath({ path, ...options }) {
  if (!isTurnId(options.turnId)) {
    return Promise.resolve(refuse('no-turn', 'This page is out of date. Reload it, then try again.'));
  }
  const p = pathString(path);
  return undoWith({ ...options, done: 'The change was reverted.' }, ({ before, after, places }) => {
    if (!Object.hasOwn(places, p)) return refuse('no-path', 'This turn did not change that.');
    const keys = places[p];
    const isTouched = !!keys && (keys[0] in before || keys[0] in after);
    if (keys && !isTouched) return { before: after, after }; // the turn ended with what it began with
    const back = keys ? putBack(before, after, keys) : LOST;
    if (back === LOST) return refuse('not-alone', 'The list around it changed in the same turn, so this cannot be reverted alone. Undo the whole turn instead.');
    return { before: back, after };
  }).then((result) => (result.ok ? { ...result, path: p } : result));
}

module.exports = { undoLastChange, revertPath };
