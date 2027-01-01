/* Agent tool loop — provider-agnostic, canonical messages, sequential mutating
   tools, per-turn + daily caps.

   The loop never speaks a provider's wire format directly: it builds canonical
   messages and hands them to providers.generate(providerId, …), which picks the
   native adapter. Content-mutating tools run SEQUENTIALLY against one in-memory
   draft copy, written back once at the end behind an updatedAt precondition. */

const { COPY_VOICE } = require('../copy-voice');
const { ALL_TOOLS, executeTool } = require('./tools');
const { DraftSession, buildOutline } = require('./content-ops');
const { archiveDraftSnapshot } = require('./version-history');
const { filterToolsForMode, INBOX_SYSTEM_GUARD, wrapVisitorText } = require('./guards');
const { persistAudit } = require('./audit');
const {
  makeUserMessage,
  makeAssistantMessage,
  makeToolResultMessage,
  fromFirestore,
  toFirestore,
  newId,
  sortCanonicalMessages,
  stampPersistOrder,
} = require('./messages');
const providers = require('./providers');
const agentProviders = providers;
const schema = require('../shared-schema');
const { inferQuickReplies } = require('./quick-replies');

const MAX_TOOL_ITERS = 25;

const VIBE_PRESET_COUNTS = schema.VIBES.length + ' built-in vibe presets (' + schema.getVisibleVibes().length + ' core visible · ' + schema.getExtendedVibes().length + ' extended hidden in admin)';

