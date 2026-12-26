/* Draft mutation core: array-aware path ops, blocklist, snapshots, undo.

   This is the safety-critical heart of the agent. Key properties:
   - setAtPath is ARRAY-AWARE: an index segment (e.g. about.meta.1.value) keeps
     the array an array, unlike the client copyIn/setAt which coerces it to an
     object. Do NOT "simplify" this back to the client shape.
   - Prototype-pollution guarded (__proto__/constructor/prototype rejected).
   - Every write path is checked against the blocklist before it lands.
   - commit() writes content/draft behind an updatedAt precondition
     so a stale client whole-doc .set() cannot silently clobber the agent.
   - The same transaction stores what undo.js needs to take the change back. */

const path = require('path');
const crypto = require('crypto');
const { isBlocklisted, normalizePath, pathString, UNSAFE_KEY } = require('./guards');
const { coerceImpactArray, validateImpactWrite } = require(path.join(__dirname, '../shared-schema'));
const { isSame, mergeDraftEdits } = require('../draft-merge');
const { pack } = require('./pack');

const SNAPSHOT_RING = 10;
const STORE_MS = 5e3; // what a write may still take before the function call is cut off

// Nothing may be stored after the owner heard that the turn was cut off.
const isTimeUp = (endsAt) => endsAt !== undefined && Date.now() >= endsAt - STORE_MS;

function deepClone(v) {
  /* JSON.stringify(undefined) is undefined (not a string) — JSON.parse then throws
     `"undefined" is not valid JSON`. Per-path undo snapshots legitimately store
     missing/empty fields as undefined. */
  if (v === undefined) return undefined;
  return JSON.parse(JSON.stringify(v));
}

/* Firestore rejects undefined anywhere in a document; use null for absent values. */
function firestoreSafeValue(val) {
  if (val === undefined) return null;
  if (val == null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(firestoreSafeValue);
  const out = {};
  for (const k of Object.keys(val)) {
    if (UNSAFE_KEY(k)) continue;
    const v = firestoreSafeValue(Reflect.get(val, k));
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function getAtPath(obj, path) {
  const keys = normalizePath(path);
  let node = obj;
  for (const k of keys) {
    if (node == null || UNSAFE_KEY(k)) return undefined;
    node = Array.isArray(node) && /^\d+$/.test(k) ? node[Number(k)] : node[k];
  }
  return node;
}

/* Array-aware set — index paths preserve arrays (unlike client setAt). */
function setAtPath(obj, path, value) {
  const keys = normalizePath(path);
  if (!keys.length) return value;
  if (isBlocklisted(keys)) {
    throw Object.assign(new Error('blocklisted-path'), { code: 'blocklisted', path: pathString(keys) });
  }

  function apply(node, depth) {
    if (depth === keys.length) return value;
    const k = keys[depth];
    if (UNSAFE_KEY(k)) return node;
    const nextK = keys[depth + 1];
    const nextIsIndex = nextK != null && /^\d+$/.test(nextK);

    if (Array.isArray(node)) {
      const idx = Number(k);
      const arr = node.slice();
      while (arr.length <= idx) arr.push(undefined);
      arr[idx] = apply(arr[idx], depth + 1);
      return arr;
    }

    const child = node && typeof node === 'object' ? node[k] : undefined;
    const base = node && typeof node === 'object' && !Array.isArray(node) ? { ...node } : {};
    if (nextIsIndex) {
      const seed = Array.isArray(child) ? child.slice() : [];
      base[k] = apply(seed, depth + 1);
    } else {
      base[k] = apply(child, depth + 1);
    }
    return base;
  }

  return apply(obj, 0);
}

/* Summarize one array row for the content outline — index + stable id + labels
   the model can cite when calling readContent / setContentPath. */
function outlineEntry(item, index, fields) {
  const row = { index };
  if (item && typeof item === 'object') {
    for (const f of fields) {
      if (item[f] != null && item[f] !== '') row[f] = item[f];
    }
  }
  return row;
}

/* Compact map of the draft for the system prompt — top-level keys, array
   lengths + ids/labels, object key lists — so the model can target readContent
   without us shipping the whole document every turn (keeps per-turn tokens bounded). */
function buildOutline(content) {
  if (!content || typeof content !== 'object') return {};
  const outline = {};
  const ARRAY_HINTS = {
    projects: ['id', 'title', 'cat'],
    experience: ['id', 'company', 'role', 'short', 'startedOn', 'endedOn', 'current'],
    expertise: ['id', 'title', 'icon'],
    cards: ['id', 'title', 'eyebrow'],
  };

  for (const key of Object.keys(content)) {
    if (UNSAFE_KEY(key)) continue;
    const val = content[key];
    if (Array.isArray(val)) {
      const fields = ARRAY_HINTS[key] || ['id'];
      const entry = {
        type: 'array',
        length: val.length,
        entries: val.slice(0, 20).map((item, i) => outlineEntry(item, i, fields)),
      };
      if (!ARRAY_HINTS[key]) {
        entry.ids = val.slice(0, 20).map((item, i) => (item && item.id) || String(i));
      }
      if (key === 'experience') {
        entry.entries = val.slice(0, 20).map((item, i) => {
          const row = outlineEntry(item, i, ARRAY_HINTS.experience);
          if (item && Array.isArray(item.roles)) {
            row.roles = item.roles.slice(0, 12).map((role, ri) => outlineEntry(role, ri, ['id', 'name', 'date']));
          }
          return row;
        });
      }
      outline[key] = entry;
    } else if (val && typeof val === 'object') {
      const entry = { type: 'object', keys: Object.keys(val).slice(0, 30) };
      if (key === 'about') {
        if (Array.isArray(val.impact)) {
          entry.impact = val.impact.slice(0, 20).map((item, i) => outlineEntry(item, i, ['id', 'label']));
        }
        if (Array.isArray(val.meta)) {
          entry.meta = val.meta.slice(0, 20).map((item, i) => outlineEntry(item, i, ['label', 'value']));
        }
      }
      outline[key] = entry;
    } else {
      outline[key] = { type: typeof val };
    }
  }
  return outline;
}

/* Gives projects, cards and impact entries without an ID one, as the admin or an edit of the
   list would. Otherwise an undo could not recognise them after that. */
function withIds(content) {
  const fill = (owner, key, prefix) => {
    const list = owner && owner[key];
    if (!Array.isArray(list)) return owner;
    const used = new Set(list.map((entry) => entry && entry.id));
    return {
      ...owner,
      [key]: list.map((entry, i) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry) || entry.id) return entry;
        let n = i;
        while (used.has(prefix + n)) n += 1;
        used.add(prefix + n);
        return { ...entry, id: prefix + n };
      }),
    };
  };
  const next = fill(fill({ ...content }, 'projects', 'proj_'), 'cards', 'card_');
  return next.about ? { ...next, about: fill(next.about, 'impact', 'imp_') } : next;
}

