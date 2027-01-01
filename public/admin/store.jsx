/* global React */
/* =====================================================
   amrit.os ADMIN — CONTENT STORE
   -----------------------------------------------------
   Persistence layer for the dashboard. Today it is backed by
   localStorage; it is shaped so the swap to Firebase during the
   IDE migration is mechanical:

     localStorage 'amritos.draft'      →  Firestore  content/draft
     localStorage 'amritos.published'  →  Firestore  content/published
     localStorage 'amritos.preview'    →  (transient, live-preview only)
     uploaded image/PDF data-URLs      →  Firebase Storage  (store the
                                           download URL on the field instead)
     admin auth (see app.jsx)          →  Firebase Auth

   The DRAFT is what you edit. PUBLISH copies draft → published, which is
   the snapshot the live site reads (see data.jsx). This keeps work in
   progress off the live site until you choose to ship it.
   ===================================================== */

const LS = {
  draft:         'amritos.draft',
  published:     'amritos.published',
  preview:       'amritos.preview',
  analytics:     'amritos.analytics',
  draftUpdatedAt:'amritos.draftUpdatedAt',
};

/* Runtime vision probe + model catalogs — local cache with Firestore sync (config/agentMeta). */
const VISION_TEST_KEY = 'amritos.visionTest'; // legacy sessionStorage (migrated on read)
const LS_MODEL_CATALOG = 'amritos.modelCatalog';
const LS_VISION_SUPPORT = 'amritos.visionSupport';
const LS_CAPABILITIES_SUPPORT = 'amritos.capabilitiesSupport';
const CAPABILITY_KEYS = ['vision', 'url', 'search'];
const MAX_PUBLISHED_VERSIONS = 3;

function fsTsToIso(ts) {
  if (!ts) return null;
  if (typeof ts.toDate === 'function') return ts.toDate().toISOString();
  if (typeof ts.toMillis === 'function') return new Date(ts.toMillis()).toISOString();
  if (typeof ts.seconds === 'number') return new Date(ts.seconds * 1000).toISOString();
  if (typeof ts === 'string') return ts;
  if (typeof ts === 'number') return new Date(ts).toISOString();
  return null;
}

const fsTsToMs = (ts) => (ts && typeof ts.toMillis === 'function' ? ts.toMillis() : null);

/* ---------- Default content (seed) ----------
   Data-driven sections (expertise / experience / projects / socials) are
   seeded from the live site's data.jsx via window.PORTFOLIO_DATA so the
   dashboard always opens on the real, current content. Hero / about / cards /
   bot copy live in app.jsx today, so their defaults are mirrored here. */

/* All content defaults now live in /data.jsx as window.PORTFOLIO_DEFAULTS and
   the LLM provider catalog as window.LLM_PROVIDERS — one source of truth for
   both the admin and the live site. */
const PD = (typeof window !== 'undefined' && window.PORTFOLIO_DATA) || {};
const PORTFOLIO_DEFAULTS = (typeof window !== 'undefined' && window.PORTFOLIO_DEFAULTS) || {};
const LLM_PROVIDERS = (typeof window !== 'undefined' && window.LLM_PROVIDERS) || [];

/* JSON-clone with a replacer that drops anything non-serializable (DOM nodes,
   functions, React fibers, circular refs). Without this, a single accidental
   leak of an event/element into state would poison every subsequent setAt. */
function _safe(_k, v) {
  if (v == null) return v;
  if (typeof v === 'function') return undefined;
  if (typeof v === 'object') {
    if (typeof Node !== 'undefined' && v instanceof Node) return undefined;
    if (typeof Event !== 'undefined' && v instanceof Event) return undefined;
    if (typeof Window !== 'undefined' && v instanceof Window) return undefined;
  }
  return v;
}
const clone = (x) => {
  try { return JSON.parse(JSON.stringify(x, _safe)); }
  catch (e) { console.warn('[admin] clone failed, returning input unchanged', e); return x; }
};

/* Deep-merge stored drafts onto the current defaults so newly-added fields
   (e.g. a provider added in a later release) fall through to defaults instead
   of leaving an undefined intermediate node that the deep-set blows up on.
   Arrays and primitives are replaced wholesale by the override; plain objects
   are merged key-by-key. */
const isPlain = (v) => v && typeof v === 'object' && !Array.isArray(v);
function deepMerge(base, over) {
  if (!isPlain(over)) return over === undefined ? base : over;
  if (!isPlain(base)) return clone(over);
  const out = { ...base };
  for (const k of Object.keys(over)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    Reflect.set(out, k, deepMerge(Reflect.get(base, k), Reflect.get(over, k)));
  }
  return out;
}

/* buildDefaultContent: deep-copy the shared PORTFOLIO_DEFAULTS from data.jsx so
   the admin's draft is isolated from the live-site reference. */
function buildDefaultContent() {
  return clone(PORTFOLIO_DEFAULTS);
}
const DEFAULT_BOT = (PORTFOLIO_DEFAULTS && PORTFOLIO_DEFAULTS.bot) || { providers: { byProvider: {} } };

/* Normalize + merge a raw stored snapshot for compare/persist. */
function mergeContentSnapshot(raw) {
  if (!raw) return null;
  return normalizeContent(deepMerge(buildDefaultContent(), raw));
}
/* Canonical snapshot for draft↔published compare — keys stripped, defaults merged. */
function contentForCompare(content) {
  const snap = mergeContentSnapshot(content);
  if (!snap) return null;
  return Store.stripKeys(snap);
}
/* Stable JSON — sorted object keys so Firestore round-trips never false-diff on key order. */
function stableStringify(value) {
  return JSON.stringify(value, function (_k, v) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const out = {};
      for (const key of Object.keys(v).sort()) out[key] = v[key];
      return out;
    }
    return v;
  });
}
/* Recursively normalize nested objects for fingerprinting. Array order is preserved —
   projects, experience, expertise, and similar lists are visitor-visible by index. */
function stabilizeArrays(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    return node.map((item) => stabilizeArrays(item));
  }
  const out = {};
  for (const k of Object.keys(node)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    Reflect.set(out, k, stabilizeArrays(Reflect.get(node, k)));
  }
  return out;
}
/* Visitor-visible fingerprint — merged, normalized, apiKeys stripped. */
function contentFingerprint(content) {
  const snap = contentForCompare(content);
  if (!snap) return '{}';
  return stableStringify(stabilizeArrays(snap));
}
function draftMatchesPublished(draft, published) {
  if (!published) return false;
  return contentFingerprint(draft) === contentFingerprint(published);
}
/* Re-attach draft apiKeys onto a published/key-stripped base. */
function mergeDraftApiKeys(publishedBase, draftCur) {
  const next = clone(publishedBase);
  try {
    const curBy = draftCur && draftCur.bot && draftCur.bot.providers && draftCur.bot.providers.byProvider;
    const nextProv = next.bot && next.bot.providers;
    if (curBy && nextProv) {
      const by = { ...(nextProv.byProvider || {}) };
      for (const id of Object.keys(by)) {
        if (id === '__proto__' || id === 'constructor' || id === 'prototype') continue;
        const curP = Reflect.get(curBy, id);
        const nextP = Reflect.get(by, id) || {};
        Reflect.set(by, id, {
          ...nextP,
          apiKey: (curP && typeof curP.apiKey === 'string') ? curP.apiKey : '',
        });
      }
      nextProv.byProvider = by;
    }
  } catch (e) { /* keep published as-is */ }
  return mergeContentSnapshot(next);
}
/* Canonical published snapshot stored locally + compared against draft. */
function canonicalPublishedFromDraft(draft) {
  return mergeContentSnapshot(Store.stripKeys(mergeContentSnapshot(draft)));
}
/* Canonical JSON for echo de-dupe — always normalized + merged, never raw editor state. */
function contentStateJson(content) {
  const snap = mergeContentSnapshot(content);
  return snap ? stableStringify(snap) : '';
}

function normalizeContent(content) {
  if (!content || typeof content !== 'object') return content;
  const bot = content.bot;
  if (bot && bot.providers) {
    const by = bot.providers.byProvider = (bot.providers.byProvider && typeof bot.providers.byProvider === 'object') ? bot.providers.byProvider : {};
    for (const p of LLM_PROVIDERS) {
      if (!p || !p.id || p.id === '__proto__' || p.id === 'constructor' || p.id === 'prototype') continue;
      const cur = Reflect.get(by, p.id);
      const defProvider = DEFAULT_BOT.providers && DEFAULT_BOT.providers.byProvider ? Reflect.get(DEFAULT_BOT.providers.byProvider, p.id) : null;
      const fallbackModel = (defProvider || {}).model || (p.models && p.models[0]) || '';
      if (!cur || typeof cur !== 'object' || Array.isArray(cur)) {
        Reflect.set(by, p.id, { apiKey: typeof cur === 'string' ? cur : '', model: fallbackModel });
        continue;
      }
      Reflect.set(by, p.id, {
        apiKey: typeof cur.apiKey === 'string' ? cur.apiKey : '',
        model: typeof cur.model === 'string' && cur.model ? cur.model : fallbackModel,
      });
    }
    if (typeof bot.providers.active !== 'string' || !LLM_PROVIDERS.some((p) => p && p.id === bot.providers.active)) {
      bot.providers.active = (LLM_PROVIDERS[0] && LLM_PROVIDERS[0].id) || 'gemini';
    }
  }
  const cosmetics = content.cosmetics;
  if (cosmetics) {
    const normCos = window.SHARED_SCHEMA && window.SHARED_SCHEMA.normalizeCosmetics;
    const defCos = (PORTFOLIO_DEFAULTS && PORTFOLIO_DEFAULTS.cosmetics) || {};
    content.cosmetics = normCos ? normCos(cosmetics, defCos) : cosmetics;
  }
  // Heal impact-timeline — always an array of {id,label,html} (agent may write a
  // single object or numeric-key map instead of replacing the whole array).
  const about = content.about;
  if (about) {
    const coerce = (window.SHARED_SCHEMA && window.SHARED_SCHEMA.coerceImpactArray)
      || ((v, fb) => (Array.isArray(v) ? v : Array.isArray(fb) ? fb : []));
    const fallback = (PORTFOLIO_DEFAULTS.about && PORTFOLIO_DEFAULTS.about.impact) || [];
    about.impact = coerce(about.impact, fallback);
  }
  if (Array.isArray(content.experience)) {
    const coerceExp = window.SHARED_SCHEMA && window.SHARED_SCHEMA.coerceExperienceArray;
    if (coerceExp) content.experience = coerceExp(content.experience);
  }
  const normProject = window.SHARED_SCHEMA && window.SHARED_SCHEMA.normalizeProjectItem;
  if (normProject) {
    if (Array.isArray(content.projects)) {
      content.projects = content.projects.map((item, idx) => {
        const row = normProject(item);
        if (!row.id) row.id = 'proj_' + idx;
        return row;
      });
    }
    if (Array.isArray(content.cards)) {
      content.cards = content.cards.map((item, idx) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return { id: 'card_' + idx, title: '', desc: '' };
        const row = { ...item };
        if (!row.id) row.id = 'card_' + idx;
        return row;
      });
    }
  }
  return content;
}