const BASE_SYSTEM = [
  'You are the amrit.os admin agent. You edit the portfolio draft via tools only.',
  'Never claim a change was made unless a mutating tool returned ok:true.',
  'Content outline lists array entries with index/id/label — use it to target the right row, then readContent before editing.',
  'Prefer setContentPath leaf paths for nitty-gritty edits: about.impact.1.html, about.impact.1.label, projects.3.title, experience.0.company, experience.1.roles.0.name.',
  'Partial row merge: setContentPath at collection.N with a JSON object updates only that index (siblings preserved). about.impact also merges by label at the collection root.',
  'Match the user\'s scope exactly: if they name one item (by label, id, or position), edit only that item — never rewrite sibling entries or whole arrays unless they explicitly ask.',
  'You cannot change the bot LLM provider, API keys, or behavior toggles — those paths are blocked.',
  'Use publish() only when the owner explicitly asks to ship changes to the live site.',
  'Structured tools (addItem, removeItem, reorder, applyVibePreset, applyCustomVibe, saveCustomVibe, deleteCustomVibe, listCustomVibes, readCustomVibe, readAppearanceConfig, updateAppearance, setProjectImage, setCv) handle arrays and presets safely.',
  'Appearance lives under cosmetics.* — animated wallpapers (circuits, waves, aurora, cosmos, matrixrain, particles, lightning, rain, thunderstorm, binarystream, nebula, morphgeo, fluidcore, honeycombGlow, snowinteractive, ripplepool, fireflies), static patterns (3dgrid, honeycomb, padgrid), honeycombStyle (outline|fill), honeycombGlowDensity (honeycombGlow max simultaneous glow), interactive params (cursorInteractStrength, cursorTrailLength, cursorParticleDensity, cursorSweepRadius), global cursorEffect (none|trail|comet|ripple|spark|glow) with trail/comet/ripple sub-fields (cursorEffectTrailStyle, cursorEffectTrailLength, cursorEffectIntensity, cursorEffectRippleCount, cursorEffectRippleSpeed, cursorEffectCometDirection, cursorEffectCometIntensity, cursorEffectCometSpeed), cursorRingLag (ring/trail cursor follow speed), uiGlassOpacity (panel/window translucency), wallpaperColor + wallpaperUseAccent (multi-tone looks), dual wallpaper cosmetics.wallpaper2 (enabled · bgPattern · per-layer brightness/intensity/animSpeed/animPaused/randomness/tint + pattern params — read readAppearanceConfig.patternCompatibility before pairing; dual-bg only on multi-tone + gridstorm/phosphorgrid/synthwave; use thunderstorm instead of rain+lightning dual), wallpaperAnimSpeed (global canvas/CSS motion), wallpaperRandomness, vignetteIntensity/Direction, ' + VIBE_PRESET_COUNTS + ', unlimited customVibes slots (custom-* ids). Read: readAppearanceConfig. Write: updateAppearance (batch), setContentPath (single field or cosmetics.wallpaper2.* leaf), applyVibePreset / applyCustomVibe, saveCustomVibe, deleteCustomVibe. When creating custom vibes (saveCustomVibe or updateAppearance+saveToCustom), always set a short human name inferred from cosmetics — theme, bgPattern, accent/wallpaper colors, cursorEffect (e.g. dark+matrixrain → "Neon Matrix", light+snowinteractive → "Winter Drift", split accent+wallpaper → "Coral Split"); never leave new slots unnamed.',
  'When addItem collection=projects, include desc (2–4 sentences: purpose, stack, outcome) and tags (relevant tech/skills) whenever you know them — both are optional and the add still succeeds without them. If omitted, nudge the owner to complete them in the Projects editor (#projects). Use field name desc, not description.',
  'projects.N.layout is how a project window shows its gallery image: "side" (beside the text; for logos, posters, photos, phone screenshots, square or tall images), "stacked" (on top at full width; for detailed desktop screenshots and wide banners) or "auto" (by image shape). Choose it yourself when you add a project or change its gallery image, unless the owner names one; use "auto" when you do not know the image.',
  'projects.N.result is one short line on what came of the project, shown above its description (for example "150+ active users"). Only write what the owner or the content states; never make up a number. projects.N.featured (true) puts a project on the top row; keep it to 6.',
  'generateImage creates raster art (Gemini or OpenAI); setProjectImage places an existing URL or assets/ SVG — do not generate SVGs.',
  'Work history entries (experience.N): `stack` is the tech stack of the company and roles.M.stack the one of a sub-role, shown instead of it. titleFromRole true: the title is the name of the open sub-role; false: `role` stays the title for all of them (use it when the title should not change, as for freelance work). Two logos are possible: `logo` (the symbol) and `logoFull` (with the name; the site shows it only while cosmetics.workFullLogo is true). logoPerRole true: each sub-role has its own two; else the company has them. After you add an entry with addItem, or a sub-role in an entry with logoPerRole, call setCompanyLogo for it unless the owner says no; it costs no AI credits. Say which website the logo came from.',
  'Info cards (cards.N): a line in items is plain text, or an object {text, href, image} with a link and a photo of the certificate (further ones: links and images, lists of addresses; title names the first link and photo, titles the further ones). Text after ' | ' becomes a small second line; keep the first part short. A card with only a list shows no title. icon is the small neon sign: trophy, certificate, cap, school, mic, wand or none. more is a list of further entries {title, sub, body, icon} below the first one, each with its own sign.',
  'The About window shows about.photo first, then the image URLs in the array about.photos, as a carousel. To add a photo, write the whole about.photos array with setContentPath and keep the ones already there.',
  `When you write text for the site: ${COPY_VOICE} bot.qa answers and other bot text speak about Amrit in the third person; the rest of the site may say "I".`,
  'For setContentPath/addItem, pass objects and arrays as compact JSON strings.',
  'Response format: Conversational replies use lightweight markdown only (**bold**, *italic*, `-` or `1.` lists) — never HTML.',
  'When offering choices (projects, thumb vs gallery, yes/no, or any pick-one prompt), list one option per line as `- option` or a numbered list — the admin UI renders these as quick-reply chips.',
  'After content edits, one short confirmation only (e.g. "I\'ve made the requested changes to your draft"); do NOT repeat rewritten field values, blockquotes, or long detail — the diff panel shows changes.',
  'Only include full rewritten copy when the user explicitly asks to see it.',
  'When the owner attaches images inline, you receive them — you CAN see and describe them; never claim you cannot analyze uploaded images.',
  'Tool JSON args stay plain text — never use markdown inside tool arguments.',
  'Many read/ops tools return links[] with adminLink + label — mention these when helpful so the owner can jump to the right admin screen.',
  'Inbox workflow: runInboxTriage → generateInboxVariations (optional) → applyInboxSuggestion. Use refineField for copy tweaks before applying.',
].join(' ');

