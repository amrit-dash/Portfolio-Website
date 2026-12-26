/* Server-side publish — mirrors client fsPublish (stripKeys → published, bot
   keys → config/llm). The agent's OWN keys live in config/agent and are never
   part of content, so publish never sees or touches them. */

const { deepClone } = require('./content-ops');
const { archiveDraftSnapshot, archivePublishedVersion } = require('./version-history');

function stripKeys(content) {
  const c = deepClone(content || {});
  try {
    const by = c.bot && c.bot.providers && c.bot.providers.byProvider;
    if (by && typeof by === 'object') {
      for (const id of Object.keys(by)) {
        if (id === '__proto__' || id === 'constructor' || id === 'prototype') continue;
        const item = Reflect.get(by, id);
        if (item && typeof item === 'object') item.apiKey = '';
      }
    }
  } catch (e) { /* no providers */ }
  return c;
}

function llmConfigOf(content) {
  const bot = (content && content.bot) || {};
  const prov = bot.providers || {};
  const beh = bot.behavior || {};
  return {
    active: prov.active || 'gemini',
    byProvider: prov.byProvider || {},
    systemPrompt: bot.systemPrompt || '',
    temperature: typeof beh.temperature === 'number' ? beh.temperature : 0.7,
    maxTokens: typeof beh.maxTokens === 'number' ? beh.maxTokens : 300,
  };
}

const REFUSED = {
  'stale-precondition': ['stale-draft', 'The draft was changed during this turn. Nothing was published. Ask again in a new message.'],
  'out-of-time': ['out-of-time', 'The time for this message ran out. Nothing was published. Ask again in a new message.'],
};

/* Stores the edits of the turn, so that they can be undone, and publishes the draft, in one
   transaction. When the draft was changed since the turn read it, neither happens. */
async function agentPublish({ db, FieldValue, session }) {
  const updatedAt = FieldValue.serverTimestamp();
  const saved = await session.commit((tx, content) => {
    tx.set(db.doc('config/llm'), { ...llmConfigOf(content), updatedAt });
    tx.set(db.doc('content/published'), { content: stripKeys(content), updatedAt });
  });
  if (!saved.ok) {
    const [error, message] = REFUSED[saved.reason];
    return { ok: false, error, message };
  }
  // The site is live now. Without an entry in the history it still is, so that is only logged.
  const { content } = session;
  for (const archive of [
    () => archiveDraftSnapshot({ db, FieldValue, content, source: 'publish' }),
    () => archivePublishedVersion({ db, FieldValue, content, source: 'agent' }),
  ]) await archive().catch((e) => console.error('[agent/publish] history', e && e.message));
  return { ok: true, published: true };
}

module.exports = { stripKeys, agentPublish };