/* ---------- Store ---------- */
const Store = {
  _draftAdopter: null,
  async adoptRemoteDraft(remote, opts) {
    if (remote && this._draftAdopter) this._draftAdopter(remote, opts);
  },
  read(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); }
    catch (e) { return null; }
  },
  write(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  },
  loadDraft() {
    const d = this.read(LS.draft);
    if (d) {
      const merged = normalizeContent(deepMerge(buildDefaultContent(), d));
      // Re-persist so any stale/corrupt draft on disk is healed (e.g. a bad
      // apiKey shape from an earlier build) rather than reloaded each time.
      this.write(LS.draft, merged);
      return merged;
    }
    const def = normalizeContent(buildDefaultContent());
    this.write(LS.draft, def);
    return def;
  },
  saveDraft(content) { this.write(LS.draft, content); },
  publish(content) {
    this.write(LS.published, content);
    this.clearPreview();
  },
  loadPublished() { return this.read(LS.published); },
  hasPublished() { return !!this.read(LS.published); },
  /* Prefer Firestore published when signed in — matches what the live site reads. */
  async loadPublishedSnapshot() {
    let pub = this.loadPublished();
    if (this.fsReady()) {
      try {
        const remote = await this.fsLoadPublishedDoc();
        if (remote && remote.content) {
          pub = remote.content;
          this.write(LS.published, remote.content);
          if (remote.publishedAt) this.write('amritos.publishedAt', remote.publishedAt);
        }
      } catch (e) { /* keep local fallback */ }
    }
    return mergeContentSnapshot(pub);
  },
  setPreview(content) { this.write(LS.preview, content); },
  clearPreview() { try { localStorage.removeItem(LS.preview); } catch (e) {} },
  resetDraft() { const def = buildDefaultContent(); this.write(LS.draft, def); return def; },

  /* analytics — aggregated live from the portfolio's event log
     (`amritos.events`, written by logEvent() in /app.jsx). Returns an empty
     skeleton when nothing has been recorded yet so the UI can say "no data"
     instead of pretending. */
  analytics() {
    let events = [];
    try { events = JSON.parse(localStorage.getItem('amritos.events') || '[]') || []; }
    catch (e) { events = []; }
    if (!Array.isArray(events)) events = [];

    const now = Date.now();
    const DAY = 86400000;
    const stat = { cvDownloads: 0, pageViews: 0, botChats: 0, projectOpens: 0 };
    const projectCounts = new Map();
    const history = new Array(14).fill(0);

    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      const t = Number(ev.at) || 0;
      const type = String(ev.type || '');
      if (type === 'view') {
        stat.pageViews++;
        const daysAgo = Math.floor((now - t) / DAY);
        if (daysAgo >= 0 && daysAgo < 14) history[13 - daysAgo]++;
      } else if (type === 'cv:download') stat.cvDownloads++;
      else if (type === 'bot:chat') stat.botChats++;
      else if (type === 'project:open') {
        stat.projectOpens++;
        const meta = ev.meta || {};
        const name = meta.title || meta.id || '(unknown)';
        projectCounts.set(name, (projectCounts.get(name) || 0) + 1);
      }
    }

    const topProjects = [...projectCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, opens]) => ({ name, opens }));

    const activity = events.slice(-12).reverse().map((ev) => {
      const type = String(ev.type || '');
      const meta = ev.meta || {};
      let what = type;
      if (type === 'view') what = 'Page view';
      else if (type === 'cv:download') what = 'CV downloaded' + (meta && (meta === 'dark' || meta === 'light' || meta.variant) ? ' (' + (meta.variant || meta) + ')' : '');
      else if (type === 'bot:chat') what = 'amrit-bot chat';
      else if (type === 'project:open') what = 'Opened project · ' + (meta.title || meta.id || '');
      return { when: fmtRelative(now - (Number(ev.at) || 0)), what, who: 'visitor' };
    });

    return { ...stat, history, topProjects, activity, totalEvents: events.length };
  },

  /* Clear the captured analytics log — used by the Overview "reset" affordance. */
  resetAnalytics() {
    try { localStorage.removeItem('amritos.events'); } catch (e) {}
  },

  /* ---------- Firestore sync (live, cross-device) ----------
     Available only when Firebase is loaded AND the owner is signed in (rules
     enforce owner-only writes). localStorage stays the offline cache + instant
     first paint; Firestore is the durable, cross-device source of truth. */
  fsReady() { return !!(window.fb && window.fb.db && window.fb.auth && window.fb.auth.currentUser); },

  /* ---------- Firestore analytics reads (owner-only) ---------- */
  fsStatsListen(cb) {
    if (!this.fsReady()) return null;
    return window.fb.db.doc('stats/global').onSnapshot((s) => cb(s.exists ? s.data() : {}), (e) => console.warn('[stats]', e && e.message));
  },
  // Visitors by number: the totals and the ones seen last.
  fsGuestsListen(n, cb) {
    if (!this.fsReady()) return () => {};
    const state = { totals: {}, rows: [] };
    const warn = (e) => console.warn('[guests]', e && e.message);
    const stops = [
      window.fb.db.doc('stats/guests').onSnapshot((s) => { state.totals = s.exists ? s.data() : {}; cb({ ...state }); }, warn),
      window.fb.db.collection('guests').orderBy('lastSeen', 'desc').limit(n)
        .onSnapshot((snap) => { state.rows = snap.docs.map((d) => d.data()); cb({ ...state }); }, warn),
    ];
    return () => stops.forEach((stop) => stop());
  },
  // Live head of the recent-events feed — capped at `n` docs so Overview + Analytics
  // stay current without subscribing to the full retention window.
  fsEventsListen(n, cb) {
    const size = n || 20;
    if (!this.fsReady()) return () => {};
    return window.fb.db.collection('events').orderBy('at', 'desc').limit(size)
      .onSnapshot((snap) => {
        const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        cb(rows, snap.docs.length ? snap.docs[snap.docs.length - 1] : null);
      }, (e) => console.warn('[events-live]', e && e.message));
  },
  // Live per-day buckets for the last `days` calendar dates (traffic + project bars).
  fsDailyListen(days, cb) {
    if (!this.fsReady()) return () => {};
    const ids = Store.dailyStatIds(days);
    if (!ids.length) return () => {};
    const FieldPath = window.firebase && window.firebase.firestore && window.firebase.firestore.FieldPath;
    if (!FieldPath) return () => {};
    return window.fb.db.collection('stats_daily').where(FieldPath.documentId(), 'in', ids)
      .onSnapshot((snap) => {
        const byId = {};
        snap.docs.forEach((d) => { byId[d.id] = { id: d.id, ...d.data() }; });
        cb(ids.map((id) => byId[id] || { id }));
      }, (e) => console.warn('[daily-live]', e && e.message));
  },
  dailyStatIds(days) {
    const ids = [];
    const now = new Date();
    for (let i = days - 1; i >= 0; i--) {
      const dt = new Date(now);
      dt.setDate(now.getDate() - i);
      ids.push(dt.toISOString().slice(0, 10));
    }
    return ids;
  },
  // Older pages of the feed (scroll-driven). The live head is fsEventsListen; this
  // only runs on explicit scroll so we never hold a 150-doc subscription.
  async fsEventsPage(after, n) {
    const size = n || 20;
    if (!this.fsReady()) return { rows: [], cursor: null, done: true };
    try {
      let q = window.fb.db.collection('events').orderBy('at', 'desc').limit(size);
      if (after) q = q.startAfter(after);
      const snap = await q.get();
      return {
        rows: snap.docs.map((d) => ({ id: d.id, ...d.data() })),
        cursor: snap.docs.length ? snap.docs[snap.docs.length - 1] : (after || null),
        done: snap.docs.length < size,
      };
    } catch (e) { console.warn('[events]', e && e.message); return { rows: [], cursor: after || null, done: true }; }
  },
  async fsDailyRange(days) {
    if (!this.fsReady()) return [];
    const ids = Store.dailyStatIds(days);
    const docs = await Promise.all(ids.map((id) =>
      window.fb.db.doc('stats_daily/' + id).get().then((s) => (s.exists ? { id, ...s.data() } : { id })).catch(() => ({ id }))));
    return docs;
  },
  async fsBotQuestions(n) {
    if (!this.fsReady()) return [];
    try {
      const snap = await window.fb.db.collection('bot_questions').orderBy('at', 'desc').limit(n || 100).get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch (e) { console.warn('[botq]', e && e.message); return []; }
  },
  async fsDeleteBotQuestion(id) {
    if (!this.fsReady()) return;
    try { await window.fb.db.collection('bot_questions').doc(id).delete(); } catch (e) {}
  },
  // Background AI-inbox run state (suggestions + processed marks) so triage
  // survives navigation AND reload. config/{doc} is owner read/write.
  async fsSaveInboxRun(data) {
    if (!this.fsReady()) return;
    try {
      const patch = { updatedAt: window.fb.serverTimestamp() };
      const fv = window.fb && window.fb.FieldValue;
      if (data && data.suggestions) {
        Object.entries(data.suggestions).forEach(([id, s]) => { patch['suggestions.' + id] = clone(s); });
      }
      if (data && data.processed) {
        Object.entries(data.processed).forEach(([id, v]) => { patch['processed.' + id] = v; });
      }
      if (data && data.removeIds && fv && typeof fv.delete === 'function') {
        data.removeIds.forEach((id) => {
          patch['suggestions.' + id] = fv.delete();
          patch['processed.' + id] = fv.delete();
        });
      }
      await window.fb.db.doc('config/inboxRun').set(patch, { merge: true });
    } catch (e) { console.warn('[inboxRun] save', e && e.message); }
  },
  async fsLoadInboxRun() {
    if (!this.fsReady()) return null;
    try { const s = await window.fb.db.doc('config/inboxRun').get(); return s.exists ? s.data() : null; } catch (e) { return null; }
  },
  async fsClearStats() {
    if (!this.fsReady()) return false;
    try {
      const tok = await window.fb.auth.currentUser.getIdToken();
      const r = await fetch(window.FUNCTIONS_BASE + '/clearStats', { method: 'POST', headers: { Authorization: 'Bearer ' + tok } });
      return r.ok;
    } catch (e) { return false; }
  },

  /* ---------- Operational settings (config/settings, owner-only) ---------- */
  async fsLoadSettings() {
    const defaults = { botRatePerHour: 30, trackRatePerHour: 120, eventRetentionDays: 30, agentDailyTurnCap: 200 };
    if (!this.fsReady()) return defaults;
    try { const s = await window.fb.db.doc('config/settings').get(); return { ...defaults, ...(s.exists ? s.data() : {}) }; }
    catch (e) { return defaults; }
  },
  async fsSaveSettings(settings) {
    if (!this.fsReady()) return false;
    try { await window.fb.db.doc('config/settings').set({ ...settings, updatedAt: window.fb.serverTimestamp() }, { merge: true }); return true; }
    catch (e) { console.warn('[store] fsSaveSettings failed', e && e.message); return false; }
  },
  /* ---------- Console theme (config/console, owner-only) ----------
     The admin console's own mode + accent, stored per-owner so the look
     follows across sessions and devices. Distinct from the portfolio's
     published cosmetics. */
  async fsLoadConsole() {
    if (!this.fsReady()) return null;
    try { const s = await window.fb.db.doc('config/console').get(); return s.exists ? s.data() : null; }
    catch (e) { return null; }
  },
  async fsSaveConsole(theme, accent) {
    if (!this.fsReady()) return false;
    try { await window.fb.db.doc('config/console').set({ theme, accent, updatedAt: window.fb.serverTimestamp() }, { merge: true }); return true; }
    catch (e) { console.warn('[store] fsSaveConsole failed', e && e.message); return false; }
  },
  _draftUpdatedAtMs(ts) {
    if (!ts) return 0;
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.seconds === 'number') return ts.seconds * 1000;
    return 0;
  },
  // Resolves to null only when there is no draft. Throws when it could not be read, so that
  // nobody takes an unread draft for a missing one.
  async fsLoadDraftDoc() {
    if (!this.fsReady()) throw new Error('not-ready');
    const snap = await window.fb.db.doc('content/draft').get();
    if (!snap.exists) {
      if (snap.metadata && snap.metadata.fromCache) throw new Error('offline');
      return null;
    }
    const d = snap.data() || {};
    return { content: d.content || null, updatedAtMs: this._draftUpdatedAtMs(d.updatedAt) };
  },
  // For reading back what was just written: null when that is not possible.
  async fsReloadDraftDoc() {
    try { return await this.fsLoadDraftDoc(); }
    catch (e) { console.warn('[store] fsReloadDraftDoc failed', e && e.message); return null; }
  },
  /* Autosave with updatedAt precondition — stale whole-doc writes cannot clobber
     a newer remote draft (same pattern as agent DraftSession.commit). Without a known
     time it only writes when there is no draft yet, or one without a time. */
  async fsSaveDraft(content, priorUpdatedAtMs) {
    if (!this.fsReady()) return { ok: false, reason: 'not-ready' };
    const canonical = mergeContentSnapshot(content);
    if (!canonical) return { ok: false, reason: 'empty' };
    const draftRef = window.fb.db.doc('content/draft');
    const next = { content: clone(canonical), updatedAt: window.fb.serverTimestamp() };
    try {
      const prior = typeof priorUpdatedAtMs === 'number' ? priorUpdatedAtMs : 0;
      return await window.fb.db.runTransaction(async (tx) => {
        const snap = await tx.get(draftRef);
        const curMs = snap.exists ? this._draftUpdatedAtMs((snap.data() || {}).updatedAt) : 0;
        if (curMs && curMs !== prior) return { ok: false, reason: 'stale-precondition' };
        tx.set(draftRef, next);
        return { ok: true };
      });
    } catch (e) {
      console.warn('[store] fsSaveDraft failed', e && e.message);
      return { ok: false, reason: 'error', message: e && e.message };
    }
  },
  async fsArchiveDraft(content, source = 'autosave') {
    if (!this.fsReady()) return;
    const canonical = mergeContentSnapshot(content);
    if (!canonical) return;
    try {
      await window.fb.db.doc('content/draft_archive').set({
        content: clone(canonical),
        updatedAt: window.fb.serverTimestamp(),
        source,
      });
    } catch (e) { console.warn('[store] fsArchiveDraft failed', e && e.message); }
  },
  // Deep-clone content with every LLM apiKey blanked — for the PUBLIC published
  // doc, which must never carry a secret.
  stripKeys(content) {
    const c = JSON.parse(JSON.stringify(content || {}));
    try {
      const by = c.bot.providers.byProvider;
      for (const id in by) {
        if (id === '__proto__' || id === 'constructor' || id === 'prototype') continue;
        const item = Reflect.get(by, id);
        if (item) item.apiKey = '';
      }
    } catch (e) { /* no providers */ }
    return c;
  },
  // Write the bot runtime config (incl. keys) to the PRIVATE config/llm doc that
  // only the proxy reads. This is what activates a key for the live bot.
  async fsSaveLLMConfig(content) {
    if (!this.fsReady()) return false;
    try {
      const bot = (content && content.bot) || {};
      const prov = bot.providers || {};
      const beh = bot.behavior || {};
      await window.fb.db.doc('config/llm').set({
        active: prov.active || 'gemini',
        byProvider: prov.byProvider || {},
        systemPrompt: bot.systemPrompt || '',
        temperature: typeof beh.temperature === 'number' ? beh.temperature : 0.7,
        maxTokens: typeof beh.maxTokens === 'number' ? beh.maxTokens : 300,
        updatedAt: window.fb.serverTimestamp(),
      });
      return true;
    } catch (e) { console.warn('[store] fsSaveLLMConfig failed', e && e.message); return false; }
  },
  async fsMergeLLMConfigPreserveKeys(strippedContent) {
    if (!this.fsReady()) return false;
    try {
      const llmSnap = await window.fb.db.doc('config/llm').get();
      const cur = llmSnap.exists ? (llmSnap.data() || {}) : {};
      const bot = (strippedContent && strippedContent.bot) || {};
      const prov = bot.providers || {};
      const beh = bot.behavior || {};
      const curBy = (cur.byProvider && typeof cur.byProvider === 'object') ? cur.byProvider : {};
      const pubBy = (prov.byProvider && typeof prov.byProvider === 'object') ? prov.byProvider : {};
      const mergedBy = { ...pubBy };
      for (const id of Object.keys(curBy)) {
        if (id === '__proto__' || id === 'constructor' || id === 'prototype') continue;
        const curP = Reflect.get(curBy, id) || {};
        const pubP = Reflect.get(mergedBy, id) || {};
        Reflect.set(mergedBy, id, {
          ...pubP,
          apiKey: (typeof curP.apiKey === 'string') ? curP.apiKey : '',
        });
      }
      await window.fb.db.doc('config/llm').set({
        active: prov.active || cur.active || 'gemini',
        byProvider: mergedBy,
        systemPrompt: bot.systemPrompt != null ? bot.systemPrompt : (cur.systemPrompt || ''),
        temperature: typeof beh.temperature === 'number' ? beh.temperature : (typeof cur.temperature === 'number' ? cur.temperature : 0.7),
        maxTokens: typeof beh.maxTokens === 'number' ? beh.maxTokens : (typeof cur.maxTokens === 'number' ? cur.maxTokens : 300),
        updatedAt: window.fb.serverTimestamp(),
      });
      return true;
    } catch (e) { console.warn('[store] fsMergeLLMConfigPreserveKeys failed', e && e.message); return false; }
  },
  async fsArchivePublishedVersion(content, source = 'admin') {
    if (!this.fsReady()) return null;
    const safe = this.stripKeys(content);
    try {
      const col = window.fb.db.collection('content/published/versions');
      const existing = await col.get();
      const batch = window.fb.db.batch();
      existing.forEach((doc) => {
        if (doc.data().isCurrent) batch.update(doc.ref, { isCurrent: false });
      });
      const newRef = col.doc();
      batch.set(newRef, {
        content: clone(safe),
        publishedAt: window.fb.serverTimestamp(),
        isCurrent: true,
        source,
      });
      await batch.commit();
      const all = await col.orderBy('publishedAt', 'desc').get();
      if (all.size > MAX_PUBLISHED_VERSIONS) {
        const delBatch = window.fb.db.batch();
        all.docs.slice(MAX_PUBLISHED_VERSIONS).forEach((d) => delBatch.delete(d.ref));
        await delBatch.commit();
      }
      return newRef.id;
    } catch (e) { console.warn('[store] fsArchivePublishedVersion failed', e && e.message); return null; }
  },
  // The live site changes first. -> { ok, reason, content, ... }; with reason 'draft' the
  // site was changed and the draft was not.
  async fsRevertToPublishedVersion(versionId) {
    if (!this.fsReady() || !versionId) return { ok: false, error: 'no-version-id' };
    try {
      const draftDoc = await this.fsLoadDraftDoc();
      if (draftDoc && draftDoc.content) await this.fsArchiveDraft(draftDoc.content, 'pre-revert');
      const versionRef = window.fb.db.doc(`content/published/versions/${versionId}`);
      const snap = await versionRef.get();
      if (!snap.exists) return { ok: false, error: 'version-not-found' };
      const data = snap.data() || {};
      const content = clone(data.content || null);
      if (!content) return { ok: false, error: 'empty-version' };
      const batch = window.fb.db.batch();
      const all = await window.fb.db.collection('content/published/versions').get();
      all.forEach((doc) => {
        batch.update(doc.ref, { isCurrent: doc.id === versionId });
      });
      batch.set(window.fb.db.doc('content/published'), {
        content,
        updatedAt: window.fb.serverTimestamp(),
      });
      await batch.commit();
      const isBotSaved = await this.fsMergeLLMConfigPreserveKeys(content);
      const mergedDraft = mergeDraftApiKeys(content, draftDoc && draftDoc.content);
      let isDraftSaved = true;
      try {
        await window.fb.db.doc('content/draft').set({
          content: clone(mergedDraft),
          updatedAt: window.fb.serverTimestamp(),
        });
      } catch (e) {
        console.warn('[store] revert of the draft failed', e && e.message);
        isDraftSaved = false;
      }
      const pubDoc = await this.fsLoadPublishedDoc();
      const live = {
        isBotSaved,
        content: pubDoc && pubDoc.content ? pubDoc.content : content,
        publishedAt: (pubDoc && pubDoc.publishedAt) || fsTsToIso(data.publishedAt),
      };
      if (!isDraftSaved) return { ok: false, reason: 'draft', ...live };
      const freshDraft = await this.fsReloadDraftDoc();
      return {
        ok: true,
        ...live,
        draftContent: freshDraft && freshDraft.content ? freshDraft.content : mergedDraft,
        draftUpdatedAtMs: freshDraft ? freshDraft.updatedAtMs : 0,
      };
    } catch (e) {
      console.warn('[store] fsRevertToPublishedVersion failed', e && e.message);
      return { ok: false, error: e && e.message };
    }
  },
  async fsLoadPublishedDoc() {
    if (!this.fsReady()) return null;
    try {
      const snap = await window.fb.db.doc('content/published').get();
      if (!snap.exists) return null;
      const d = snap.data() || {};
      return { content: d.content || null, publishedAt: fsTsToIso(d.updatedAt) };
    } catch (e) { return null; }
  },
  async fsRestoreDraftFromArchive() {
    if (!this.fsReady()) return { ok: false, error: 'not-ready' };
    try {
      const snap = await window.fb.db.doc('content/draft_archive').get();
      if (!snap.exists) return { ok: false, error: 'no-archive' };
      const archived = (snap.data() || {}).content;
      if (!archived) return { ok: false, error: 'empty-archive' };
      const draftDoc = await this.fsLoadDraftDoc();
      const merged = mergeDraftApiKeys(archived, draftDoc && draftDoc.content);
      await window.fb.db.doc('content/draft').set({
        content: clone(merged),
        updatedAt: window.fb.serverTimestamp(),
      });
      const fresh = await this.fsReloadDraftDoc();
      return {
        ok: true,
        content: fresh && fresh.content ? fresh.content : merged,
        updatedAtMs: fresh ? fresh.updatedAtMs : 0,
      };
    } catch (e) {
      console.warn('[store] fsRestoreDraftFromArchive failed', e && e.message);
      return { ok: false, error: e && e.message };
    }
  },
  // The draft goes first and only when nobody else changed it since `prior`, so publishing
  // never writes over a change made elsewhere. `onDraftSaved` runs as soon as the draft is
  // written: the rest can still fail. -> { ok, reason, isBotSaved }
  async fsPublish(content, prior, onDraftSaved) {
    const saved = await this.fsSaveDraft(content, prior);
    if (!saved.ok) return saved;
    onDraftSaved();
    try {
      await window.fb.db.doc('content/published').set({ content: this.stripKeys(content), updatedAt: window.fb.serverTimestamp() });
    } catch (e) {
      console.warn('[store] fsPublish failed', e && e.message);
      return { ok: false, reason: 'error', message: e && e.message };
    }
    await this.fsArchiveDraft(content, 'publish');
    await this.fsArchivePublishedVersion(content, 'admin');
    return { ok: true, isBotSaved: await this.fsSaveLLMConfig(content) };
  },

  /* ---------- Admin AGENT config (config/agent — the agent's OWN keys) ----------
     SEPARATE from the bot's config/llm. The owner pastes billable keys here for
     better models; the public bot never reads them, and they are owner-only in
     firestore.rules (config/{doc}). Shape mirrors config/llm:
       { active, refinerActive, byProvider:{ [id]:{ apiKey, model } }, refinerModel } */
  async fsLoadAgentConfig() {
    const defaults = (window.SHARED_SCHEMA && window.SHARED_SCHEMA.AGENT_CONFIG_DEFAULTS) || { active: 'gemini', refinerActive: 'gemini', byProvider: {} };
    if (!this.fsReady()) return JSON.parse(JSON.stringify(defaults));
    try {
      const s = await window.fb.db.doc('config/agent').get();
      const data = s.exists ? s.data() : {};
      const active = data.active || defaults.active;
      return {
        active,
        refinerActive: data.refinerActive || active || defaults.refinerActive || defaults.active,
        byProvider: (data.byProvider && typeof data.byProvider === 'object') ? data.byProvider : (defaults.byProvider || {}),
        refinerModel: data.refinerModel || '',
      };
    } catch (e) { console.warn('[store] fsLoadAgentConfig failed', e && e.message); return JSON.parse(JSON.stringify(defaults)); }
  },
  async fsSaveAgentConfig(config) {
    if (!this.fsReady()) return false;
    try {
      await window.fb.db.doc('config/agent').set({
        active: config.active || 'gemini',
        refinerActive: config.refinerActive || config.active || 'gemini',
        byProvider: config.byProvider || {},
        refinerModel: config.refinerModel || '',
        updatedAt: window.fb.serverTimestamp(),
      }, { merge: true });
      return true;
    } catch (e) { console.warn('[store] fsSaveAgentConfig failed', e && e.message); return false; }
  },

  /* ---------- Agent meta (model catalogs + vision probes — config/agentMeta) ----------
     Owner-only via config/{doc} rules. Keys/models stay in config/agent; catalogs and
     vision test results live here so they sync across devices without touching secrets. */
  _readModelCatalogLocal() {
    const raw = this.read(LS_MODEL_CATALOG);
    return (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  },
  _writeModelCatalogLocal(catalog) {
    this.write(LS_MODEL_CATALOG, catalog);
  },
  _readVisionSupportLocal() {
    this._migrateVisionSessionStorage();
    const raw = this.read(LS_VISION_SUPPORT);
    return (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  },
  _writeVisionSupportLocal(map) {
    this.write(LS_VISION_SUPPORT, map);
  },
  _readCapabilitiesSupportLocal() {
    const raw = this.read(LS_CAPABILITIES_SUPPORT);
    const map = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    this._mergeLegacyVisionIntoCapabilities(map);
    return map;
  },
  _writeCapabilitiesSupportLocal(map) {
    this.write(LS_CAPABILITIES_SUPPORT, map);
  },
  _capabilitiesScopeMap(scope) {
    const map = this._readCapabilitiesSupportLocal();
    const scoped = map[scope];
    return (scoped && typeof scoped === 'object' && !Array.isArray(scoped)) ? scoped : {};
  },
  _capEntry(scope, providerId, model) {
    const scoped = this._capabilitiesScopeMap(scope);
    const prov = scoped[providerId];
    const row = prov && prov[model];
    return (row && typeof row === 'object') ? row : {};
  },
  _mergeLegacyVisionIntoCapabilities(map) {
    const legacy = this._readVisionSupportLocal();
    let changed = false;
    for (const scope of Object.keys(legacy)) {
      if (scope === '__proto__' || scope === 'constructor' || scope === 'prototype') continue;
      const legacyScope = legacy[scope];
      if (!legacyScope || typeof legacyScope !== 'object') continue;
      const scoped = { ...(map[scope] || {}) };
      for (const pid of Object.keys(legacyScope)) {
        if (pid === '__proto__' || pid === 'constructor' || pid === 'prototype') continue;
        const legacyModels = legacyScope[pid];
        if (!legacyModels || typeof legacyModels !== 'object') continue;
        const prov = { ...(scoped[pid] || {}) };
        for (const mid of Object.keys(legacyModels)) {
          if (mid === '__proto__' || mid === 'constructor' || mid === 'prototype') continue;
          const hit = legacyModels[mid];
          if (!hit || !hit.verified) continue;
          const row = { ...(prov[mid] || {}) };
          if (row.vision && row.vision.verified) continue;
          row.vision = { verified: true, at: hit.at || Date.now(), source: hit.source || 'test' };
          prov[mid] = row;
          changed = true;
        }
        if (Object.keys(prov).length) scoped[pid] = prov;
      }
      if (Object.keys(scoped).length) map[scope] = scoped;
    }
    if (changed) this._writeCapabilitiesSupportLocal(map);
  },
  _migrateVisionSessionStorage() {
    try {
      const raw = sessionStorage.getItem(VISION_TEST_KEY);
      if (!raw) return;
      const hit = JSON.parse(raw);
      if (hit && hit.ok && hit.providerId && hit.model) {
        const map = this.read(LS_VISION_SUPPORT);
        const base = (map && typeof map === 'object' && !Array.isArray(map)) ? map : {};
        const agent = { ...(base.agent || {}) };
        const prov = String(hit.providerId);
        const model = String(hit.model);
        agent[prov] = { ...(agent[prov] || {}), [model]: { verified: true, at: hit.at || Date.now(), source: 'test' } };
        this.write(LS_VISION_SUPPORT, { ...base, agent });
      }
      sessionStorage.removeItem(VISION_TEST_KEY);
    } catch (e) { /* ignore */ }
  },
  async fsLoadAgentMeta() {
    if (!this.fsReady()) return {};
    try {
      const s = await window.fb.db.doc('config/agentMeta').get();
      return s.exists ? s.data() : {};
    } catch (e) { console.warn('[store] fsLoadAgentMeta failed', e && e.message); return {}; }
  },
  async fsSaveAgentMeta(patch) {
    if (!this.fsReady()) return false;
    try {
      await window.fb.db.doc('config/agentMeta').set(
        { ...clone(patch), updatedAt: window.fb.serverTimestamp() },
        { merge: true }
      );
      return true;
    } catch (e) { console.warn('[store] fsSaveAgentMeta failed', e && e.message); return false; }
  },
  _resolveSelectedCapabilities(providerId, model, scope = 'agent') {
    const SCHEMA = window.SHARED_SCHEMA || {};
    const pid = String(providerId || '');
    const mid = String(model || '');
    if (!pid || !mid) return null;
    const out = {};
    if (SCHEMA.supportsVision && SCHEMA.supportsVision(pid, mid)) out.vision = true;
    else if (this.capabilityTestPassed(pid, mid, 'vision', scope)) out.vision = true;
    if (SCHEMA.supportsUrlContext && SCHEMA.supportsUrlContext(pid, mid)) out.url = true;
    else if (this.capabilityTestPassed(pid, mid, 'url', scope)) out.url = true;
    return Object.keys(out).length ? out : null;
  },
  _attachSelectedCapabilities(entry, providerId, model, scope = 'agent') {
    if (!entry || typeof entry !== 'object') return entry;
    if (scope !== 'agent' || !model) {
      delete entry.selectedCapabilities;
      return entry;
    }
    const caps = this._resolveSelectedCapabilities(providerId, model, scope);
    if (caps) entry.selectedCapabilities = caps;
    else delete entry.selectedCapabilities;
    return entry;
  },
  _refreshCatalogCapabilities(scope, providerId, model) {
    if (scope !== 'agent') return false;
    const catalog = this._readModelCatalogLocal();
    const entry = (catalog[scope] || {})[providerId];
    if (!entry || entry.selectedModel !== model) return false;
    this._attachSelectedCapabilities(entry, providerId, model, scope);
    return this._persistModelCatalogEntry(scope, providerId, entry);
  },
  _cloudModelCatalogEntry(entry) {
    const out = { models: entry.models.slice(), fetchedAt: entry.fetchedAt || Date.now() };
    if (entry.selectedModel) out.selectedModel = entry.selectedModel;
    if (entry.selectedCapabilities) out.selectedCapabilities = entry.selectedCapabilities;
    return out;
  },
  _localModelCatalogEntry(cloudEntry) {
    return {
      models: cloudEntry.models.slice(),
      fetchedAt: cloudEntry.fetchedAt || Date.now(),
      syncedFromCloud: true,
      ...(cloudEntry.selectedModel ? { selectedModel: cloudEntry.selectedModel } : {}),
      ...(cloudEntry.selectedCapabilities ? { selectedCapabilities: cloudEntry.selectedCapabilities } : {}),
    };
  },
  async _persistModelCatalogEntry(scope, providerId, entry) {
    const catalog = this._readModelCatalogLocal();
    if (!catalog[scope]) catalog[scope] = {};
    catalog[scope][providerId] = entry;
    this._writeModelCatalogLocal(catalog);
    if (!this.fsReady()) return true;
    try {
      const meta = await this.fsLoadAgentMeta();
      const modelCatalog = { ...(meta.modelCatalog || {}) };
      if (!modelCatalog[scope]) modelCatalog[scope] = {};
      modelCatalog[scope][providerId] = this._cloudModelCatalogEntry(entry);
      return this.fsSaveAgentMeta({ modelCatalog });
    } catch (e) { return false; }
  },
  getModelCatalogEntry(scope, providerId) {
    const scopeCat = this._readModelCatalogLocal()[scope] || {};
    const entry = scopeCat[providerId];
    return (entry && Array.isArray(entry.models) && entry.models.length) ? entry : null;
  },
  async loadModelCatalog(scope, providerId) {
    const localEntry = this.getModelCatalogEntry(scope, providerId);
    if (localEntry) return localEntry;
    if (!this.fsReady()) return null;
    try {
      const meta = await this.fsLoadAgentMeta();
      const cloudEntry = meta.modelCatalog && meta.modelCatalog[scope] && meta.modelCatalog[scope][providerId];
      if (!cloudEntry || !Array.isArray(cloudEntry.models) || !cloudEntry.models.length) return null;
      const catalog = this._readModelCatalogLocal();
      if (!catalog[scope]) catalog[scope] = {};
      catalog[scope][providerId] = this._localModelCatalogEntry(cloudEntry);
      this._writeModelCatalogLocal(catalog);
      return catalog[scope][providerId];
    } catch (e) { return null; }
  },
  async saveModelCatalog(scope, providerId, models, opts = {}) {
    const list = Array.isArray(models) ? models.filter((m) => typeof m === 'string' && m) : [];
    if (!list.length) return false;
    const catalog = this._readModelCatalogLocal();
    const prev = (catalog[scope] || {})[providerId] || {};
    const selectedModel = opts.selectedModel !== undefined ? opts.selectedModel : prev.selectedModel;
    const entry = { models: list.slice(), fetchedAt: Date.now(), syncedFromCloud: false };
    if (selectedModel) {
      entry.selectedModel = selectedModel;
      this._attachSelectedCapabilities(entry, providerId, selectedModel, scope);
    }
    return this._persistModelCatalogEntry(scope, providerId, entry);
  },
  async saveModelCatalogSelection(scope, providerId, selectedModel) {
    const model = typeof selectedModel === 'string' ? selectedModel : '';
    const catalog = this._readModelCatalogLocal();
    const prev = (catalog[scope] || {})[providerId];
    if (prev && Array.isArray(prev.models) && prev.models.length) {
      const entry = { ...prev };
      if (model) entry.selectedModel = model;
      else delete entry.selectedModel;
      this._attachSelectedCapabilities(entry, providerId, model, scope);
      return this._persistModelCatalogEntry(scope, providerId, entry);
    }
    if (!model) return false;
    return this.saveModelCatalog(scope, providerId, [model], { selectedModel: model });
  },
  async hydrateModelCatalogs(scope) {
    const catalog = this._readModelCatalogLocal();
    const scopeCat = { ...(catalog[scope] || {}) };
    const out = {};
    for (const pid of Object.keys(scopeCat)) {
      const entry = scopeCat[pid];
      if (entry && Array.isArray(entry.models) && entry.models.length) out[pid] = entry.models.slice();
    }
    if (!this.fsReady()) return out;
    try {
      const meta = await this.fsLoadAgentMeta();
      const cloudScope = (meta.modelCatalog && meta.modelCatalog[scope]) || {};
      let localChanged = false;
      for (const pid of Object.keys(cloudScope)) {
        const cloudEntry = cloudScope[pid];
        if (!cloudEntry || !Array.isArray(cloudEntry.models) || !cloudEntry.models.length) continue;
        if (out[pid] && out[pid].length) continue;
        scopeCat[pid] = this._localModelCatalogEntry(cloudEntry);
        out[pid] = cloudEntry.models.slice();
        localChanged = true;
      }
      if (localChanged) {
        catalog[scope] = scopeCat;
        this._writeModelCatalogLocal(catalog);
      }
    } catch (e) { /* keep local */ }
    return out;
  },
  _visionScopeMap(scope) {
    const map = this._readVisionSupportLocal();
    const scoped = map[scope];
    return (scoped && typeof scoped === 'object' && !Array.isArray(scoped)) ? scoped : {};
  },
  async hydrateVisionSupport(scope) {
    return this.hydrateCapabilitiesSupport(scope);
  },
  async hydrateCapabilitiesSupport(scope) {
    const map = this._readCapabilitiesSupportLocal();
    const scoped = { ...this._capabilitiesScopeMap(scope) };
    if (!this.fsReady()) return scoped;
    try {
      const meta = await this.fsLoadAgentMeta();
      const cloudScope = (meta.capabilitiesSupport && meta.capabilitiesSupport[scope])
        || (meta.visionSupport && meta.visionSupport[scope]);
      if (!cloudScope || typeof cloudScope !== 'object') return scoped;
      let localChanged = false;
      for (const pid of Object.keys(cloudScope)) {
        if (pid === '__proto__' || pid === 'constructor' || pid === 'prototype') continue;
        const cloudModels = cloudScope[pid];
        if (!cloudModels || typeof cloudModels !== 'object') continue;
        const localModels = { ...(scoped[pid] || {}) };
        for (const mid of Object.keys(cloudModels)) {
          if (mid === '__proto__' || mid === 'constructor' || mid === 'prototype') continue;
          const cloudRow = cloudModels[mid];
          if (!cloudRow || typeof cloudRow !== 'object') continue;
          const localRow = { ...(localModels[mid] || {}) };
          let rowChanged = false;
          if (cloudRow.verified && !localRow.vision) {
            localRow.vision = { verified: true, at: cloudRow.at || Date.now(), source: cloudRow.source || 'test' };
            rowChanged = true;
          }
          for (const cap of CAPABILITY_KEYS) {
            if (!cloudRow[cap] || !cloudRow[cap].verified || localRow[cap]) continue;
            localRow[cap] = cloudRow[cap];
            rowChanged = true;
          }
          if (rowChanged) {
            localModels[mid] = localRow;
            localChanged = true;
          }
        }
        if (Object.keys(localModels).length) scoped[pid] = localModels;
      }
      if (localChanged) {
        map[scope] = scoped;
        this._writeCapabilitiesSupportLocal(map);
      }
    } catch (e) { /* keep local */ }
    return scoped;
  },

  /* ---------- Agent endpoint calls (owner idToken; key stays server-side) ---------- */
  async _ownerToken() {
    if (!this.fsReady() || !window.fb.auth.currentUser) return null;
    return window.fb.auth.currentUser.getIdToken();
  },
  // Shared agent/refine/inbox POST with actionable error surfacing. A thrown
  // fetch (TypeError "Failed to fetch") means the endpoint is unreachable —
  // almost always because the new functions aren't deployed yet (or, on
  // localhost without ?emu=1, FUNCTIONS_BASE points at production). A non-OK
  // response body is read and surfaced so the real reason (403 / 400 no-config /
  // 429 cap / provider error) shows in the UI instead of a blank "Failed to fetch".
  async _agentFetch(path, payload) {
    const base = window.FUNCTIONS_BASE || '';
    const tok = await this._ownerToken();
    if (!tok) return { error: 'not-signed-in', message: 'Sign in as the owner to use the agent.' };
    const url = base + path;
    const sentAt = Date.now();
    let r;
    try {
      r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
        body: JSON.stringify(payload || {}),
      });
    } catch (e) {
      // Browsers give up on a long wait, but the turn goes on. The same request ID gets its answer.
      if (path === '/agent' && Date.now() - sentAt > 60e3) {
        return {
          error: 'connection-lost',
          message: 'The connection ended before the agent answered. It may still be working. Press Retry to get its answer. Your message does not run twice.',
        };
      }
      return {
        error: 'unreachable',
        message: `Couldn't reach ${url} (${(e && e.message) || 'network error'}). `
          + `These agent endpoints are new — deploy the backend with \`npm run deploy:backend\`, `
          + `or run the Firebase emulator and open the admin with ?emu=1.`
          + (payload && payload.requestId ? ' If the connection only dropped, press Retry. Your message does not run twice.' : ''),
      };
    }
    let body = '';
    try { body = await r.text(); } catch (e) { /* no body */ }
    let data = null;
    let parseErr = null;
    if (body) {
      try { data = JSON.parse(body); } catch (e) { parseErr = (e && e.message) || 'invalid JSON'; }
    }
    const structuredErr = (payload) => {
      const err = (payload && payload.error) ? String(payload.error) : ('http-' + r.status);
      const msg = (payload && payload.message != null && String(payload.message).trim())
        ? String(payload.message)
        : (payload && payload.error ? String(payload.error) : null)
          || (parseErr ? `${path} returned invalid JSON` : null)
          || `HTTP ${r.status} from ${path}${body ? ' — ' + body.slice(0, 400) : ''}`;
      // Details such as `fields` or `resetAt` stay, for the page to act on.
      return { ...payload, error: err, message: msg, status: r.status };
    };
    if (!r.ok) return structuredErr(data);
    if (parseErr) return structuredErr(null);
    if (data && typeof data === 'object' && data.error) return structuredErr(data);
    if (data != null && typeof data === 'object') return data;
    return { error: 'bad-response', message: 'Empty/invalid response from ' + path, status: r.status };
  },
  _persistCapabilitiesScope(scope, scoped) {
    const map = this._readCapabilitiesSupportLocal();
    map[scope] = scoped;
    this._writeCapabilitiesSupportLocal(map);
    if (!this.fsReady()) return;
    this.fsLoadAgentMeta().then((meta) => {
      const capabilitiesSupport = { ...(meta.capabilitiesSupport || {}) };
      capabilitiesSupport[scope] = scoped;
      this.fsSaveAgentMeta({ capabilitiesSupport });
    }).catch(() => {});
  },
  saveCapabilityTests({ providerId, model, results, scope = 'agent' }) {
    const pid = String(providerId || '');
    const mid = String(model || '');
    if (!pid || !mid || !results || typeof results !== 'object') return null;
    const at = Date.now();
    const scoped = { ...this._capabilitiesScopeMap(scope) };
    const prov = { ...(scoped[pid] || {}) };
    const row = { ...(prov[mid] || {}) };
    let changed = false;
    for (const cap of CAPABILITY_KEYS) {
      const hit = results[cap];
      if (!hit || hit.skipped) continue;
      if (hit.ok) {
        row[cap] = { verified: true, at, source: 'test' };
        changed = true;
      } else if (row[cap]) {
        delete row[cap];
        changed = true;
      }
    }
    if (!Object.keys(row).length) delete prov[mid];
    else prov[mid] = row;
    if (Object.keys(prov).length) scoped[pid] = prov;
    else delete scoped[pid];
    if (changed) {
      this._persistCapabilitiesScope(scope, scoped);
      this._refreshCatalogCapabilities(scope, pid, mid);
    }
    return changed ? { providerId: pid, model: mid, row } : null;
  },
  saveVisionTest({ providerId, model, ok, scope = 'agent' }) {
    if (!ok) return this.clearCapabilityTests({ providerId, model, scope, caps: ['vision'] });
    return this.saveCapabilityTests({ providerId, model, scope, results: { vision: { ok: true } } });
  },
  clearCapabilityTests({ providerId, model, scope = 'agent', caps } = {}) {
    const pid = providerId != null ? String(providerId) : '';
    const mid = model != null ? String(model) : '';
    const drop = Array.isArray(caps) && caps.length ? caps : CAPABILITY_KEYS;
    if (pid && mid) {
      const scoped = { ...this._capabilitiesScopeMap(scope) };
      const prov = scoped[pid];
      if (!prov || !prov[mid]) return;
      const row = { ...(prov[mid] || {}) };
      drop.forEach((cap) => { delete row[cap]; });
      const nextProv = { ...prov };
      if (Object.keys(row).length) nextProv[mid] = row;
      else delete nextProv[mid];
      if (Object.keys(nextProv).length) scoped[pid] = nextProv;
      else delete scoped[pid];
      this._persistCapabilitiesScope(scope, scoped);
      if (pid && mid) this._refreshCatalogCapabilities(scope, pid, mid);
      return;
    }
    try { sessionStorage.removeItem(VISION_TEST_KEY); } catch (e) { /* ignore */ }
  },
  clearVisionTest(opts = {}) {
    return this.clearCapabilityTests({ ...opts, caps: ['vision'] });
  },
  capabilityTestPassed(providerId, model, cap, scope = 'agent') {
    const pid = String(providerId || '');
    const mid = String(model || '');
    if (!pid || !mid || !cap) return false;
    const row = this._capEntry(scope, pid, mid);
    const entry = row[cap];
    return !!(entry && entry.verified);
  },
  visionTestPassed(providerId, model, scope = 'agent') {
    return this.capabilityTestPassed(providerId, model, 'vision', scope);
  },
  urlTestPassed(providerId, model, scope = 'agent') {
    return this.capabilityTestPassed(providerId, model, 'url', scope);
  },
  agentSupportsUrl(cfg) {
    const SCHEMA = window.SHARED_SCHEMA || {};
    if (!cfg) return false;
    const id = cfg.active || 'gemini';
    const model = (cfg.byProvider && cfg.byProvider[id] && cfg.byProvider[id].model) || '';
    if (SCHEMA.supportsUrlContext && SCHEMA.supportsUrlContext(id, model)) return true;
    return this.urlTestPassed(id, model);
  },
  agentSupportsVision(cfg) {
    const SCHEMA = window.SHARED_SCHEMA || {};
    if (!cfg) return false;
    const id = cfg.active || 'gemini';
    const model = (cfg.byProvider && cfg.byProvider[id] && cfg.byProvider[id].model) || '';
    if (SCHEMA.supportsVision && SCHEMA.supportsVision(id, model)) return true;
    return this.visionTestPassed(id, model);
  },
  // `requestId`: the server runs a message once per ID, however often it arrives.
  async agentTurn({ message, attachments, currentRoute, chatId, requestId }) {
    const payload = { message, currentRoute, chatId: chatId || 'default', requestId };
    if (attachments && attachments.length) {
      payload.attachments = attachments.map((a) => ({ mime: a.mime, data: a.data }));
      try {
        const cfg = await this.fsLoadAgentConfig();
        const id = (cfg && cfg.active) || 'gemini';
        const model = (cfg && cfg.byProvider && cfg.byProvider[id] && cfg.byProvider[id].model) || '';
        if (this.visionTestPassed(id, model)) payload.visionVerified = true;
      } catch (e) { /* ignore */ }
    }
    return this._agentFetch('/agent', payload);
  },
  // Both take back only what that turn changed. `message` says what was left as it is.
  agentUndo(chatId, turnId) {
    return this._agentFetch('/agent', { action: 'undo', chatId: chatId || 'default', turnId: turnId || '' });
  },
  agentRevertPath(chatId, turnId, path) {
    return this._agentFetch('/agent', { action: 'revert-path', chatId: chatId || 'default', turnId: turnId || '', path });
  },
  // Inbox junk purge — rules-only cleanup (single-word, repeated-word, duplicates).
  inboxPurge(ids) {
    return this._agentFetch('/inboxPurge', { ids: ids || [] });
  },
  // Inbox triage — batch-classify visitor questions (server caps a run at 25,
  // processed 5 at a time in one conversation). Purges junk first; persists to
  // config/inboxRun server-side.
  inboxProcess(ids) {
    return this._agentFetch('/inboxProcess', { ids });
  },
  // Inline field refiner — single-shot rewrite. Pass `text` for one field, or
  // `fields: { label, html, ... }` for a multi-field proposal.
  refineText({ text, fields, label, context }) {
    return this._agentFetch('/refine', { text, fields, label, context });
  },
  // Read-only function-log feed from Cloud Logging (nothing stored). `source`:
  // 'agent' | 'bot' | 'all'. `sinceMs` fetches only newer entries for live polls.
  fetchLogs({ source, errorsOnly, sinceMs, beforeMs, limit } = {}) {
    return this._agentFetch('/logs', { source: source || 'all', errorsOnly: !!errorsOnly, sinceMs: sinceMs || 0, beforeMs: beforeMs || 0, limit: limit || 60 });
  },
  // Connectivity check for one provider — sends "hello", logs the result.
  // `key`/`model` are optional overrides so a just-typed (unsaved) key can be tested.
  testModel({ scope, provider, model, key }) {
    return this._agentFetch('/testModel', { scope: scope || 'agent', provider, model, key });
  },
  testVision({ scope, provider, model, key }) {
    return this._agentFetch('/testVision', { scope: scope || 'agent', provider, model, key });
  },
  testCapabilities({ scope, provider, model, key, probes }) {
    return this._agentFetch('/testCapabilities', {
      scope: scope || 'agent', provider, model, key, probes,
    });
  },
  // Chat history + clear (owner-only Firestore reads).
  async fsLoadAgentMessages(chatId, n) {
    if (!this.fsReady()) return [];
    try {
      const s = await window.fb.db.collection(`agent_chats/${chatId || 'default'}/messages`).orderBy('ts', 'asc').limit(n || 200).get();
      const roleOrder = { user: 0, assistant: 1, tool: 2 };
      const createdAtMs = (doc) => {
        const c = doc && doc.createdAt;
        if (!c) return 0;
        if (typeof c.toMillis === 'function') return c.toMillis();
        if (typeof c === 'number') return c;
        return 0;
      };
      return s.docs.map((d) => ({ ...d.data(), createdAt: d.data().createdAt })).sort((a, b) => {
        const ta = Number(a.ts) || 0;
        const tb = Number(b.ts) || 0;
        if (ta !== tb) return ta - tb;
        const ca = createdAtMs(a);
        const cb = createdAtMs(b);
        if (ca !== cb) return ca - cb;
        const sa = Number(a.seq);
        const sb = Number(b.seq);
        if (Number.isFinite(sa) && Number.isFinite(sb) && sa !== sb) return sa - sb;
        return (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9);
      });
    } catch (e) { return []; }
  },
  async fsClearAgentChat(chatId) {
    if (!this.fsReady()) return false;
    try {
      const col = window.fb.db.collection(`agent_chats/${chatId || 'default'}/messages`);
      const snap = await col.limit(400).get();
      const batch = window.fb.db.batch();
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      const answers = await this._agentFetch('/agent', { action: 'clear-requests', chatId: chatId || 'default' });
      if (answers.error) console.warn('[store] stored answers not cleared', answers.message);
      return true;
    } catch (e) { console.warn('[store] fsClearAgentChat failed', e && e.message); return false; }
  },
  // Recent turn audits — used to rebuild change/undo UI for older chat turns that
  // predate turnMeta on message docs. Filtered client-side to avoid composite indexes.
  async fsLoadAgentAudits(chatId, limit) {
    if (!this.fsReady()) return [];
    const cid = chatId || 'default';
    try {
      const s = await window.fb.db.collection('agent_audit').orderBy('createdAt', 'desc').limit(limit || 80).get();
      return s.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((a) => (a.chatId || 'default') === cid);
    } catch (e) { return []; }
  },

  /* ---------- Automation (Review and Workflows pages) ---------- */
  // Without a time limit: running a workflow answers after up to nine minutes.
  automation(action, payload) {
    return this._agentFetch('/automation', { ...payload, action });
  },
  _reviewItem(doc) {
    const { createdAt, updatedAt, decidedAt, ...item } = doc.data();
    return { ...item, id: doc.id, listedAt: fsTsToIso(decidedAt || createdAt) };
  },
  // -> the item as the server has it now, or null
  async fsLoadReviewItem(id) {
    if (!this.fsReady()) return null;
    try {
      const snap = await window.fb.db.doc('review_items/' + id).get();
      return snap.exists ? this._reviewItem(snap) : null;
    } catch (e) { console.warn('[store] review item', e && e.message); return null; }
  },
  // Calls back with the items that have this status, newest first, or null when they
  // cannot be read. Returns an unsubscribe fn.
  listenReviewItems(status, cb) {
    if (!this.fsReady()) return () => {};
    return window.fb.db.collection('review_items').where('status', '==', status).onSnapshot(
      (snap) => cb(snap.docs.map((doc) => this._reviewItem(doc))
        .sort((a, b) => String(b.listedAt).localeCompare(String(a.listedAt)))),
      (e) => { console.warn('[store] review listen', e && e.message); cb(null); }
    );
  },

  // Calls back with what `query` finds, or null when it cannot be read. Returns an unsubscribe fn.
  _listenAutomation(query, read, cb) {
    if (!this.fsReady()) return () => {};
    return query(window.fb.db).onSnapshot(
      (snap) => cb(read(snap.docs)),
      (e) => { console.warn('[store] automation listen', e && e.message); cb(null); }
    );
  },
  // Dates are milliseconds, or null. The ready-made workflows come first.
  listenWorkflows(cb) {
    const read = (docs) => docs.map((doc) => {
      const { nextRunAt, leaseUntil, lastRun, ...workflow } = doc.data();
      return {
        ...workflow, id: doc.id, nextRunAt: fsTsToMs(nextRunAt), leaseUntil: fsTsToMs(leaseUntil),
        lastRun: lastRun ? { ...lastRun, at: fsTsToMs(lastRun.at) } : null,
      };
    }).sort((a, b) => (b.createdBy === 'system') - (a.createdBy === 'system')
      || (a.createdBy === 'system' ? b.id.localeCompare(a.id) : String(a.name).localeCompare(String(b.name))));
    return this._listenAutomation((db) => db.collection('workflows'), read, cb);
  },
  // The last runs of one workflow, newest first. Sorted here: together with `where`, the
  // server would need an index for it. There are at most 90 days of them.
  listenWorkflowRuns(id, cb, limit = 10) {
    const read = (docs) => docs.map((doc) => {
      const { startedAt, finishedAt, ...run } = doc.data();
      return { ...run, id: doc.id, startedAt: fsTsToMs(startedAt), finishedAt: fsTsToMs(finishedAt) };
    }).sort((a, b) => b.startedAt - a.startedAt).slice(0, limit);
    return this._listenAutomation((db) => db.collection('workflow_runs').where('workflowId', '==', id), read, cb);
  },
  listenGithubAccounts(cb) {
    const read = (docs) => docs.map((doc) => ({ ...doc.data(), id: doc.id })).sort((a, b) => a.id.localeCompare(b.id));
    return this._listenAutomation((db) => db.collection('github_accounts'), read, cb);
  },

  /* ---------- Live draft listener (U14) ----------
     Subscribe to content/draft so the agent's server-side writes appear in the
     open admin tab. Returns an unsubscribe fn. The callback gets
     { content, updatedAtMs } on every remote change (including our own echoes —
     the hook de-dupes those by comparing JSON). */
  fsDraftListen(cb) {
    if (!this.fsReady()) return () => {};
    return window.fb.db.doc('content/draft').onSnapshot(
      (s) => {
        // A write of our own that the server has not confirmed yet.
        if (!s.exists || (s.metadata && s.metadata.hasPendingWrites)) return;
        const d = s.data() || {};
        const ts = d.updatedAt && d.updatedAt.toMillis ? d.updatedAt.toMillis() : 0;
        cb({ content: d.content || null, updatedAtMs: ts, isFromCache: !!(s.metadata && s.metadata.fromCache) });
      },
      (e) => console.warn('[store] draft listen', e && e.message)
    );
  },
  /* The live site, so that a publish from the agent, another device or a script shows here. */
  fsPublishedListen(cb) {
    if (!this.fsReady()) return () => {};
    return window.fb.db.doc('content/published').onSnapshot(
      (s) => {
        if (!s.exists || (s.metadata && (s.metadata.hasPendingWrites || s.metadata.fromCache))) return;
        const d = s.data() || {};
        const publishedAt = fsTsToIso(d.updatedAt);
        if (d.content && publishedAt) cb({ content: d.content, publishedAt });
      },
      (e) => console.warn('[store] published listen', e && e.message)
    );
  },
};