const isIndex = (key) => /^\d+$/.test(key);

/* The path with { id } in place of each index, so that it still finds the entry when the list
   has shifted; null when an entry on the way has no ID. */
function pathByIds(content, keys) {
  let node = content;
  const found = [];
  for (const key of keys) {
    const isEntry = Array.isArray(node) && isIndex(key);
    node = node == null || UNSAFE_KEY(key) ? undefined : node[key];
    if (isEntry && !(node && node.id != null)) return null;
    found.push(isEntry ? { id: String(node.id) } : key);
  }
  return found;
}

class DraftSession {
  constructor({ db, FieldValue, chatId, turnId, endsAt }) {
    this.db = db;
    this.FieldValue = FieldValue;
    this.chatId = chatId || 'default';
    this.turnId = turnId || ('turn_' + crypto.randomBytes(8).toString('hex'));
    this.draftRef = db.doc('content/draft');
    this.content = null;
    this.before = null; // the draft as this turn found it
    this.stored = null; // the draft as it is in Firestore, as far as this turn knows
    this.priorUpdateTime = null; // undefined after this turn wrote the draft itself
    this.endsAt = endsAt; // when the function call is cut off, in ms
    this.changedPaths = [];
    this.storedPaths = []; // of these, the ones in the stored draft
    this.touchedPaths = []; // edited since the last write
    this.pathBefore = {};
    this.pathIds = {};
    this.dirty = false;
    this.hasStored = false; // whether this turn wrote the draft or published it
    this.hasUndone = false;
  }

  async load() {
    const snap = await this.draftRef.get();
    const data = snap.exists ? snap.data() : {};
    this.content = withIds(deepClone(data.content || {}));
    this.before = deepClone(this.content);
    this.stored = this.before;
    this.priorUpdateTime = data.updatedAt || null;
    return this.content;
  }