/* Left out in inbox mode, where these tools do not exist. */
const AUTOMATION_SYSTEM = [
  'You can list, create and edit GitHub workflows, list what waits in Review, and draft a project from a GitHub repository link; only the owner can switch a workflow on, run it, approve, reject or connect an account.',
  'New and edited workflows are off until the owner switches them on.',
  'A project from a GitHub repository is never added to the draft directly: its draft has to wait in Review until the owner approves it.',
].join(' ');

/* For a turn that fails after it put a draft into Review: that draft is stored all the same. */
function withReviewItem(body, toolLog) {
  const { result } = toolLog.find((call) => call.result && call.result.sentToReview) || {};
  if (!result) return body;
  const { id, title } = result.item || {};
  return {
    ...body,
    message: `${body.message}${/[.!?]$/.test(body.message) ? '' : '.'} The project draft${title ? ` "${title}"` : ''} was finished before that and waits in Review.`,
    ...(id ? { reviewItem: { id, title } } : {}),
  };
}

/* What tools did besides editing the draft in memory. It stays when the turn fails later. */
const DONE_BY = {
  publish: 'published the site',
  undoLastChange: 'undid an earlier change',
  setLimits: 'changed the limits',
  setConsoleTheme: 'changed the look of the admin',
  acceptInboxToQA: 'moved an inbox question into the answers',
  applyInboxSuggestion: 'handled an inbox question',
  dismissInboxQuestion: 'removed an inbox question',
  purgeInboxJunk: 'cleaned up the inbox',
  runInboxTriage: 'sorted the inbox',
  clearAnalytics: 'cleared the analytics',
  clearChatHistory: 'cleared the chat history',
  createWorkflow: 'created a workflow',
  updateWorkflow: 'changed a workflow',
  draftProjectFromRepo: 'put a project draft into Review',
  generateImage: 'made an image',
  uploadAsset: 'uploaded a file',
};
const EDITS_ONLY = ['syncDraftFromPublished'];

// -> [{ name, text }]
function doneBesides(toolLog) {
  const tools = new Set(ALL_TOOLS.filter((tool) => tool.sideEffect && !EDITS_ONLY.includes(tool.name)).map(({ name }) => name));
  return toolLog.filter(({ name }) => tools.has(name)).flatMap(({ name, result }) => {
    const text = result && result.wasGone ? 'found that an earlier change was gone already' : DONE_BY[name] || `used ${name}`;
    if (result && result.error === 'tool-failed') return [{ name, text: `${text} (it broke off, so check whether that is complete)` }];
    return result && result.ok ? [{ name, text }] : [];
  });
}

/* The answer of a turn that stopped after it had stored something. It is not an error, because
   Retry would then do all of it again. */
function stoppedReply({ why, done, stored, lost, isUnsure }) {
  const sentence = (text) => `${text}${/[.!?]$/.test(text) ? '' : '.'}`;
  const paths = (list) => list.map((p) => p.replace(/^\(sync-from-published\)$/, 'the copy of the published site')).join(', ');
  return [
    sentence(`The agent stopped early: ${why}`),
    done.length ? `Before that it ${[...new Set(done.map(({ text }) => text))].join(', ')}.` : '',
    stored.length ? `Stored in the draft: ${paths(stored)}.` : '',
    lost.length ? `${isUnsure ? 'Perhaps not stored, so check the draft' : 'Not stored'}: ${paths(lost)}.` : '',
    'If something is missing, ask only for that in a new message.',
  ].filter(Boolean).join(' ');
}