function fmtRelative(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 'just now';
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + 's ago';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ago';
  const d = Math.floor(h / 24);
  if (d < 30) return d + 'd ago';
  return new Date(Date.now() - ms).toLocaleDateString();
}

const DRAFT_SECTIONS = {
  hero: 'Hero & intro', about: 'About', expertise: 'Expertise', experience: 'Work history', projects: 'Projects',
  cards: 'Education & awards', contact: 'Contact', media: 'CV & media', cosmetics: 'Appearance', bot: 'AmritBot',
};
// The sections in which the draft differs from the live site, with the page that edits each.
const SECTION_ROUTES = { experience: 'work', cosmetics: 'appearance' };
function changedSections(draft, published) {
  const [ours, live] = [contentForCompare(draft), contentForCompare(published)];
  if (!ours || !live) return [];
  const isSame = (key) => stableStringify(ours[key]) === stableStringify(live[key]);
  return Object.entries(DRAFT_SECTIONS).filter(([key]) => !isSame(key))
    .map(([key, label]) => ({ label, route: SECTION_ROUTES[key] || key }));
}
// What the owner has to know after two versions of the draft were joined.
function describeClashes(clashes) {
  const sectionOf = ({ path }) => DRAFT_SECTIONS[path[0]] || path[0];
  const both = [...new Set(clashes.filter(({ kind }) => kind === 'both').map(sectionOf))];
  const removed = clashes.filter(({ kind }) => kind !== 'both').map((one) => (one.kind === 'removed-there'
    ? `"${one.name}" (${sectionOf(one)}) was deleted elsewhere, so your last edits to it are gone.`
    : `You deleted "${one.name}" (${sectionOf(one)}) while it was edited elsewhere. It stays deleted.`));
  return [
    ...(both.length ? [`The same text was changed here and elsewhere. Yours was kept. Check: ${both.join(', ')}.`] : []),
    ...removed,
  ];
}