  /* After the undo tool changed the stored draft: goes on from there, with what this turn
     had edited but not stored yet on top. */
  async reload() {
    const { before, content, stored } = this;
    const now = await this.load();
    // What this turn stored before the undo is still its own change, so it stays undoable.
    this.before = mergeDraftEdits(stored, now, before, undefined, [], true);
    if (this.dirty) this.content = mergeDraftEdits(stored, content, now);
    this.hasUndone = this.changedPaths.length > 0;
  }

  readPath(path) {
    return getAtPath(this.content, path);
  }

  /* Capture pre-mutation value for per-path undo (used when setPath blocklist is bypassed). */
  trackPathChange(path) {
    const p = pathString(path);
    this.noteBefore(path);
    if (!this.changedPaths.includes(p)) this.changedPaths.push(p);
  }

  noteBefore(path) {
    const p = pathString(path);
    this.touchedPaths = [...this.touchedPaths, p];
    const ids = pathByIds(this.content, normalizePath(path));
    if (!(p in this.pathBefore)) {
      this.pathBefore[p] = deepClone(getAtPath(this.content, path));
      this.pathIds[p] = ids;
    } else if (!isSame(this.pathIds[p], ids)) {
      this.pathIds[p] = null; // the same path was used for two entries
    }
  }

  setPath(path, value) {
    const p = pathString(path);
    if (isBlocklisted(path)) {
      return { ok: false, error: 'blocklisted', path: p };
    }
    this.noteBefore(path);
    try {
      const keys = normalizePath(path);
      let v = value;
      /* about.impact: root path merges a single {label,id,html} object by label/id;
         indexed paths (about.impact.N or .N.html) preserve siblings via setAtPath. */
      if (keys[0] === 'about' && keys[1] === 'impact' && keys.length === 2) {
        const impactErr = validateImpactWrite(value);
        if (impactErr) return { ok: false, ...impactErr };
        v = coerceImpactArray(value, getAtPath(this.content, 'about.impact'));
      }
      this.content = setAtPath(this.content, path, v);
      if (keys[0] === 'about' && keys[1] === 'impact') {
        const cur = getAtPath(this.content, 'about.impact');
        this.content = setAtPath(this.content, 'about.impact', coerceImpactArray(cur, cur));
      }
      if (!this.changedPaths.includes(p)) this.changedPaths.push(p);
      this.dirty = true;
      return { ok: true, path: p };
    } catch (e) {
      return { ok: false, error: e.code || 'set-failed', path: p, message: e.message };
    }
  }

  /* Where each changed path is in the drafts before and after the turn, for reverting it
     alone: its own keys, or IDs when the turn also changed the list around it. null when the
     entry cannot be told. */
  changedPlaces() {
    const changed = this.changedPaths.map(normalizePath);
    const isWithin = (keys, outer) => outer.every((key, i) => key === keys[i]);
    const isAllNew = this.hasUndone || this.changedPaths.some((p) => p.startsWith('('));
    return Object.fromEntries(this.changedPaths.filter((p) => !p.startsWith('(')).map((p) => {
      const keys = normalizePath(p);
      const last = keys.findLastIndex(isIndex);
      const isShifted = last >= 0 && (isAllNew || changed.some((outer) => outer.length <= last && isWithin(keys, outer)));
      return [p, isShifted ? this.pathIds[p] : keys];
    }));
  }