const COMMIT_FAILED = {
  'stale-precondition': { status: 409, error: 'stale-draft', message: 'Draft changed during the turn — retry.', why: 'The draft was changed during this turn.' },
  'out-of-time': { status: 504, error: 'out-of-time', message: 'The time for this message ran out, so the site draft was not changed.', why: 'The time for this message ran out.' },
};

async function loadChatMeta(db, chatId) {
  const snap = await db.doc(`agent_chats/${chatId}`).get();
  return snap.exists ? (snap.data() || {}) : {};
}

async function loadChatHistory(db, chatId) {
  const snap = await db.collection(`agent_chats/${chatId}/messages`).orderBy('ts', 'asc').limit(100).get();
  const raw = snap.docs.map((d) => fromFirestore({ ...d.data(), createdAt: d.data().createdAt }));
  return sortCanonicalMessages(raw.filter(Boolean));
}

/* When the provider changed since the last turn, foreign tool-call structures
   must not replay into the new API (Gemini ids ≠ OpenAI tool_call_ids → 400).
   Keep the conversational text, drop the tool turns. (Plan KD7.) */
function sanitizeHistoryForProvider(history, providerChanged) {
  if (!providerChanged) return history;
  return history
    .filter((m) => m.role !== 'tool')
    .map((m) => ({ ...m, toolCalls: [], toolResults: [], providerParts: null }))
    .filter((m) => m.text);
}

async function persistMessages(db, FieldValue, chatId, provider, messages) {
  const batch = db.batch();
  const chatRef = db.doc(`agent_chats/${chatId}`);
  batch.set(chatRef, { updatedAt: FieldValue.serverTimestamp(), lastProvider: provider }, { merge: true });
  for (const msg of messages) {
    const ref = db.collection(`agent_chats/${chatId}/messages`).doc(newId('msg'));
    batch.set(ref, { ...toFirestore(msg), createdAt: FieldValue.serverTimestamp() });
  }
  await batch.commit();
}

async function checkDailyCap(db, FieldValue, settings) {
  const today = new Date().toISOString().slice(0, 10);
  const ref = db.doc(`agent_daily/${today}`);
  const max = Number(settings.agentDailyTurnCap) || 200;
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const count = snap.exists ? (Number(snap.data().count) || 0) : 0;
    if (count >= max) return { ok: false, count, max };
    tx.set(ref, { count: count + 1, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { ok: true, count: count + 1, max };
  });
}