const BOT_NOT_SAVED = 'the bot settings were not saved. The bot still uses the old ones. Check your connection, then publish again.';
const stopped = (message) => ({ ok: false, message });

/* ---------- React hook ----------
   Single source of truth for the editing session. `update(path, value)` does
   an immutable set on a dot/array path, marks the draft dirty, and autosaves. */
function useContent() {
  const [content, setContent] = React.useState(() => Store.loadDraft());
  const [dirty, setDirty] = React.useState(false);
  const [publishedAt, setPublishedAt] = React.useState(() => Store.read('amritos.publishedAt'));
  const [draftUpdatedAt, setDraftUpdatedAt] = React.useState(() => Store.read(LS.draftUpdatedAt));
  const touchDraftUpdatedAt = React.useCallback((ts) => {
    const iso = ts || new Date().toISOString();
    Store.write(LS.draftUpdatedAt, iso);
    setDraftUpdatedAt(iso);
  }, []);
  const [publishedSnapshot, setPublishedSnapshot] = React.useState(() => mergeContentSnapshot(Store.loadPublished()));
  const [synced, setSynced] = React.useState(false); // true once Firestore draft adopted/seeded
  const [draftLoadFailed, setDraftLoadFailed] = React.useState(false); // nothing is saved until a read succeeds
  const [isBotUnsaved, setIsBotUnsaved] = React.useState(false); // published, but config/llm was not written
  const [remoteDraftNotice, setRemoteDraftNotice] = React.useState(null); // { key, lines }
  const [agentBusy, setAgentBusyState] = React.useState(false);
  const draftTimer = React.useRef(null);
  // U14 concurrency state:
  //  agentBusyRef — how many agent turns and review decisions are in flight. Autosave is
  //    paused meanwhile, so the client's stale whole-doc .set() can't clobber their write.
  //  replacingRef — publish, revert, restore or discard is running here. Remote changes and
  //    edits wait in pendingRemoteRef and queuedSyncRef until it is done.
  //  lastJsonRef  — JSON of the content we last held/saved, so the live listener
  //    can tell our own echo from a genuine remote (agent) change.
  //  pendingRemoteRef — a remote change that arrived while a field was focused; it
  //    is adopted once focus leaves (so we never stomp the value under the cursor).
  //  serverDraftUpdatedAtMsRef — last known Firestore content/draft updatedAt (precondition).
  //  savedRef — the draft as Firestore has it, as far as we know. What differs from it in
  //    contentRef is an edit that still has to be saved.
  //  sendingJsonRef — JSON of the save under way, so its echo is not taken for a remote change.
  const agentBusyRef = React.useRef(0);
  const replacingRef = React.useRef(false);
  const syncedRef = React.useRef(false);
  const draftLoadRef = React.useRef({ run: 0, base: null }); // see loadDraft
  const lastJsonRef = React.useRef('');
  const pendingRemoteRef = React.useRef(null);
  const serverDraftUpdatedAtMsRef = React.useRef(0);
  const savedRef = React.useRef(null); // { content, json }
  const sendingJsonRef = React.useRef('');
  /* Debounced fsSaveDraft can still be in flight when Publish runs; bumping
     draftSaveGenRef invalidates scheduled + completing saves so a stale write
     cannot land on Firestore after ship and revert the draft via the listener. */
  const draftSaveGenRef = React.useRef(0);
  const draftSaveInFlightRef = React.useRef(null);
  const publishInFlightRef = React.useRef(false);
  const [publishing, setPublishing] = React.useState(false);
  const [draftSyncStatus, setDraftSyncStatus] = React.useState('idle'); // idle | pending | saving | saved | error
  const draftSyncStatusRef = React.useRef('idle');
  const savedClearTimer = React.useRef(null);
  const queuedSyncRef = React.useRef(null);
  const scheduleDraftSyncRef = React.useRef(null);
  const adoptRemoteDraftRef = React.useRef(null);
  const contentRef = React.useRef(content);
  const publishedSnapshotRef = React.useRef(publishedSnapshot);
  const publishedAtRef = React.useRef(publishedAt);
  const draftUpdatedAtRef = React.useRef(draftUpdatedAt);
  // The only place that sets the content. contentRef must hold an edit at once: a save can
  // start before React renders it.
  const applyContent = React.useCallback((next) => { contentRef.current = next; setContent(next); }, []);
  // Undo and redo: each change the owner makes here is a step. What an agent turn, a review
  // decision or another device changes is none: those have their own way back.
  const historyRef = React.useRef(null);
  if (!historyRef.current) historyRef.current = window.EDIT_HISTORY.createHistory();
  const isSameEventRef = React.useRef(false);
  const [nextSteps, setNextSteps] = React.useState({ undo: null, redo: null });
  const recordEdit = React.useCallback((before, after, isAlone = false) => {
    const place = typeof window.location === 'object' ? String(window.location.hash || '').slice(1) : '';
    historyRef.current.record(before, after, { place, isAlone, isSameEvent: isSameEventRef.current });
    setNextSteps(historyRef.current.next());
    isSameEventRef.current = true; // one click can set several values
    Promise.resolve().then(() => { isSameEventRef.current = false; });
  }, []);
  const noteSaved = React.useCallback((saved, updatedAtMs) => {
    savedRef.current = { content: saved, json: contentStateJson(saved) };
    if (updatedAtMs > 0) serverDraftUpdatedAtMsRef.current = updatedAtMs;
  }, []);
  // Shows a draft that Firestore holds as it is, instead of whatever was here. Everything
  // that remembers the old one goes with it, or the next remote change would be joined
  // with, and overwritten by, the old draft.
  const holdDraft = React.useCallback((stored, updatedAtMs) => {
    const next = mergeContentSnapshot(stored);
    applyContent(next);
    Store.saveDraft(next);
    noteSaved(next, updatedAtMs);
    lastJsonRef.current = savedRef.current.json;
    queuedSyncRef.current = null;
    const waiting = pendingRemoteRef.current;
    if (waiting && waiting.updatedAtMs <= updatedAtMs) pendingRemoteRef.current = null;
    return next;
  }, [applyContent, noteSaved]);
  React.useEffect(() => { publishedSnapshotRef.current = publishedSnapshot; }, [publishedSnapshot]);
  React.useEffect(() => { publishedAtRef.current = publishedAt; }, [publishedAt]);
  React.useEffect(() => { draftUpdatedAtRef.current = draftUpdatedAt; }, [draftUpdatedAt]);
  const bumpDraftSyncStatus = React.useCallback((next) => {
    if (savedClearTimer.current) {
      clearTimeout(savedClearTimer.current);
      savedClearTimer.current = null;
    }
    draftSyncStatusRef.current = next;
    setDraftSyncStatus(next);
    if (next === 'saved') {
      savedClearTimer.current = setTimeout(() => {
        draftSyncStatusRef.current = 'idle';
        setDraftSyncStatus('idle');
      }, 2500);
    } else if (next === 'error') {
      savedClearTimer.current = setTimeout(() => {
        draftSyncStatusRef.current = 'idle';
        setDraftSyncStatus('idle');
      }, 4000);
    }
  }, []);
  const syncDraftSavingFlag = React.useCallback(() => {
    const busy = !!draftTimer.current || !!draftSaveInFlightRef.current;
    if (busy) bumpDraftSyncStatus('saving');
    else if (draftSyncStatusRef.current === 'saving') bumpDraftSyncStatus('idle');
  }, [bumpDraftSyncStatus]);
  const tryFlushQueuedSync = React.useCallback(() => {
    const next = queuedSyncRef.current;
    if (!next) return;
    if (!Store.fsReady() || !syncedRef.current || agentBusyRef.current || replacingRef.current || pendingRemoteRef.current) return;
    queuedSyncRef.current = null;
    if (scheduleDraftSyncRef.current) scheduleDraftSyncRef.current(next);
  }, []);
  // Call it with true and later with false. Autosave goes on when the last one is done.
  const setAgentBusy = React.useCallback((b) => {
    const was = agentBusyRef.current;
    agentBusyRef.current = Math.max(0, was + (b ? 1 : -1));
    setAgentBusyState(agentBusyRef.current > 0);
    if (was && !agentBusyRef.current) tryFlushQueuedSync();
  }, [tryFlushQueuedSync]);
  const trackDraftSave = React.useCallback((promise) => {
    draftSaveInFlightRef.current = promise;
    bumpDraftSyncStatus('saving');
    promise.finally(() => {
      if (draftSaveInFlightRef.current === promise) draftSaveInFlightRef.current = null;
      syncDraftSavingFlag();
    });
    return promise;
  }, [bumpDraftSyncStatus, syncDraftSavingFlag]);
  // The draft was changed somewhere else first. adoptRemoteDraft joins those changes with
  // ours and schedules a save of the result. Resolves to false when that was not possible.
  const handleSaveConflict = React.useCallback(async () => {
    const remoteDoc = await Store.fsReloadDraftDoc();
    if (!remoteDoc || !remoteDoc.content) return false;
    adoptRemoteDraftRef.current(remoteDoc.content, { updatedAtMs: remoteDoc.updatedAtMs, notify: true });
    return true;
  }, []);
  // Resolves to { ok, reason }.
  const runDraftSave = React.useCallback((canonical, saveGen) => {
    const gen = typeof saveGen === 'number' ? saveGen : draftSaveGenRef.current;
    const earlier = draftSaveInFlightRef.current;
    return trackDraftSave((async () => {
      const cancelled = { ok: false, reason: 'cancelled' };
      // One at a time: a save needs the server time that the one before it leaves behind.
      const before = earlier && await earlier.catch(() => null);
      if (before && before.reason === 'conflict') return before; // a save of the joined draft is scheduled
      if (gen !== draftSaveGenRef.current) return cancelled;
      if (!syncedRef.current || pendingRemoteRef.current) {
        queuedSyncRef.current = canonical;
        bumpDraftSyncStatus('pending');
        return { ok: false, reason: 'waiting' };
      }
      const prior = serverDraftUpdatedAtMsRef.current || 0;
      const json = contentStateJson(canonical);
      sendingJsonRef.current = json;
      const result = await Store.fsSaveDraft(canonical, prior);
      if (!result || !result.ok) {
        sendingJsonRef.current = '';
        if (gen !== draftSaveGenRef.current) return cancelled;
        if (result && result.reason === 'stale-precondition' && await handleSaveConflict()) {
          return { ok: false, reason: 'conflict' };
        }
        bumpDraftSyncStatus('error');
        return { ok: false, reason: 'failed' };
      }
      const fresh = await Store.fsReloadDraftDoc();
      // From here on savedRef knows it. Kept longer, an undo that brings this content back
      // would look like an echo.
      sendingJsonRef.current = '';
      // Someone else may have written since. Their time must not be taken for ours, or the
      // next save would write over their change.
      const isOurs = fresh && contentStateJson(fresh.content) === json;
      if (isOurs || serverDraftUpdatedAtMsRef.current === prior) noteSaved(canonical, isOurs ? fresh.updatedAtMs : 0);
      if (gen !== draftSaveGenRef.current) return cancelled;
      bumpDraftSyncStatus('saved');
      tryFlushQueuedSync();
      return { ok: true };
    })());
  }, [trackDraftSave, handleSaveConflict, bumpDraftSyncStatus, tryFlushQueuedSync, noteSaved]);
  const cancelPendingDraftSync = React.useCallback(() => {
    if (draftTimer.current) {
      clearTimeout(draftTimer.current);
      draftTimer.current = null;
    }
    draftSaveGenRef.current += 1;
    syncDraftSavingFlag();
  }, [syncDraftSavingFlag]);
  // Resolves to the result of the running save, or to null.
  const awaitInFlightDraftSave = React.useCallback(async () => {
    const p = draftSaveInFlightRef.current;
    return p ? p.catch(() => null) : null;
  }, []);
  const isEditingField = () => {
    const el = typeof document !== 'undefined' ? document.activeElement : null;
    if (!el) return false;
    // Agent composer focus must not defer server draft adoption (U14).
    if (el.closest && (el.closest('.composer') || el.closest('.agentchat') || el.closest('.agentdock'))) return false;
    const tag = (el.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  };

  // The first draft that Firestore delivers after sign-in replaces the local copy. From
  // then on Firestore is the source of truth and localStorage trails as a cache. What was
  // typed since loading began goes on top. Without this step nothing is saved.
  const openDraft = React.useCallback((stored, updatedAtMs) => {
    const { base } = draftLoadRef.current;
    draftLoadRef.current = { run: draftLoadRef.current.run + 1, base: null }; // a read under way is outdated
    const typed = mergeContentSnapshot(contentRef.current);
    const held = holdDraft(stored, updatedAtMs);
    // The time this browser remembers is that of its own last change. The draft may have
    // been changed elsewhere since, and would then look older than the live site.
    if (updatedAtMs > 0) touchDraftUpdatedAt(new Date(updatedAtMs).toISOString());
    syncedRef.current = true;
    setSynced(true);
    setDraftLoadFailed(false);
    if (!base || contentStateJson(typed) === contentStateJson(base)) {
      if (draftSyncStatusRef.current === 'pending') bumpDraftSyncStatus('idle');
      return;
    }
    const clashes = [];
    const next = mergeContentSnapshot(window.DRAFT_MERGE.mergeDraftEdits(base, typed, held, (one) => clashes.push(one)));
    applyContent(next);
    Store.saveDraft(next);
    if (clashes.length) setRemoteDraftNotice((last) => ({ key: (last ? last.key : 0) + 1, lines: describeClashes(clashes) }));
    scheduleDraftSyncRef.current(next);
  }, [holdDraft, applyContent, bumpDraftSyncStatus, touchDraftUpdatedAt]);

  // Reads the draft after sign-in, or saves the local content as the first one if there is
  // none. Also refreshes the published snapshot, so that draft-vs-live matches Firestore.
  const loadDraft = React.useCallback(async () => {
    const run = draftLoadRef.current.run + 1;
    draftLoadRef.current = { run, base: draftLoadRef.current.base || mergeContentSnapshot(contentRef.current) };
    const isOutdated = () => run !== draftLoadRef.current.run;
    const pub = await Store.loadPublishedSnapshot();
    if (pub) {
      setPublishedSnapshot(pub);
      setPublishedAt(Store.read('amritos.publishedAt'));
    }
    if (isOutdated()) return;
    let remoteDoc;
    try {
      remoteDoc = await Store.fsLoadDraftDoc();
    } catch (e) {
      console.warn('[admin] draft not loaded', e && e.message);
      if (!isOutdated()) setDraftLoadFailed(true);
      return;
    }
    if (isOutdated()) return;
    if (remoteDoc && remoteDoc.content) {
      openDraft(remoteDoc.content, remoteDoc.updatedAtMs);
      return;
    }
    draftLoadRef.current = { run, base: null };
    serverDraftUpdatedAtMsRef.current = remoteDoc ? remoteDoc.updatedAtMs : 0;
    const canonical = mergeContentSnapshot(contentRef.current);
    lastJsonRef.current = contentStateJson(canonical);
    applyContent(canonical);
    queuedSyncRef.current = null;
    syncedRef.current = true;
    setSynced(true);
    setDraftLoadFailed(false);
    if (canonical) runDraftSave(canonical, draftSaveGenRef.current);
  }, [openDraft, runDraftSave, applyContent]);

  React.useEffect(() => {
    if (!window.fb || !window.fb.auth) return;
    const unsub = window.fb.auth.onAuthStateChanged((u) => {
      if (u) { loadDraft(); return; }
      draftLoadRef.current = { run: draftLoadRef.current.run + 1, base: null };
      syncedRef.current = false;
      setSynced(false);
      setDraftLoadFailed(false);
    });
    return () => unsub();
  }, [loadDraft]);

  const draftDiffersFromPublished = React.useMemo(() => {
    if (!publishedSnapshot) return false;
    return !draftMatchesPublished(content, publishedSnapshot);
  }, [content, publishedSnapshot]);

  const draftChanges = React.useMemo(
    () => (draftDiffersFromPublished ? changedSections(content, publishedSnapshot) : []),
    [draftDiffersFromPublished, content, publishedSnapshot],
  );
  // The draft differs and the live site is the newer one: only then is syncing from live offered.
  const showSyncFromLive = draftDiffersFromPublished && !dirty && !!publishedAt && !!draftUpdatedAt
    && new Date(publishedAt).getTime() > new Date(draftUpdatedAt).getTime();
  // Every other difference is an edit that can be published, wherever it was made.
  const hasUnpublishedEdits = !!dirty || (draftDiffersFromPublished && !showSyncFromLive);

  // When draft content matches published, clear stale dirty and align timestamps.
  React.useEffect(() => {
    if (!publishedSnapshot || draftDiffersFromPublished) return;
    if (dirty) setDirty(false);
    if (publishedAt && draftUpdatedAt !== publishedAt) touchDraftUpdatedAt(publishedAt);
  }, [content, publishedSnapshot, draftDiffersFromPublished, dirty, publishedAt, draftUpdatedAt, touchDraftUpdatedAt]);

  // Debounced Firestore draft write (1s after the last edit) to avoid a write
  // per keystroke while still keeping the cross-device draft current.
  const scheduleDraftSync = React.useCallback((next) => {
    const canonical = mergeContentSnapshot(next);
    if (!canonical) return;
    bumpDraftSyncStatus('pending');
    // Queue when cloud sync is not yet possible; flush once hydration/concurrency allows.
    if (!Store.fsReady() || !syncedRef.current || agentBusyRef.current || replacingRef.current || pendingRemoteRef.current) {
      queuedSyncRef.current = canonical;
      return;
    }
    if (draftTimer.current) clearTimeout(draftTimer.current);
    // Record our own latest content so the live listener treats the resulting
    // snapshot as an echo, not a remote change (must match listener normalization).
    lastJsonRef.current = contentStateJson(canonical);
    const saveGen = draftSaveGenRef.current;
    draftTimer.current = setTimeout(() => {
      draftTimer.current = null;
      if (saveGen !== draftSaveGenRef.current) { syncDraftSavingFlag(); return; }
      if (!syncedRef.current || pendingRemoteRef.current || agentBusyRef.current || replacingRef.current) {
        queuedSyncRef.current = canonical;
        bumpDraftSyncStatus('pending');
        return;
      }
      runDraftSave(canonical, saveGen);
    }, 1000);
  }, [runDraftSave, syncDraftSavingFlag, bumpDraftSyncStatus]);
  scheduleDraftSyncRef.current = scheduleDraftSync;

  // U14 — adopt the agent's server-side draft writes into the open editor, and
  // keep the dedicated Agent page + floating dock in sync, WITHOUT stomping the
  // field the owner is actively editing.
  // Edits that are not saved yet are kept on top of the remote draft and saved after it.
  const adoptRemoteDraft = React.useCallback((remote, opts = {}) => {
    if (!remote) return;
    const updatedAtMs = opts.updatedAtMs > 0 ? opts.updatedAtMs : 0;
    if (!syncedRef.current) { openDraft(remote, updatedAtMs); return; }
    if (updatedAtMs && updatedAtMs < serverDraftUpdatedAtMsRef.current) return; // older than what we hold
    const waiting = pendingRemoteRef.current;
    if (waiting && updatedAtMs >= waiting.updatedAtMs) pendingRemoteRef.current = null;
    const theirs = mergeContentSnapshot(remote);
    const ours = mergeContentSnapshot(contentRef.current);
    const base = savedRef.current;
    noteSaved(theirs, updatedAtMs);

    // Firestore echoes / key-only diffs must not replace the editor when the
    // remote payload already matches the live published baseline.
    const pub = publishedSnapshotRef.current;
    if (pub && draftMatchesPublished(theirs, pub) && draftMatchesPublished(ours, theirs)) {
      lastJsonRef.current = savedRef.current.json;
      return;
    }
    const clashes = [];
    const next = base
      ? mergeContentSnapshot(window.DRAFT_MERGE.mergeDraftEdits(base.content, ours, theirs, (one) => clashes.push(one)))
      : theirs;
    const json = contentStateJson(next);
    lastJsonRef.current = json;
    if (json !== contentStateJson(ours)) {
      if (updatedAtMs) {
        const iso = new Date(updatedAtMs).toISOString();
        Store.write(LS.draftUpdatedAt, iso);
        setDraftUpdatedAt(iso);
      }
      Store.saveDraft(next);
      applyContent(next);
    }
    if (clashes.length || (opts.notify && json !== contentStateJson(ours))) {
      setRemoteDraftNotice((last) => ({ key: (last ? last.key : 0) + 1, lines: describeClashes(clashes) }));
    }
    // Whatever waited to be saved was based on the older draft.
    queuedSyncRef.current = null;
    if (draftTimer.current) { clearTimeout(draftTimer.current); draftTimer.current = null; }
    if (json !== savedRef.current.json) scheduleDraftSyncRef.current(next);
    else if (draftSyncStatusRef.current === 'pending') bumpDraftSyncStatus('idle');
  }, [applyContent, noteSaved, bumpDraftSyncStatus, openDraft]);
  adoptRemoteDraftRef.current = adoptRemoteDraft;

  /* Saves every pending edit now. Call it right before the server changes the draft, and
     call setAgentBusy(true) as soon as it resolves: later edits then wait for the result.
     Pausing autosave alone would queue the old draft and write it over that change.
     -> { ok, message } */
  const flushDraftNow = React.useCallback(async () => {
    const failures = {
      conflict: 'Your draft was changed somewhere else, so both versions were joined. Check it, then try again.',
      waiting: 'A newer version of your draft is loading. Try again in a moment.',
      cancelled: 'Your draft was replaced while it was being saved. Check it, then try again.',
      failed: 'Your latest edits could not be saved, so nothing else was changed. Check your connection, then try again.',
    };
    const stop = (message) => ({ ok: false, message });
    const blocker = () => {
      if (publishInFlightRef.current) return 'Your site is being published. Try again when that is done.';
      if (replacingRef.current) return 'Your draft is being replaced. Try again when that is done.';
      if (agentBusyRef.current) return 'The draft is being changed right now. Try again in a moment.';
      if (!Store.fsReady() || !syncedRef.current) return 'Your draft has not loaded yet. Try again in a moment.';
      return pendingRemoteRef.current ? failures.waiting : null;
    };
    // Each round saves what was typed during the round before it.
    for (let round = 0; round < 6; round += 1) {
      const running = draftSaveInFlightRef.current;
      const earlier = running && await running.catch(() => null);
      if (earlier && earlier.reason === 'conflict') return stop(failures.conflict);
      const reason = blocker();
      if (reason) return stop(reason);
      if (draftSaveInFlightRef.current) continue;

      if (draftTimer.current) { clearTimeout(draftTimer.current); draftTimer.current = null; }
      queuedSyncRef.current = null; // contentRef holds the same or newer
      const canonical = mergeContentSnapshot(contentRef.current);
      const json = contentStateJson(canonical);
      if (savedRef.current && json === savedRef.current.json) {
        syncDraftSavingFlag();
        if (draftSyncStatusRef.current === 'pending') bumpDraftSyncStatus('idle');
        return { ok: true, message: '' };
      }
      lastJsonRef.current = json;
      const result = await runDraftSave(canonical, draftSaveGenRef.current);
      if (!result.ok) return stop(failures[result.reason]);
    }
    return stop('Your draft is still being edited. Try again when you are done.');
  }, [runDraftSave, syncDraftSavingFlag, bumpDraftSyncStatus]);

  React.useEffect(() => {
    Store._draftAdopter = adoptRemoteDraft;
    return () => { Store._draftAdopter = null; };
  }, [adoptRemoteDraft]);

  React.useEffect(() => {
    if (!window.fb || !window.fb.auth) return;
    let unsub = null;
    const unsubAuth = window.fb.auth.onAuthStateChanged((u) => {
      if (unsub) { unsub(); unsub = null; }
      if (!u) return;
      unsub = Store.fsDraftListen(({ content: remote, updatedAtMs, isFromCache }) => {
        if (!syncedRef.current) { // the cache may be old: only the server's answer opens the draft
          if (remote && !isFromCache) adoptRemoteDraft(remote, { updatedAtMs });
          return;
        }
        if (!remote || (updatedAtMs && updatedAtMs < serverDraftUpdatedAtMsRef.current)) return;
        const json = contentStateJson(remote);
        // Our own save. By now lastJsonRef may hold what was typed after it.
        const isEcho = [lastJsonRef.current, sendingJsonRef.current, savedRef.current && savedRef.current.json].includes(json);
        if (isEcho) {
          const pub = publishedSnapshotRef.current;
          const pubAt = publishedAtRef.current;
          // Without a time it is a local write that the server has not confirmed.
          if (updatedAtMs) noteSaved(mergeContentSnapshot(remote), updatedAtMs);
          if (pub && pubAt && draftMatchesPublished(remote, pub) && draftUpdatedAtRef.current !== pubAt) {
            touchDraftUpdatedAt(pubAt);
          }
          return;
        }
        // Defer adoption while a field is focused so we never replace the value
        // under the cursor; the flush interval below picks it up on blur/idle.
        if (isEditingField() || replacingRef.current) {
          pendingRemoteRef.current = { content: remote, updatedAtMs };
          if (draftTimer.current) { clearTimeout(draftTimer.current); draftTimer.current = null; syncDraftSavingFlag(); }
          if (queuedSyncRef.current) bumpDraftSyncStatus('pending');
          return;
        }
        // While busy, the change is one that was asked for here.
        adoptRemoteDraft(remote, { updatedAtMs, notify: !agentBusyRef.current });
      });
    });
    // Flush a deferred remote change once the owner stops editing.
    const flush = setInterval(() => {
      if (pendingRemoteRef.current && !isEditingField() && !replacingRef.current) {
        const r = pendingRemoteRef.current; pendingRemoteRef.current = null;
        adoptRemoteDraft(r.content, { updatedAtMs: r.updatedAtMs, notify: true });
        tryFlushQueuedSync();
      }
    }, 1200);
    return () => { if (unsub) unsub(); unsubAuth(); clearInterval(flush); };
  }, [adoptRemoteDraft, bumpDraftSyncStatus, syncDraftSavingFlag, tryFlushQueuedSync, noteSaved]);

  const setAt = React.useCallback((path, value) => {
    const keys = Array.isArray(path) ? path : String(path).split('.');
    // Path-only immutable update: only the spine to the edited leaf is copied;
    // sibling branches keep their identity. Avoids deep-cloning the whole tree
    // on every keystroke (huge for autosave perf) and prevents a stray
    // non-serializable value anywhere else in state from breaking edits.
    const copyIn = (node, depth) => {
      if (depth === keys.length) return value;
      const k = keys[depth];
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') return node;
      const child = node && typeof node === 'object' && !Array.isArray(node) ? Reflect.get(node, k) : undefined;
      const base = node && typeof node === 'object' && !Array.isArray(node) ? { ...node } : {};
      Reflect.set(base, k, copyIn(child, depth + 1));
      return base;
    };
    const next = copyIn(contentRef.current, 0);
    recordEdit(contentRef.current, next);
    Store.saveDraft(next);
    applyContent(next);
    setDirty(true);
    touchDraftUpdatedAt();
    scheduleDraftSync(next);
  }, [scheduleDraftSync, touchDraftUpdatedAt, applyContent, recordEdit]);

  const replace = React.useCallback((next) => {
    applyContent(next); Store.saveDraft(next); setDirty(true); touchDraftUpdatedAt(); scheduleDraftSync(next);
  }, [scheduleDraftSync, touchDraftUpdatedAt, applyContent]);

  // `which` is 'undo' or 'redo'. -> { ok, message, step }
  const takeStep = React.useCallback((which) => {
    if (replacingRef.current) return stopped('The draft is being changed right now. Try again in a moment.');
    const moved = historyRef.current[which](contentRef.current);
    setNextSteps(historyRef.current.next());
    if (!moved) return stopped(`Nothing to ${which}.`);
    if (!moved.content) return stopped('That was changed again somewhere else, so it stays as it is.');
    replace(moved.content);
    return { ok: true, message: '', step: moved.step };
  }, [replace]);
  const latestContent = React.useCallback(() => contentRef.current, []);

  // For what replaces the whole draft here: publish, revert, restore and discard. Lets a
  // running save finish and stops scheduled ones. Edits and remote changes that come in
  // meanwhile are taken up afterwards. `work` is told whether that save found a change made
  // elsewhere: it was joined in just now, and the owner has not seen it.
  // -> { ok, message }, from `work` or because the draft is in use
  const replaceDraft = React.useCallback(async (work) => {
    if (!syncedRef.current) return stopped('Your draft has not loaded yet. Try again in a moment.');
    if (replacingRef.current || agentBusyRef.current) return stopped('The draft is being changed right now. Try again in a moment.');
    replacingRef.current = true;
    try {
      const before = await awaitInFlightDraftSave();
      cancelPendingDraftSync();
      return await work({ isJoined: !!before && before.reason === 'conflict' });
    } finally {
      replacingRef.current = false;
      if (pendingRemoteRef.current && pendingRemoteRef.current.updatedAtMs < serverDraftUpdatedAtMsRef.current) pendingRemoteRef.current = null;
      const waiting = pendingRemoteRef.current;
      if (waiting && !isEditingField()) {
        pendingRemoteRef.current = null;
        adoptRemoteDraft(waiting.content, { updatedAtMs: waiting.updatedAtMs, notify: true });
      } else if (savedRef.current && contentStateJson(contentRef.current) !== savedRef.current.json) {
        scheduleDraftSync(contentRef.current);
      } else if (!waiting) {
        queuedSyncRef.current = null;
        if (draftSyncStatusRef.current === 'pending') bumpDraftSyncStatus('idle');
      }
    }
  }, [awaitInFlightDraftSave, cancelPendingDraftSync, adoptRemoteDraft, scheduleDraftSync, bumpDraftSyncStatus]);

  const showPublished = React.useCallback((published, ts) => {
    publishedSnapshotRef.current = published;
    publishedAtRef.current = ts;
    setPublishedSnapshot(published);
    setPublishedAt(ts);
    Store.publish(published);
    Store.write('amritos.publishedAt', ts);
  }, []);

  // A publish from elsewhere. One made here shows its result itself, see publish().
  React.useEffect(() => {
    if (!window.fb || !window.fb.auth) return;
    let unsub = null;
    const unsubAuth = window.fb.auth.onAuthStateChanged((u) => {
      if (unsub) { unsub(); unsub = null; }
      if (!u) return;
      unsub = Store.fsPublishedListen(({ content: live, publishedAt: ts }) => {
        if (publishInFlightRef.current || replacingRef.current) return;
        const known = publishedAtRef.current;
        if (known && new Date(ts).getTime() <= new Date(known).getTime()) return;
        const snap = canonicalPublishedFromDraft(live);
        publishedSnapshotRef.current = snap;
        publishedAtRef.current = ts;
        setPublishedSnapshot(snap);
        setPublishedAt(ts);
        Store.write(LS.published, snap);
        Store.write('amritos.publishedAt', ts);
      });
    });
    return () => { if (unsub) unsub(); unsubAuth(); };
  }, []);

  // -> { ok, message }
  const publish = React.useCallback(async () => {
    const joined = 'Not published. Your draft was changed somewhere else, so both versions were joined. Check it, then publish again.';
    if (publishInFlightRef.current) return stopped('Your site is being published already.');
    publishInFlightRef.current = true;
    setPublishing(true);
    try {
      return await replaceDraft(async ({ isJoined }) => {
        if (isJoined) return stopped(joined);
        const snap = mergeContentSnapshot(contentRef.current);
        const own = snap && canonicalPublishedFromDraft(snap);
        if (!own) return stopped('Publish failed. Reload this page, then try again.');
        sendingJsonRef.current = contentStateJson(snap);
        lastJsonRef.current = sendingJsonRef.current;
        // What is typed from now on is an edit on top of what was sent.
        const result = await Store.fsPublish(snap, serverDraftUpdatedAtMsRef.current || 0, () => noteSaved(snap, 0));
        if (!result.ok) {
          sendingJsonRef.current = '';
          if (result.reason === 'stale-precondition' && await handleSaveConflict()) {
            return stopped(joined);
          }
          return stopped('Publish failed. Check your connection, then try again.');
        }
        const pubDoc = await Store.fsLoadPublishedDoc();
        const freshDraft = await Store.fsReloadDraftDoc();
        sendingJsonRef.current = '';
        const pubAt = (pubDoc && pubDoc.publishedAt) || new Date().toISOString();
        showPublished(canonicalPublishedFromDraft(pubDoc && pubDoc.content) || own, pubAt);
        if (freshDraft && freshDraft.content) adoptRemoteDraft(freshDraft.content, { updatedAtMs: freshDraft.updatedAtMs, notify: true });
        const isAll = draftMatchesPublished(contentRef.current, own);
        touchDraftUpdatedAt(isAll ? pubAt : undefined);
        setDirty(!isAll);
        setIsBotUnsaved(!result.isBotSaved);
        return { ok: true, message: result.isBotSaved ? '' : `Your site is published, but ${BOT_NOT_SAVED}` };
      });
    } catch (e) {
      console.warn('[admin] publish failed', e && e.message);
      return stopped('Publish failed. Check your connection, then try again.');
    } finally {
      publishInFlightRef.current = false;
      setPublishing(false);
    }
  }, [replaceDraft, handleSaveConflict, showPublished, noteSaved, touchDraftUpdatedAt, adoptRemoteDraft]);

  const reset = React.useCallback(() => {
    const def = Store.resetDraft();
    applyContent(def); setDirty(true); touchDraftUpdatedAt(); scheduleDraftSync(def);
  }, [scheduleDraftSync, touchDraftUpdatedAt, applyContent]);

  // Copy the live PUBLISHED snapshot into draft (localStorage + Firestore),
  // overwriting every in-progress edit. Prefers Firestore when signed in.
  // Preserves bot LLM apiKeys — the public published doc is key-stripped.
  // A change made elsewhere that has not arrived here yet is kept: the save then finds the
  // conflict and joins it.
  const discardDraft = React.useCallback(async () => {
    return replaceDraft(async ({ isJoined }) => {
      if (isJoined) return stopped('Nothing was discarded. Your draft was changed somewhere else, so both versions were joined. Check it, then try again.');
      const base = await Store.loadPublishedSnapshot();
      if (!base) return stopped('Nothing was changed. The published site could not be found.');
      cancelPendingDraftSync();
      queuedSyncRef.current = null;
      pendingRemoteRef.current = null;
      const merged = mergeDraftApiKeys(base, contentRef.current);
      recordEdit(contentRef.current, merged, true);
      applyContent(merged);
      Store.saveDraft(merged);
      lastJsonRef.current = contentStateJson(merged);
      const pubSnap = canonicalPublishedFromDraft(base) || base;
      publishedSnapshotRef.current = pubSnap;
      setPublishedSnapshot(pubSnap);
      Store.clearPreview();
      setDirty(false);
      if (publishedAtRef.current) touchDraftUpdatedAt(publishedAtRef.current);
      await runDraftSave(merged, draftSaveGenRef.current); // tried again below when it fails
      return { ok: true, message: '' };
    });
  }, [replaceDraft, cancelPendingDraftSync, applyContent, touchDraftUpdatedAt, runDraftSave, recordEdit]);

  const previewDraft = React.useCallback(() => { Store.setPreview(contentRef.current); }, []);

  // Activate the bot/key config for the live proxy without a full publish —
  // writes the private config/llm doc. Accepts an explicit content snapshot
  // (used by the Providers tab to avoid a stale-state race). Returns success.
  // Before the draft has loaded, the content here may be an old copy.
  const saveLLMConfig = React.useCallback(async (explicit) => {
    const ok = syncedRef.current && await Store.fsSaveLLMConfig(explicit || contentRef.current);
    if (ok) setIsBotUnsaved(false);
    return ok;
  }, []);

  /* publish() cancels/awaits draft autosave internally — don't block the button on draft sync UI. */
  const canPublish = (hasUnpublishedEdits || isBotUnsaved) && !publishing;
  const draftSaving = draftSyncStatus === 'pending' || draftSyncStatus === 'saving';

  // Both replace the draft in Firestore first. Edits that were not saved by then, and those
  // typed while it runs, are dropped: the owner asked for the other version. For the same
  // reason a change that was joined in just before does not stop them, and none of it can
  // go live: the site gets the chosen version, or stays as it is.
  const revertToPublishedVersion = React.useCallback((versionId) => replaceDraft(async () => {
    const result = await Store.fsRevertToPublishedVersion(versionId);
    if (!result.ok && result.reason !== 'draft') return stopped('Nothing was changed. Check your connection, then try again.');
    const ts = result.publishedAt || new Date().toISOString();
    showPublished(canonicalPublishedFromDraft(result.content) || result.content, ts);
    setIsBotUnsaved(!result.isBotSaved);
    if (!result.ok) {
      return stopped('Your live site was changed to that version, but your draft was not.'
        + `${result.isBotSaved ? '' : ' The bot settings were not saved either.'} Check your connection, then press Sync from live or Discard to change the draft too.`);
    }
    holdDraft(result.draftContent || result.content, result.draftUpdatedAtMs);
    setDirty(false);
    touchDraftUpdatedAt(ts);
    return { ok: true, message: result.isBotSaved ? '' : `Your site was reverted, but ${BOT_NOT_SAVED}` };
  }), [replaceDraft, showPublished, holdDraft, touchDraftUpdatedAt]);

  const revertDraftFromArchive = React.useCallback(() => replaceDraft(async () => {
    const result = await Store.fsRestoreDraftFromArchive();
    if (!result.ok) {
      return stopped(['no-archive', 'empty-archive'].includes(result.error)
        ? 'Nothing was changed. There is no draft archive to restore.'
        : 'Nothing was changed. Check your connection, then try again.');
    }
    const before = contentRef.current;
    const held = holdDraft(result.content, result.updatedAtMs);
    recordEdit(before, held, true);
    setDirty(!draftMatchesPublished(held, publishedSnapshotRef.current));
    touchDraftUpdatedAt();
    return { ok: true, message: '' };
  }), [replaceDraft, holdDraft, touchDraftUpdatedAt, recordEdit]);

  return {
    content, setAt, replace, takeStep, nextSteps, latestContent, publish, reset, discardDraft, syncDraftFromPublished: discardDraft, previewDraft,
    dirty, hasUnpublishedEdits, showSyncFromLive, draftDiffersFromPublished, draftChanges, draftUpdatedAt,
    publishedSnapshot, publishedAt, setDirty, synced, draftLoadFailed, retryDraftLoad: loadDraft, remoteDraftNotice,
    saveLLMConfig, agentBusy, setAgentBusy, adoptRemoteDraft, flushDraftNow,
    publishing, draftSaving, draftSyncStatus, canPublish, revertToPublishedVersion, revertDraftFromArchive,
  };
}

function useVersionHistory(synced) {
  const [draftArchive, setDraftArchive] = React.useState(null);
  const [publishedVersions, setPublishedVersions] = React.useState([]);

  React.useEffect(() => {
    if (!synced || !Store.fsReady()) {
      setDraftArchive(null);
      setPublishedVersions([]);
      return undefined;
    }
    const unsubs = [
      window.fb.db.doc('content/draft_archive').onSnapshot(
        (snap) => setDraftArchive(snap.exists ? { id: snap.id, ...snap.data() } : null),
        () => setDraftArchive(null),
      ),
      window.fb.db.collection('content/published/versions').orderBy('publishedAt', 'desc').limit(MAX_PUBLISHED_VERSIONS)
        .onSnapshot(
          (snap) => setPublishedVersions(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
          () => setPublishedVersions([]),
        ),
    ];
    return () => unsubs.forEach((u) => { try { u(); } catch (e) { /* noop */ } });
  }, [synced]);

  return { draftArchive, publishedVersions };
}

/* ---------- Analytics hook (real-time, Firestore-backed) ----------
   Live snapshot listeners on stats/global, events (head), and stats_daily keep
   Overview + Analytics current while signed in. Scroll pagination on Analytics
   appends older event pages via one-shot .get() reads. Re-attaches on sign-in. */
const EVENTS_PAGE = 20; // live head size + each scroll page (cost-bounded)

function useAnalytics() {
  const [counters, setCounters] = React.useState(null);
  const [guests, setGuests] = React.useState({ totals: {}, rows: [] });
  const [liveEvents, setLiveEvents] = React.useState([]);
  const [olderEvents, setOlderEvents] = React.useState([]);
  const [daily, setDaily] = React.useState([]);
  const [timeTick, setTimeTick] = React.useState(0); // re-render relative timestamps
  const liveTailSnapRef = React.useRef(null);        // oldest doc in the live head
  const olderTailSnapRef = React.useRef(null);       // cursor after scroll pages
  const loadingRef = React.useRef(false);            // guards against overlapping scroll loads
  const [eventsDone, setEventsDone] = React.useState(false);
  const [eventsLoading, setEventsLoading] = React.useState(false);

  const recent = React.useMemo(() => {
    const seen = new Set();
    const out = [];
    for (const ev of liveEvents.concat(olderEvents)) {
      const k = ev.id || String(ev.at && ev.at.seconds) + ev.type;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(ev);
    }
    return out;
  }, [liveEvents, olderEvents]);

  // Drop scroll-appended pages; the live head listener keeps the top current.
  const resetActivityPagination = React.useCallback(() => {
    setOlderEvents([]);
    olderTailSnapRef.current = null;
    setEventsDone(liveEvents.length < EVENTS_PAGE);
  }, [liveEvents.length]);

  // Manual refresh — same as resetting pagination (live head is already subscribed).
  const refreshEvents = React.useCallback(() => { resetActivityPagination(); }, [resetActivityPagination]);

  // Append the NEXT page (scroll-driven). No-op once the feed is exhausted.
  const loadMoreEvents = React.useCallback(async () => {
    if (loadingRef.current || eventsDone) return;
    const cursor = olderTailSnapRef.current || liveTailSnapRef.current;
    if (!cursor && !liveEvents.length) return;
    loadingRef.current = true; setEventsLoading(true);
    const { rows, cursor: nextCursor, done } = await Store.fsEventsPage(cursor, EVENTS_PAGE);
    setOlderEvents((prev) => prev.concat(rows));
    olderTailSnapRef.current = nextCursor;
    setEventsDone(done);
    loadingRef.current = false; setEventsLoading(false);
  }, [eventsDone, liveEvents.length]);

  React.useEffect(() => {
    if (!window.fb || !window.fb.auth) return;
    let u1 = null; let u2 = null; let u3 = null; let u4 = null; let tickId = null;
    const unsubAuth = window.fb.auth.onAuthStateChanged((u) => {
      if (u1) { u1(); u1 = null; }
      if (u2) { u2(); u2 = null; }
      if (u3) { u3(); u3 = null; }
      if (u4) { u4(); u4 = null; }
      if (tickId) { clearInterval(tickId); tickId = null; }
      if (u) {
        u1 = Store.fsStatsListen(setCounters);
        u2 = Store.fsEventsListen(EVENTS_PAGE, (rows, oldestSnap) => {
          setLiveEvents(rows);
          liveTailSnapRef.current = oldestSnap;
          setEventsLoading(false);
          if (!olderTailSnapRef.current) setEventsDone(rows.length < EVENTS_PAGE);
        });
        u3 = Store.fsDailyListen(30, setDaily);
        u4 = Store.fsGuestsListen(100, setGuests);
        tickId = setInterval(() => setTimeTick((t) => t + 1), 30000);
      } else {
        setCounters(null); setGuests({ totals: {}, rows: [] }); setLiveEvents([]); setOlderEvents([]); setDaily([]);
        liveTailSnapRef.current = null; olderTailSnapRef.current = null;
        setEventsDone(false);
      }
    });
    return () => {
      if (u1) u1(); if (u2) u2(); if (u3) u3(); if (u4) u4();
      if (tickId) clearInterval(tickId);
      unsubAuth();
    };
  }, []);

  const refreshDaily = React.useCallback(async () => {
    try { setDaily(await Store.fsDailyRange(30)); } catch (e) {}
  }, []);

  const c = counters || {};
  const history = daily.slice(-14).map((d) => d.views || 0);
  const projAgg = {};
  daily.forEach((d) => {
    const bp = d.byProject || {};
    for (const k in bp) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      Reflect.set(projAgg, k, (Reflect.get(projAgg, k) || 0) + Reflect.get(bp, k));
    }
  });
  const topProjects = Object.entries(projAgg).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, opens]) => ({ name, opens }));
  const evMs = (ev) => (ev.at && ev.at.toMillis ? ev.at.toMillis() : (ev.at && ev.at.seconds ? ev.at.seconds * 1000 : Date.now()));
  const guestList = React.useMemo(() => {
    void timeTick;
    const { totals, rows } = guests;
    return {
      total: totals.last || 0, returning: totals.returning || 0, visits: totals.visits || 0,
      rows: rows.map((g) => ({
        number: g.number, visits: g.visits, chats: g.chats || 0,
        where: [g.city, g.country].filter(Boolean).join(', ') || 'Unknown place',
        source: g.source || '', when: fmtRelative(Date.now() - g.lastSeen.toMillis()),
      })),
    };
  }, [guests, timeTick]);

  const activity = React.useMemo(() => {
    void timeTick; // tick every 30s so "Nm ago" stays fresh without new events
    return recent.map((ev) => {
      const meta = ev.meta || {};
      let what = ev.type;
      if (ev.type === 'view') what = 'Page view';
      else if (ev.type === 'cv:download') what = 'CV downloaded' + (meta.variant ? ' (' + meta.variant + ')' : '');
      else if (ev.type === 'bot:chat') what = 'amrit-bot chat' + (meta.command ? ' · /' + meta.command : '');
      else if (ev.type === 'project:open') what = 'Opened · ' + (meta.title || meta.id || 'project');
      else if (ev.type === 'social:click') what = 'Social · ' + (meta.label || '');
      else if (ev.type === 'link:click') what = 'Link · ' + (meta.label || meta.href || '');
      else if (ev.type === 'cta:click') what = 'CTA · ' + (meta.label || '');
      const where = [ev.guest ? 'guest' + ev.guest : '', [ev.city, ev.country].filter(Boolean).join(', ') || (ev.source || 'visitor')].filter(Boolean).join(' · ');
      return { when: fmtRelative(Date.now() - evMs(ev)), what, who: where, type: ev.type, city: ev.city || null, region: ev.region || null, country: ev.country || null };
    });
  }, [recent, timeTick]);
  const totalEvents = ['views', 'cvDownloads', 'botChats', 'projectOpens', 'socialClicks', 'linkClicks', 'ctaClicks']
    .reduce((s, k) => s + (Reflect.get(c, k) || 0), 0);

  return { ready: counters != null,
    pageViews: c.views || 0, cvDownloads: c.cvDownloads || 0, botChats: c.botChats || 0, projectOpens: c.projectOpens || 0,
    socialClicks: c.socialClicks || 0, linkClicks: c.linkClicks || 0, ctaClicks: c.ctaClicks || 0,
    history, topProjects, activity, guests: guestList, totalEvents, daily, recent, counters: c, refreshDaily,
    loadMoreEvents, refreshEvents, resetActivityPagination, eventsDone, eventsLoading,
  };
}

