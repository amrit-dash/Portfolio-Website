/* Undo and redo for everything that is edited in the draft.
   Plain script: the browser gets window.EDIT_HISTORY, tests use require(). */
'use strict';

(function () {
  const { isSame, mergeDraftEdits } = typeof module !== 'undefined' && module.exports ? require('./draft-merge.js') : window.DRAFT_MERGE;
  const LIMIT = 100;
  const PAUSE_MS = 800; // typing goes on in one step until a pause this long

  const isPlain = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const nameOf = (entry) => (isPlain(entry) ? String(entry.title || entry.company || entry.name || entry.label || '') : '');

  /* The one place where two drafts differ: as deep as a single difference goes.
     -> { path, name, id, from, to }, `name` and `id` of the list entry it is in, or null */
  function findChange(before, after) {
    const step = { path: [], name: '', id: null, from: before, to: after };
    if (isSame(before, after)) return null;
    for (;;) {
      const { from, to } = step;
      const isList = Array.isArray(from) && Array.isArray(to) && from.length === to.length;
      if (!isList && !(isPlain(from) && isPlain(to))) return step;
      const keys = isList ? [...from.keys()] : [...new Set([...Object.keys(from), ...Object.keys(to)])];
      const changed = keys.filter((key) => from[key] !== to[key] && !isSame(from[key], to[key]));
      if (changed.length !== 1) return step;
      step.path.push(changed[0]);
      step.from = from[changed[0]];
      step.to = to[changed[0]];
      if (isList && step.path.length === 2) Object.assign(step, { name: nameOf(step.to), id: (step.to && step.to.id) || null });
    }
  }

  const isText = (value) => value == null || ['string', 'number'].includes(typeof value);
  // API keys stay out of it: the bot has its own copy of them, which an undo here would not reach.
  const isSecret = ({ path }) => path[0] === 'bot' && path[1] === 'providers';

  /* A step holds the whole draft before and after it. Drafts share what did not change, so that
     costs little, and it lets a step be taken back after something else changed meanwhile. */
  function createHistory() {
    let past = [];
    let future = [];

    // `place` is the page of the edit. `isSameEvent`: it belongs to the edit just before it.
    // `isAlone`: always a step of its own, such as a discard.
    function record(before, after, { place = '', now = Date.now(), isSameEvent = false, isAlone = false } = {}) {
      const change = findChange(before, after);
      if (!change || isSecret(change)) return;
      future = [];
      const last = past[past.length - 1];
      const isTyping = last && last.change && now - last.at < PAUSE_MS && isText(change.from) && isText(change.to)
        && last.change.path.join('\n') === change.path.join('\n') && last.after === before;
      if (last && !isAlone && last.after === before && (isSameEvent || isTyping)) {
        const whole = findChange(last.before, after);
        past = whole ? [...past.slice(0, -1), { ...last, after, at: now, change: whole }] : past.slice(0, -1);
        return;
      }
      past = [...past, { before, after, place, at: now, change }].slice(-LIMIT);
    }

    // What was changed elsewhere since stays. -> { content, step }, `content` null when nothing was left to change
    function move(from, to, current, [was, next]) {
      const step = from[from.length - 1];
      if (!step) return null;
      const content = current === step[was] ? step[next] : mergeDraftEdits(step[was], current, step[next], () => {}, [], true);
      const isMoved = !isSame(content, current);
      return { from: from.slice(0, -1), to: isMoved ? [...to, { ...step, at: 0 }] : to, result: { step, content: isMoved ? content : null } };
    }
    function undo(current) {
      const moved = move(past, future, current, ['after', 'before']);
      if (moved) [past, future] = [moved.from, moved.to];
      return moved && moved.result;
    }
    function redo(current) {
      const moved = move(future, past, current, ['before', 'after']);
      if (moved) [future, past] = [moved.from, moved.to];
      return moved && moved.result;
    }

    return { record, undo, redo, next: () => ({ undo: past[past.length - 1] || null, redo: future[future.length - 1] || null }) };
  }

  const api = { createHistory, findChange };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.EDIT_HISTORY = api;
})();