  /* Only the sections that differ. Packed, because two drafts as plain fields could go over
     Firestore's limits for the size and the index entries of a document. */
  snapshot(before, after) {
    const sections = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => !isSame(before[key], after[key]));
    const pick = (content) => Object.fromEntries(sections.filter((key) => key in content).map((key) => [key, content[key]]));
    const states = pack({ before: pick(before), after: pick(after), places: this.changedPlaces() });
    return { ...(states ? { states } : { tooLarge: true }), createdAt: this.FieldValue.serverTimestamp() };
  }

  async evictOldSnapshots() {
    const col = this.db.collection(`agent_snapshots/${this.chatId}/turns`);
    const snap = await col.orderBy('createdAt', 'desc').offset(SNAPSHOT_RING).limit(50).get();
    if (snap.empty) return;
    const batch = this.db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }

  isOutOfTime() {
    return isTimeUp(this.endsAt);
  }

  /* Whether the draft is still as this turn last read or wrote it. */
  isCurrent(snap) {
    const { content, updatedAt = null } = (snap.exists && snap.data()) || {};
    const known = this.priorUpdateTime;
    // The time of its own write is not known to the turn, so after one the content tells.
    if (known !== undefined && (known || updatedAt)) return timestampsEqual(updatedAt, known);
    return isSame(withIds(content || {}), this.stored);
  }

  /* Can run more than once in a turn; the snapshot then covers all of it.
     `alsoWrite(tx, content)` adds writes that happen only together with the check that the draft
     did not change meanwhile. */
  async commit(alsoWrite) {
    if (!this.dirty && !alsoWrite) return { ok: true, changed: false };
    const before = firestoreSafeValue(this.before);
    const after = firestoreSafeValue(withIds(this.content));
    const isUnchanged = isSame(before, after);
    if (isUnchanged) this.changedPaths = [];
    const changed = !isSame(this.stored, after);
    if (!changed && !alsoWrite) return { ok: true, changed: false };

    const next = { content: after, updatedAt: this.FieldValue.serverTimestamp() };
    const snapshotRef = this.db.doc(`agent_snapshots/${this.chatId}/turns/${this.turnId}`);
    const commitId = crypto.randomUUID();
    const snapshot = isUnchanged ? null : { ...this.snapshot(before, after), commitId };
    const isDone = (own) => own.exists && own.data().commitId === commitId;
    const result = await this.db.runTransaction(async (tx) => {
      const [snap, own] = await tx.getAll(this.draftRef, snapshotRef);
      // Stored already, but the answer got lost and the transaction runs again.
      if (isDone(own)) return { ok: true };
      const isOverwriting = !this.isCurrent(snap) && !isSame((snap.data() || {}).content, after);
      if (isOverwriting) return { ok: false, reason: 'stale-precondition' };
      if (this.isOutOfTime()) return { ok: false, reason: 'out-of-time' };
      if (changed) {
        tx.set(this.draftRef, next);
        if (snapshot) tx.set(snapshotRef, snapshot);
        else tx.delete(snapshotRef);
      }
      if (alsoWrite) alsoWrite(tx, after);
      return { ok: true };
    }).catch(async (e) => {
      // It may be stored all the same. Then an error would invite making the change twice.
      const own = await snapshotRef.get().catch(() => null);
      if (changed && own && isDone(own)) return { ok: true };
      throw e;
    });
    if (!result.ok) return { ...result, changed: false };
    this.hasStored = true;
    this.content = after;
    this.dirty = false;
    this.storedPaths = [...this.changedPaths];
    this.touchedPaths = [];
    if (!changed) return { ok: true, changed };
    this.stored = after;
    this.priorUpdateTime = undefined;
    // The change is stored. Old snapshots that stay a little longer do no harm.
    await this.evictOldSnapshots().catch((e) => console.error('[agent/snapshots]', e && e.message));
    return { ok: true, changed };
  }

  /* Forgets the edits that could not be stored. -> their paths */
  dropUnstored() {
    const isStored = (p) => this.storedPaths.includes(p);
    const lost = this.dirty ? this.changedPaths.filter((p) => !isStored(p) || this.touchedPaths.includes(p)) : [];
    this.changedPaths = this.changedPaths.filter(isStored);
    this.content = this.stored;
    this.dirty = false;
    this.touchedPaths = [];
    return lost;
  }

  perPathRevertData() {
    return this.changedPaths
      .filter((p) => p && !String(p).startsWith('('))
      .map((p) => ({
        path: p,
        before: firestoreSafeValue(this.pathBefore[p]),
        after: firestoreSafeValue(deepClone(getAtPath(this.content, p))),
      }));
  }
}

function timestampsEqual(a, b) {
  if (!a || !b) return false;
  if (typeof a.isEqual === 'function') return a.isEqual(b); // finer than milliseconds
  const ams = a.toMillis ? a.toMillis() : (a.seconds ? a.seconds * 1000 : Number(a));
  const bms = b.toMillis ? b.toMillis() : (b.seconds ? b.seconds * 1000 : Number(b));
  return ams === bms;
}

module.exports = {
  SNAPSHOT_RING,
  deepClone,
  firestoreSafeValue,
  getAtPath,
  setAtPath,
  outlineEntry,
  buildOutline,
  DraftSession,
  isTimeUp,
  timestampsEqual,
};