/* Custom vibe edit UI states (Appearance editor + live preview semantics).
   applied — slot loaded, cosmetics match last saved baseline
   editing — pencil edit mode on a slot, no unsaved cosmetic changes
   dirty-new — cosmetics differ from baseline, not editing a slot → save as new
   dirty-editing — editing a slot with unsaved changes → save updates slot */
const CUSTOM_VIBE_UI = {
  APPLIED: 'applied',
  EDITING: 'editing',
  DIRTY_NEW: 'dirty-new',
  DIRTY_EDITING: 'dirty-editing',
  /* Display-only selection sentinel — never persisted as cosmetics.vibe */
  UNSAVED_ID: 'unsaved',
};

function snapshotCosForCompare(cos) {
  const schema = window.SHARED_SCHEMA || {};
  return schema.snapshotCosmetics ? schema.snapshotCosmetics(cos) : (cos || {});
}

function cosmeticsSnapshotsEqual(a, b) {
  return JSON.stringify(snapshotCosForCompare(a)) === JSON.stringify(snapshotCosForCompare(b));
}

function getCustomVibeUiState(cosmetics, editingCustomId, baselineSnapshot) {
  const cos = cosmetics && typeof cosmetics === 'object' ? cosmetics : {};
  const baseline = baselineSnapshot || snapshotCosForCompare(cos);
  const dirty = !cosmeticsSnapshotsEqual(cos, baseline);
  if (editingCustomId) return dirty ? CUSTOM_VIBE_UI.DIRTY_EDITING : CUSTOM_VIBE_UI.EDITING;
  return dirty ? CUSTOM_VIBE_UI.DIRTY_NEW : CUSTOM_VIBE_UI.APPLIED;
}

