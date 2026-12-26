/* Joins edits made here with a draft that was changed somewhere else meanwhile.
   Plain script: the browser gets window.DRAFT_MERGE, tests use require(). */
'use strict';

(function () {
  const isPlain = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

  // Key order does not matter, and a missing value counts as null.
  function isSame(a, b) {
    if (a == null || b == null) return a == b;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((entry, i) => isSame(entry, b[i]));
    if (isPlain(a) && isPlain(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => isSame(a[key], b[key]));
    return a === b;
  }

  /* ---------- lists ---------- */

  const hasId = (entry) => isPlain(entry) && entry.id != null;
  const nameOf = (entry) => (isPlain(entry) ? String(entry.title || entry.name || entry.label || entry.company || entry.id || '') : '');

  // What tells an entry apart once it was edited: its ID, or else its first question, label
  // or icon. '' when there is nothing to go by.
  function keyOf(entry) {
    if (!isPlain(entry)) return '';
    if (hasId(entry)) return 'id:' + entry.id;
    const natural = Array.isArray(entry.qs) ? entry.qs[0] : entry.label || entry.icon;
    return natural ? 'key:' + String(natural).trim().toLowerCase() : '';
  }

  // Pairs the entries of two lists. -> for each entry of `list` its index in `from`, or -1.
  function pair(from, list) {
    const free = new Set(from.keys());
    const found = list.map(() => -1);
    const take = (i, at) => { found[i] = at; free.delete(at); };
    list.forEach((entry, i) => {
      const at = [...free].find((j) => isSame(from[j], entry));
      if (at !== undefined) take(i, at);
    });
    const left = () => [...list.keys()].filter((i) => found[i] < 0);
    for (const i of left()) {
      const key = keyOf(list[i]);
      if (!key) continue;
      const there = [...free].filter((j) => keyOf(from[j]) === key);
      const isClear = hasId(list[i]) || (there.length === 1 && left().filter((j) => keyOf(list[j]) === key).length === 1);
      if (there.length && isClear) take(i, there[0]);
    }
    return found;
  }

  // Puts what only `more` has next to its neighbour there.
  function joinOrder(order, more) {
    const joined = [...order];
    more.forEach((slot, i) => {
      if (!joined.includes(slot)) joined.splice(i ? joined.indexOf(more[i - 1]) + 1 : 0, 0, slot);
    });
    return joined;
  }

  /* When taking a change back: whether an entry without an ID may be the later version of one that
     is about to come back or go. Joining the lists would then keep both, or drop the wrong one. */
  function isMixedUp(ours, theirs, slots) {
    const mine = ours.filter((slot) => !slot.isKnown).map((slot) => slot.local);
    const returning = theirs.filter((slot) => !slot.isKnown).map((slot) => slot.remote);
    const isLoose = (slot, entry) => !hasId(slot.base) || !hasId(entry);
    const isUnclear = slots.some((slot) => {
      if ('remote' in slot || ('local' in slot && isSame(slot.local, slot.base))) return false;
      const others = 'local' in slot ? returning : [...returning, ...mine];
      return others.some((entry) => isLoose(slot, entry));
    });
    const isClash = (a, b) => !hasId(a) && !hasId(b) && keyOf(a) && keyOf(a) === keyOf(b) && !isSame(a, b);
    return isUnclear || mine.some((a) => returning.some((b) => isClash(a, b)));
  }

  function mergeLists(base, local, remote, report, path, isUndo) {
    // One slot per entry, whatever side it is on.
    const slots = base.map((entry) => ({ base: entry, isKnown: true }));
    const place = (list, side) => {
      const at = pair(base, list);
      return list.map((entry, i) => {
        const slot = at[i] < 0 ? {} : slots[at[i]];
        slot[side] = entry;
        return slot;
      });
    };
    const theirs = place(remote, 'remote');
    let ours = place(local, 'local');

    if (isUndo && isMixedUp(ours, theirs, slots)) {
      report({ kind: 'both', path });
      return local;
    }

    // Entries both sides added. The same ID can be two different things: both are kept.
    const [mine, added] = [ours, theirs].map((side) => side.filter((slot) => !slot.isKnown));
    pair(added.map((slot) => slot.remote), mine.map((slot) => slot.local)).forEach((at, i) => {
      if (at < 0) return;
      const [slot, other] = [mine[i], added[at]];
      const isOne = isSame(slot.local, other.remote) || (hasId(slot.local) && nameOf(slot.local) === nameOf(other.remote));
      if (isOne) {
        other.local = slot.local;
        ours = ours.map((one) => (one === slot ? other : one));
      } else if (hasId(slot.local)) {
        const used = new Set([...local, ...remote].filter(hasId).map(({ id }) => String(id)));
        let n = 2;
        while (used.has(`${slot.local.id}-${n}`)) n += 1;
        // Review and its ledger know a project of the draft by its ID, so an undo renames the other.
        const [owner, side] = isUndo ? [other, 'remote'] : [slot, 'local'];
        owner[side] = { ...owner[side], id: `${slot.local.id}-${n}` };
      }
    });

    const isShared = (slot) => slot.isKnown && 'local' in slot && 'remote' in slot;
    const isReordered = (kept) => kept.some((slot, i) => i && slots.indexOf(slot) < slots.indexOf(kept[i - 1]));
    const [kept, there] = [ours, theirs].map((side) => side.filter(isShared));
    const wasReordered = isReordered(kept);
    if (isUndo && wasReordered && isReordered(there) && kept.some((slot, i) => slot !== there[i])) report({ kind: 'both', path });
    const order = wasReordered ? joinOrder(ours, theirs) : joinOrder(theirs, ours);

    return order.flatMap((slot) => {
      const { base: old, isKnown } = slot;
      if ('local' in slot && 'remote' in slot) {
        return [mergeDraftEdits(old, slot.local, slot.remote, report, [...path, nameOf(slot.local)], isUndo)];
      }
      const entry = 'local' in slot ? slot.local : slot.remote;
      if (!isKnown) return [entry];
      // Removed on the other side. That holds, but an edit is never dropped without a word.
      if (isSame(entry, old)) return [];
      if (!hasId(entry) && !isUndo) return [entry];
      report({ kind: 'local' in slot ? 'removed-there' : 'removed-here', path, name: nameOf(entry) });
      return isUndo && 'local' in slot ? [entry] : [];
    });
  }

  /* ---------- whole drafts ---------- */

  // `base` is the draft both sides started from. Where both changed the same value, `local`
  // wins, as it is what the owner typed last. `report` hears of each such case:
  // { kind: 'both' | 'removed-there' | 'removed-here', path, name }.
  // `isUndo` is for taking a change back: `base` is the draft after it, `remote` the one before
  // it and `local` the one now. Whatever was changed since then stays as it is in `local`, and
  // so does a whole list whose entries cannot be told apart.
  function mergeDraftEdits(base, local, remote, report = () => {}, path = [], isUndo = false) {
    if (isSame(local, base)) return remote;
    if (isSame(remote, base) || isSame(local, remote)) return local;
    if (isPlain(local) && isPlain(remote)) {
      const from = isPlain(base) ? base : {};
      const keys = [...new Set([...Object.keys(remote), ...Object.keys(local)])];
      return Object.fromEntries(keys
        .map((key) => [key, mergeDraftEdits(from[key], local[key], remote[key], report, [...path, key], isUndo)])
        .filter(([, value]) => value !== undefined));
    }
    if (Array.isArray(local) && Array.isArray(remote)) {
      return mergeLists(Array.isArray(base) ? base : [], local, remote, report, path, isUndo);
    }
    report({ kind: 'both', path });
    return local;
  }

  const api = { isSame, mergeDraftEdits };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.DRAFT_MERGE = api;
})();