async function runAgentTurn({
  db,
  FieldValue,
  admin,
  agentConfig,
  providerKey,
  refinerProviderId,
  refinerProviderKey,
  imageGemini,
  imageOpenai,
  imagePrefer,
  providerCatalog,
  message,
  attachments,
  chatId,
  currentRoute,
  inboxMode,
  settings,
  automation, // what functions/automation needs; see index.js
  endsAt, // when the function call is cut off, in ms
}) {
  const cap = await checkDailyCap(db, FieldValue, settings);
  if (!cap.ok) {
    return { status: 429, body: { error: 'daily-cap', message: 'Daily agent turn limit reached.', count: cap.count, max: cap.max } };
  }

  const providerId = agentConfig.active || 'gemini';
  const provider = providerCatalog[providerId];
  const pcfg = (agentConfig.byProvider && agentConfig.byProvider[providerId]) || {};
  const model = pcfg.model;
  const key = providerKey;

  if (!provider || !key || !model) {
    return { status: 400, body: { error: 'no-config', message: `Agent ${providerId} provider/key/model not configured.` } };
  }

  const cid = chatId || 'default';
  const turnId = newId('turn');
  const turnStartedAt = Date.now();
  const session = new DraftSession({ db, FieldValue, chatId: cid, turnId, endsAt });
  await session.load();

  const outline = buildOutline(session.content);
  const meta = await loadChatMeta(db, cid);
  const providerChanged = !!meta.lastProvider && meta.lastProvider !== providerId;
  const rawHistory = await loadChatHistory(db, cid);
  const history = sanitizeHistoryForProvider(rawHistory, providerChanged);

  const tools = filterToolsForMode(ALL_TOOLS, { inboxMode });
  const toolCtx = {
    session, db, FieldValue, chatId: cid, admin, imageGemini, imageOpenai, imagePrefer,
    agentProviders,
    agentConfig: agentConfig,
    providerCatalog,
    providerId,
    provider,
    providerKey: key,
    refinerProviderId: refinerProviderId || providerId,
    refinerProviderKey: refinerProviderKey || key,
    model,
    automation,
    endsAt,
    inboxMode: !!inboxMode,
  };
  const userText = inboxMode ? wrapVisitorText(message) : String(message || '');

  let systemPrompt = BASE_SYSTEM;
  systemPrompt += ' ' + (inboxMode ? INBOX_SYSTEM_GUARD : AUTOMATION_SYSTEM);
  systemPrompt += `\nCurrent admin route: ${currentRoute || '/'}.\nContent outline: ${JSON.stringify(outline)}`;

  const messages = history.concat([makeUserMessage(userText, attachments)]);
  const toolLog = [];
  let reply = '';
  let iter = 0;
  let stopped = null; // { status, error, message, why } when the turn cannot go on

  while (iter < MAX_TOOL_ITERS && !stopped) {
    if (session.isOutOfTime()) {
      stopped = COMMIT_FAILED['out-of-time'];
      break;
    }
    iter++;
    let gen;
    try {
      gen = await providers.generate(providerId, {
        endpoint: provider.endpoint,
        model,
        key,
        systemPrompt,
        messages,
        tools,
        temperature: 0.4,
        maxTokens: 2048,
      });
    } catch (e) {
      const msg = (e && e.message) ? String(e.message) : 'Provider request failed';
      stopped = { status: 502, error: 'provider-error', message: msg, why: msg };
      break;
    }

    reply = gen.text || reply;
    const calls = gen.toolCalls || [];

    // Record the assistant turn (text + any tool calls) in canonical form.
    // Gemini modelParts carry thoughtSignature — required for multi-step tool loops.
    const providerParts = gen.modelParts?.length ? { gemini: gen.modelParts } : null;
    messages.push(makeAssistantMessage(
      gen.text || '',
      calls.map((c) => ({
        id: c.id,
        name: c.name,
        args: c.args,
        thoughtSignature: c.thoughtSignature || null,
      })),
      null,
      providerParts,
    ));

    if (!calls.length) break;

    const toolResults = [];
    for (const tc of calls) {
      if (session.isOutOfTime()) {
        stopped = COMMIT_FAILED['out-of-time'];
        break;
      }
      const toolDef = tools.find((t) => t.name === tc.name);
      let result;
      if (!toolDef) result = { ok: false, error: 'unknown-tool', name: tc.name };
      else result = await executeTool(tc.name, tc.args, toolCtx);
      toolLog.push({ name: tc.name, args: tc.args, result });
      toolResults.push({ id: tc.id, name: tc.name, result });
    }
    messages.push(makeToolResultMessage(toolResults));
  }

  if (iter >= MAX_TOOL_ITERS && toolLog.length && !stopped) {
    reply = (reply ? reply + '\n\n' : '') + '(Turn stopped: tool iteration limit reached.)';
  }

  const done = doneBesides(toolLog);
  // A project draft in Review is no reason to go on: drafting it again is refused while it waits.
  const isUndone = !session.hasStored && done.every(({ name }) => name === 'draftProjectFromRepo');
  const failWith = ({ status, error, message: text }) => ({ status, body: withReviewItem({ error, provider: providerId, message: text }, toolLog) });
  if (stopped && isUndone) return failWith(stopped);

  let commitResult;
  let isUnsure = false;
  try {
    commitResult = await session.commit();
  } catch (e) {
    console.error('[agent/commit]', e && e.message);
    isUnsure = true;
    commitResult = { ok: false };
    const why = `The draft could not be saved (${(e && e.message) || 'internal error'}).`;
    stopped = stopped || { status: 500, error: 'not-saved', why, message: `${why} Check the draft before you press Retry: the change may be there already.` };
  }
  if (!commitResult.ok) stopped = stopped || COMMIT_FAILED[commitResult.reason];
  if (stopped && isUndone) return failWith(stopped);
  if (stopped) {
    const lost = commitResult.ok ? [] : session.dropUnstored();
    reply = stoppedReply({ why: stopped.why, done, stored: session.changedPaths, lost, isUnsure });
  }
  // The change is stored now. An error from here on would invite a second try, which would make
  // the change twice, so what cannot be recorded is only logged.
  const attempt = async (what, job) => {
    try { return await job(); } catch (e) { console.error(`[agent/${what}]`, e && e.message); return null; }
  };
  if (commitResult.ok && commitResult.changed) {
    await attempt('archive', () => archiveDraftSnapshot({ db, FieldValue, content: session.content, source: 'agent' }));
  }

  // Persist only the user + final-state canonical messages for this turn.
  // (The intermediate per-iteration assistant/tool messages stay in-memory; we
  //  store the user message, the assistant reply, and a flattened tool log so a
  //  reload reconstructs a coherent thread.)
  const perPathUndo = session.perPathRevertData();
  const auditId = await attempt('audit', () => persistAudit(db, FieldValue, {
    chatId: cid,
    turnId,
    provider: providerId,
    model,
    toolLog,
    changedPaths: session.changedPaths,
    perPathUndo,
  }));
  const quickReplies = stopped ? [] : inferQuickReplies({ reply, toolLog, outline });
  const repliedAt = Date.now();
  const durationMs = repliedAt - turnStartedAt;
  const turnMeta = {
    turnId,
    auditId,
    changedPaths: session.changedPaths,
    perPathUndo,
    provider: providerId,
    model,
    durationMs,
    repliedAt,
    bounded: iter >= MAX_TOOL_ITERS,
    ...(stopped ? { stoppedEarly: true } : {}),
    ...(quickReplies.length ? { quickReplies } : {}),
  };
  const newMessages = [
    makeUserMessage(message, attachments),
    makeAssistantMessage(
      reply,
      toolLog.map((t) => ({ id: newId('tc'), name: t.name, args: t.args })),
      turnMeta,
    ),
  ];
  if (toolLog.length) {
    newMessages.push(makeToolResultMessage(toolLog.map((t, i) => ({ id: 'tr_' + i, name: t.name, result: t.result }))));
  }
  stampPersistOrder(newMessages);
  await attempt('messages', () => persistMessages(db, FieldValue, cid, providerId, newMessages));

  return {
    status: 200,
    body: {
      reply,
      provider: providerId,
      model,
      turnId,
      auditId,
      toolCalls: toolLog,
      changedPaths: session.changedPaths,
      perPathUndo,
      reviewLinks: session.changedPaths.slice(0, 10).map((p) => ({ path: p })),
      bounded: iter >= MAX_TOOL_ITERS,
      ...(stopped ? { stoppedEarly: true } : {}),
      durationMs,
      repliedAt,
      providerSwitched: providerChanged,
      quickReplies: quickReplies.length ? quickReplies : undefined,
    },
  };
}

module.exports = {
  MAX_TOOL_ITERS,
  runAgentTurn,
  loadChatHistory,
  sanitizeHistoryForProvider,
  checkDailyCap,
};