function getCustomVibeDisplayId(cosmetics, editingCustomId, baselineSnapshot) {
  const state = getCustomVibeUiState(cosmetics, editingCustomId, baselineSnapshot);
  if (state === CUSTOM_VIBE_UI.DIRTY_NEW || state === CUSTOM_VIBE_UI.DIRTY_EDITING) {
    return CUSTOM_VIBE_UI.UNSAVED_ID;
  }
  const cos = cosmetics && typeof cosmetics === 'object' ? cosmetics : {};
  return typeof cos.vibe === 'string' ? cos.vibe : 'classic';
}

/* Remove a custom vibe slot; reset to classic preset when the deleted slot was active. */
function deleteCustomVibeSlot(cosmetics, slotId) {
  const schema = window.SHARED_SCHEMA || {};
  const coerce = schema.coerceCustomVibes ? schema.coerceCustomVibes.bind(schema) : (v) => (Array.isArray(v) ? v : []);
  const cos = cosmetics && typeof cosmetics === 'object' ? cosmetics : {};
  const slots = coerce(cos.customVibes);
  const nextSlots = slots.filter((s) => s && s.id !== slotId);
  if (nextSlots.length === slots.length) return null;

  let next = { ...cos, customVibes: nextSlots };
  if (cos.vibe === slotId) {
    const classic = schema.getVibe ? schema.getVibe('classic') : null;
    if (classic && classic.cos) {
      next = { ...next, ...classic.cos, vibe: 'classic', customVibes: nextSlots };
    } else {
      next.vibe = 'classic';
    }
  }
  return next;
}

window.ADMIN_STORE = {
  Store, buildDefaultContent, useContent, useAnalytics, useVersionHistory, LLM_PROVIDERS, LS,
  contentFingerprint, contentForCompare, draftMatchesPublished, mergeDraftApiKeys, canonicalPublishedFromDraft, fsTsToIso, MAX_PUBLISHED_VERSIONS,
  CUSTOM_VIBE_UI, snapshotCosForCompare, cosmeticsSnapshotsEqual, getCustomVibeUiState, getCustomVibeDisplayId, deleteCustomVibeSlot,
};
