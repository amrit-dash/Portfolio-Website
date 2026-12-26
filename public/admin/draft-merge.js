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

  // -> Map of id to entry, or null when the list is not made of entries with an ID.
  // Two entries with the same ID are told apart by their position.
  function byId(list) {
    if (list == null) return new Map();
    if (!Array.isArray(list)) return null;
    const entries = new Map();
    for (const entry of list) {
      if (!isPlain(entry) || entry.id == null) return null;
      let key = String(entry.id);
      while (entries.has(key)) key += '#';
      entries.set(key, entry);
    }
    return entries;
  }

  // Puts what only `more` has next to the neighbour it has there.
  function joinOrder(order, more) {
    const joined = [...order];
    more.forEach((id, i) => {
      if (!joined.includes(id)) joined.splice(i ? joined.indexOf(more[i - 1]) + 1 : 0, 0, id);
    });
    return joined;
  }

  function mergeLists(base, local, remote) {
    const orderIn = (entries) => [...entries.keys()].filter((id) => base.has(id) && local.has(id));
    const wasReordered = !isSame(orderIn(local), orderIn(base));
    const [first, second] = wasReordered ? [local, remote] : [remote, local];
    return joinOrder([...first.keys()], [...second.keys()])
      // Missing on one side: it is new on the other, or it was removed.
      .filter((id) => (local.has(id) && remote.has(id)) || !base.has(id))
      .map((id) => (local.has(id) && remote.has(id) ? mergeDraftEdits(base.get(id), local.get(id), remote.get(id)) : local.get(id) || remote.get(id)));
  }

  // `base` is the draft both sides started from. Where both changed the same value,
  // `local` wins, because it is what the owner typed last.
  function mergeDraftEdits(base, local, remote) {
    if (isSame(local, base)) return remote;
    if (isSame(remote, base) || isSame(local, remote)) return local;
    if (isPlain(local) && isPlain(remote)) {
      const from = isPlain(base) ? base : {};
      const keys = [...new Set([...Object.keys(remote), ...Object.keys(local)])];
      return Object.fromEntries(keys
        .map((key) => [key, mergeDraftEdits(from[key], local[key], remote[key])])
        .filter(([, value]) => value !== undefined));
    }
    if (Array.isArray(local) && Array.isArray(remote)) {
      const lists = [base, local, remote].map(byId);
      if (lists.every(Boolean)) return mergeLists(...lists);
    }
    return local;
  }

  const api = { isSame, mergeDraftEdits };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.DRAFT_MERGE = api;
})();
