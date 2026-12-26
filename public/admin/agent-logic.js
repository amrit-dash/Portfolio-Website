/* What the agent chat works out without React or Firebase.
   Plain script: the browser gets window.AGENT_LOGIC, tests use require(). */
'use strict';

(function () {
  // The server runs a message once per ID. The same ID gets the answer of the first turn; a new
  // one runs the message again, which is right only once that turn is over. The server says so
  // with `isFinal`. Any other error is about the request, and the turn may still be running.
  const requestIdForRetry = (lastId, isFinal, makeId) => (lastId && !isFinal ? lastId : makeId());

  /* ---------- messages ---------- */

  function answerToMessage(res) {
    return {
      role: 'assistant',
      pending: false,
      text: (res && res.reply) || '(no reply)',
      toolCalls: (res && res.toolCalls) || [],
      changedPaths: (res && res.changedPaths) || [],
      perPathUndo: (res && res.perPathUndo) || [],
      turnId: res && res.turnId,
      provider: res && res.provider,
      model: res && res.model,
      durationMs: res && res.durationMs,
      repliedAt: res && res.repliedAt,
      bounded: res && res.bounded,
      stoppedEarly: res && res.stoppedEarly,
      quickReplies: (res && res.quickReplies) || undefined,
      ts: Date.now(),
      error: undefined,
      isFinal: undefined,
    };
  }

  /* Flatten server turnMeta + local undo/revert state onto a UI message. */
  function applyTurnMeta(msg, cache) {
    if (!msg || msg.role !== 'assistant') return msg;
    const tm = msg.turnMeta || (msg.turnId && cache && cache[msg.turnId]) || null;
    if (!tm) return msg;
    const cached = (msg.turnId && cache && cache[msg.turnId]) || {};
    const out = {
      ...msg,
      turnId: tm.turnId || msg.turnId,
      auditId: tm.auditId || msg.auditId,
      changedPaths: tm.changedPaths || msg.changedPaths || [],
      perPathUndo: tm.perPathUndo || msg.perPathUndo || [],
      provider: tm.provider || msg.provider,
      model: tm.model || msg.model,
      durationMs: tm.durationMs != null ? tm.durationMs : msg.durationMs,
      repliedAt: tm.repliedAt != null ? tm.repliedAt : msg.repliedAt,
      bounded: tm.bounded != null ? tm.bounded : msg.bounded,
      stoppedEarly: tm.stoppedEarly || msg.stoppedEarly,
      quickReplies: tm.quickReplies || msg.quickReplies,
      undone: cached.undone != null ? cached.undone : msg.undone,
      revertedPaths: cached.revertedPaths || msg.revertedPaths || {},
    };
    delete out.turnMeta;
    return out;
  }

  const lacksDetails = (m) => m.role === 'assistant' && !!(m.toolCalls && m.toolCalls.length) && !(m.turnMeta && m.turnMeta.turnId);

  /* Older turns were stored without their details; those are taken from the audit entries, in
     order. A turn that has its own ID never gets the one of another turn, or Undo there would
     take back the wrong change. */
  function addAudits(ui, audits) {
    const known = new Set(ui.map((m) => m.turnId).filter(Boolean));
    const free = audits.filter(({ turnId }) => !known.has(turnId));
    return ui.map((m) => {
      if (!lacksDetails(m) || !free.length) return m;
      const audit = free.shift();
      return {
        ...m,
        turnMeta: {
          turnId: audit.turnId,
          auditId: audit.id,
          changedPaths: audit.changedPaths || [],
          perPathUndo: audit.perPathUndo || [],
          provider: audit.provider,
          model: audit.model,
        },
      };
    });
  }

  /* Collapse long model echoes of rewritten copy when the diff panel carries the truth. What a
     turn that stopped early did and did not store is told only here, so that stays whole. */
  function bubbleText(msg) {
    const text = (msg.text || '').trim();
    const hasChanges = !!(msg.changedPaths && msg.changedPaths.length);
    if (!hasChanges || !text || msg.stoppedEarly) return text;
    if (text.length <= 160 && !text.includes('\n\n') && !/^>\s/m.test(text)) return text;
    const first = text.split('\n').map((l) => l.trim()).find(Boolean) || '';
    if (first.length <= 120 && !/^>\s/.test(first)) return first;
    return 'Changes applied to your draft — see the diff below.';
  }

  const api = { requestIdForRetry, answerToMessage, applyTurnMeta, lacksDetails, addAudits, bubbleText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.AGENT_LOGIC = api;
})();
