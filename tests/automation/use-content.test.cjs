// The draft of the admin while the server changes it too: the real useContent hook, with
// a small stand-in for React and for Firestore.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

const PUBLIC = join(__dirname, '../../public');
const STORE = transformSync(readFileSync(join(PUBLIC, 'admin/store.jsx'), 'utf8'), { loader: 'jsx' }).code;
const settle = async () => { for (let i = 0; i < 40; i += 1) await new Promise(setImmediate); };

/* ---------- stand-ins ---------- */

// Hooks of one component. Effects run after each render, as React does it.
function fakeReact() {
  const cells = [];
  let at = 0;
  let isStale = false;
  const cell = (make) => { const i = at++; if (!cells[i]) cells[i] = make(); return cells[i]; };
  const isChanged = (old, deps) => !old || !deps || deps.some((dep, i) => !Object.is(dep, old[i]));
  const memo = (make, deps) => {
    const c = cell(() => ({}));
    if (isChanged(c.deps, deps)) Object.assign(c, { value: make(), deps });
    return c.value;
  };
  const React = {
    useState: (initial) => {
      const c = cell(() => ({ value: typeof initial === 'function' ? initial() : initial }));
      c.set ||= (next) => {
        const value = typeof next === 'function' ? next(c.value) : next;
        if (!Object.is(value, c.value)) { c.value = value; isStale = true; }
      };
      return [c.value, c.set];
    },
    useRef: (value) => cell(() => ({ current: value })),
    useMemo: memo,
    useCallback: (fn, deps) => memo(() => fn, deps),
    useEffect: (run, deps) => { const c = cell(() => ({})); c.next = { run, deps }; },
  };
  const render = (hook) => {
    let result;
    do {
      isStale = false;
      at = 0;
      result = hook();
      for (const c of cells) {
        if (!c.next) continue;
        const { run, deps } = c.next;
        c.next = null;
        if (isChanged(c.deps, deps)) { if (c.stop) c.stop(); c.deps = deps; c.stop = run(); }
      }
    } while (isStale);
    return result;
  };
  return { React, render };
}

// One document per path. `hold('set')` makes the next writes wait until the returned
// function is called; `fail` makes them throw. `failOn` does so for one path, and
// `after` runs when a write is done, before the writer goes on. `failRead` makes reads and
// listeners of one path fail, `isOffline` answers from a cache that has nothing. With
// `isEchoFirst` the listeners hear of a write before the writer does; Firestore gives no order.
function fakeFirestore(docs) {
  let clock = 1000;
  const listeners = [];
  const state = { docs, gate: null, fail: false, isEchoFirst: false, failOn: '', failRead: '', isOffline: false, after: null, writes: 0 };
  const stamp = (data) => ({ ...structuredClone(data), updatedAt: { toMillis: ((ms) => () => ms)(clock += 10) } });
  const snapOf = (path) => {
    const found = state.isOffline ? undefined : docs[path];
    return { exists: !!found, data: () => found, metadata: { fromCache: state.isOffline, hasPendingWrites: false } };
  };
  const write = (path, { updatedAt, ...data }) => {
    docs[path] = stamp(data);
    state.writes += 1;
    listeners.filter((one) => one.path === path).forEach(({ cb }) => {
      const tell = () => { if (state.failRead !== path) cb(snapOf(path)); };
      if (state.isEchoFirst) tell(); else setImmediate(tell);
    });
  };
  const sent = async () => {
    if (state.gate) await state.gate;
    if (state.fail) throw new Error('offline');
  };
  const doc = (path) => ({
    path,
    get: async () => {
      if (state.failRead === path) throw new Error('unavailable');
      return snapOf(path);
    },
    set: async (data) => {
      await sent();
      if (state.failOn === path) throw new Error('denied');
      write(path, data);
      if (state.after) await state.after(path);
    },
    onSnapshot: (cb) => { listeners.push({ path, cb }); setImmediate(() => { if (state.failRead !== path) cb(snapOf(path)); }); return () => {}; },
  });
  let lastId = 0;
  const collection = (path) => {
    const query = {
      orderBy: () => query, limit: () => query, doc: (id) => doc(`${path}/${id || `auto${lastId += 1}`}`),
      get: async () => {
        const found = Object.keys(docs).filter((key) => key.startsWith(path + '/')).map((key) => ({ ...snapOf(key), id: key.split('/').pop(), ref: doc(key) }));
        return { empty: !found.length, size: found.length, docs: found, forEach: (run) => found.forEach(run) };
      },
    };
    return query;
  };
  Object.assign(state, {
    server: write, // a change made by the server or another device
    hold() { let open; state.gate = new Promise((resolve) => { open = resolve; }); return () => { state.gate = null; open(); }; },
    db: {
      doc,
      collection,
      batch: () => {
        const writes = [];
        return {
          set: (ref, data) => writes.push(() => write(ref.path, data)),
          update: (ref, data) => writes.push(() => Object.assign(docs[ref.path], data)),
          delete: (ref) => { delete docs[ref.path]; },
          commit: async () => { await sent(); writes.forEach((run) => run()); },
        };
      },
      runTransaction: async (work) => {
        await sent();
        if (state.onTransaction) state.onTransaction(state);
        const writes = [];
        const result = await work({ get: async (ref) => snapOf(ref.path), set: (ref, data) => writes.push([ref.path, data]) });
        writes.forEach(([path, data]) => write(path, data));
        return result;
      },
    },
  });
  return state;
}

const START = { hero: { name: 'Old', line: 'x' }, projects: [{ id: 'p1', title: 'One', tags: [] }] };
const APPROVED = { id: 'new', title: 'Approved', tags: [] };

// `local` is the copy in this browser. `state` sets the stand-in for Firestore before sign-in.
async function openAdmin({ draft = START, published = START, isEchoFirst = false, local, stored = {}, state = {}, isLoaded = true, ...docs } = {}) {
  const server = fakeFirestore({
    ...(draft && { 'content/draft': { content: structuredClone(draft), updatedAt: { toMillis: () => 900 } } }),
    'content/published': { content: structuredClone(published), updatedAt: { toMillis: () => 800 } },
    ...docs,
  });
  Object.assign(server, { isEchoFirst }, state);
  const storage = new Map(local ? [['amritos.draft', JSON.stringify(local)]] : []);
  Object.entries(stored).forEach(([key, value]) => storage.set(key, JSON.stringify(value)));
  const timers = new Map();
  let lastTimer = 0;
  const { React, render } = fakeReact();
  const fb = {
    db: server.db, serverTimestamp: () => null,
    auth: { currentUser: { getIdToken: async () => 'T' }, onAuthStateChanged: (cb) => { setImmediate(() => cb({})); return () => {}; } },
  };
  const window = { fb, PORTFOLIO_DEFAULTS: {}, PORTFOLIO_DATA: {}, LLM_PROVIDERS: [] };
  const context = vm.createContext({
    window, React, structuredClone, console: { ...console, warn() {} },
    document: { get activeElement() { return admin.focused; } },
    localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) },
    setTimeout: (run, ms) => { timers.set(lastTimer += 1, { run, ms }); return lastTimer; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (run) => { admin.everyFewSeconds = run; return 0; },
    clearInterval: () => {},
    fetch: (...args) => admin.fetch(...args),
  });
  const admin = {
    server, focused: null, Store: null, fetch: null,
    // Moves the clock that the admin code sees.
    wait: (ms) => vm.runInContext(`{ const now = Date.now; Date.now = () => now() + ${ms}; }`, context),
    get hook() { return render(window.ADMIN_STORE.useContent); },
    get draft() { return server.docs['content/draft'].content; },
    get hero() { return admin.hook.content.hero.name; },
    get projects() { return Array.from(admin.hook.content.projects, ({ id }) => id); },
    type: (name) => admin.hook.setAt('hero.name', name),
    // Lets the 1-second autosave timer fire.
    async autosave() {
      for (const [id, { run, ms }] of [...timers]) if (ms === 1000) { timers.delete(id); run(); }
      await settle();
    },
    approveOnServer: () => server.server('content/draft', { content: { ...admin.draft, projects: [APPROVED, ...admin.draft.projects] } }),
    // The order the Review page uses.
    async change(call) {
      const flushed = await admin.hook.flushDraftNow();
      if (!flushed.ok) return flushed;
      admin.hook.setAgentBusy(true);
      try {
        await call();
        const { content, updatedAt } = server.docs['content/draft'];
        admin.hook.adoptRemoteDraft(content, { updatedAtMs: updatedAt.toMillis() });
      } finally {
        admin.hook.setAgentBusy(false);
      }
      return flushed;
    },
  };
  window.window = window;
  for (const file of ['shared-schema.js', 'admin/draft-merge.js', 'admin/edit-history.js']) vm.runInContext(readFileSync(join(PUBLIC, file), 'utf8'), context);
  vm.runInContext(STORE, context);
  admin.Store = window.ADMIN_STORE.Store;
  admin.hook;
  await settle();
  assert.equal(admin.hook.synced, isLoaded);
  return admin;
}

// Firestore gives no order between the listener and the answer to a write, so each test
// runs in both.
const shared = (name, run) => [false, true].forEach((isEchoFirst) => {
  test(`${name} (echo ${isEchoFirst ? 'first' : 'last'})`, () => run((options) => openAdmin({ ...options, isEchoFirst })));
});

/* ---------- flushDraftNow ---------- */

shared('an edit typed just before is saved at once, and approving keeps it', async (open) => {
  const admin = await open();
  admin.type('Typed');
  const flushed = await admin.change(async () => { assert.equal(admin.draft.hero.name, 'Typed'); admin.approveOnServer(); });
  assert.equal(flushed.ok, true);
  await admin.autosave();
  assert.deepEqual([admin.draft.hero.name, admin.draft.projects.map(({ id }) => id)], ['Typed', ['new', 'p1']]);
  assert.deepEqual([admin.hero, admin.projects], ['Typed', ['new', 'p1']]);
});

shared('without edits nothing is written', async (open) => {
  const admin = await open();
  assert.equal((await admin.hook.flushDraftNow()).ok, true);
  assert.equal(admin.server.writes, 0);
});

shared('several edits in one event are all saved', async (open) => {
  const admin = await open();
  const { setAt, flushDraftNow } = admin.hook;
  setAt('hero.name', 'Typed');
  setAt('hero.line', 'too');
  assert.equal((await flushDraftNow()).ok, true);
  assert.deepEqual(admin.draft.hero, { name: 'Typed', line: 'too' });
});

shared('an edit made while a save is on its way is saved as well', async (open) => {
  const admin = await open();
  const release = admin.server.hold();
  admin.type('First');
  await admin.autosave(); // on its way now
  admin.type('Second');
  const flushing = admin.hook.flushDraftNow();
  await settle();
  release();
  assert.equal((await flushing).ok, true);
  assert.deepEqual([admin.draft.hero.name, admin.hero], ['Second', 'Second']);
  await settle();
  assert.equal(admin.hero, 'Second'); // the echo of the first save does not bring it back
});

shared('the echo of an own save does not hold up later edits in a focused field', async (open) => {
  const admin = await open();
  admin.focused = { tagName: 'INPUT' };
  const release = admin.server.hold();
  admin.type('First');
  await admin.autosave();
  admin.type('Second');
  release();
  await settle();
  await admin.autosave();
  assert.deepEqual([admin.draft.hero.name, admin.hero], ['Second', 'Second']);
});

shared('a failed save stops, keeps the edit, and the next try saves it', async (open) => {
  const admin = await open();
  admin.server.fail = true;
  admin.type('Typed');
  await admin.autosave(); // fails in the background
  let called = false;
  const flushed = await admin.change(async () => { called = true; });
  assert.equal(flushed.ok, false);
  assert.match(flushed.message, /could not be saved/);
  assert.deepEqual([called, admin.hero, admin.draft.hero.name], [false, 'Typed', 'Old']);
  admin.server.fail = false;
  assert.equal((await admin.hook.flushDraftNow()).ok, true);
  assert.equal(admin.draft.hero.name, 'Typed');
});

shared('a conflict stops and keeps both changes', async (open) => {
  const admin = await open();
  admin.focused = { tagName: 'INPUT' }; // the change from elsewhere is not taken over yet
  admin.server.docs['content/draft'] = { content: { ...START, projects: [APPROVED, ...START.projects] }, updatedAt: { toMillis: () => 5000 } };
  admin.type('Typed');
  const flushed = await admin.hook.flushDraftNow();
  assert.equal(flushed.ok, false);
  assert.match(flushed.message, /joined/);
  assert.deepEqual([admin.hero, admin.projects], ['Typed', ['new', 'p1']]);
  await admin.autosave();
  assert.deepEqual([admin.draft.hero.name, admin.draft.projects.length], ['Typed', 2]);
  assert.equal((await admin.hook.flushDraftNow()).ok, true);
});

shared('a newer draft that waits to be taken over stops it, and nothing typed is lost', async (open) => {
  const admin = await open();
  admin.focused = { tagName: 'TEXTAREA' };
  admin.type('Typed');
  admin.approveOnServer();
  await settle();
  const flushed = await admin.hook.flushDraftNow();
  assert.equal(flushed.ok, false);
  assert.match(flushed.message, /newer version/);
  admin.focused = null;
  admin.everyFewSeconds();
  assert.deepEqual([admin.hero, admin.projects], ['Typed', ['new', 'p1']]);
  await admin.autosave();
  assert.deepEqual([admin.draft.hero.name, admin.draft.projects.length], ['Typed', 2]);
});

shared('publishing in progress stops it', async (open) => {
  const admin = await open();
  admin.type('Typed');
  const release = admin.server.hold();
  const publishing = admin.hook.publish();
  assert.match((await admin.hook.flushDraftNow()).message, /being published/);
  release();
  assert.equal((await publishing).ok, true);
  assert.equal((await admin.hook.flushDraftNow()).ok, true);
  assert.equal(admin.server.docs['content/published'].content.hero.name, 'Typed');
});

/* ---------- while the server works ---------- */

for (const isFocused of [false, true]) {
  shared(`an edit typed while approving is kept, and so is the project (${isFocused ? 'focused' : 'unfocused'} field)`, async (open) => {
    const admin = await open();
    admin.focused = isFocused ? { tagName: 'INPUT' } : null;
    await admin.change(async () => {
      admin.type('While approving');
      admin.approveOnServer();
      await settle(); // the listener hears of it before the answer arrives
      admin.type('While approving!');
    });
    await admin.autosave();
    assert.deepEqual([admin.hero, admin.projects], ['While approving!', ['new', 'p1']]);
    assert.deepEqual([admin.draft.hero.name, admin.draft.projects.length], ['While approving!', 2]);
  });
}

shared('an edit typed while a request fails is still saved', async (open) => {
  const admin = await open();
  await admin.change(async () => { admin.type('Typed'); });
  await admin.autosave();
  assert.equal(admin.draft.hero.name, 'Typed');
});

shared('publishing and a second change wait while the server changes the draft', async (open) => {
  const admin = await open();
  await admin.change(async () => {
    assert.match((await admin.hook.publish()).message, /being changed/);
    assert.match((await admin.hook.flushDraftNow()).message, /being changed/);
  });
});

shared('an undo that makes the draft equal to the site takes the project out for good', async (open) => {
  const admin = await open();
  await admin.change(async () => admin.approveOnServer());
  await settle();
  assert.deepEqual(admin.projects, ['new', 'p1']);
  await admin.change(async () => { admin.server.server('content/draft', { content: structuredClone(START) }); await settle(); });
  assert.deepEqual(admin.projects, ['p1']);
  admin.type('Later');
  await admin.autosave();
  assert.deepEqual([admin.draft.hero.name, admin.draft.projects.length], ['Later', 1]);
});

shared('an undo right after publishing is taken over although the listener is paused', async (open) => {
  const admin = await open();
  await admin.change(async () => admin.approveOnServer());
  assert.equal((await admin.hook.publish()).ok, true);
  await admin.change(async () => { admin.server.server('content/draft', { content: structuredClone(START) }); await settle(); });
  assert.deepEqual(admin.projects, ['p1']);
});

shared('an undo that brings back exactly what was saved last is not taken for an echo', async (open) => {
  const admin = await open();
  admin.type('Typed');
  await admin.change(async () => admin.approveOnServer());
  await admin.change(async () => {
    admin.server.server('content/draft', { content: { ...START, hero: { ...START.hero, name: 'Typed' } } });
    await settle();
  });
  await admin.autosave();
  assert.deepEqual([admin.projects, admin.draft.projects.length, admin.hero], [['p1'], 1, 'Typed']);
});

/* ---------- replacing the whole draft ---------- */

const version = (content) => ({ content, isCurrent: false, publishedAt: { toMillis: () => 100 } });
const OLD = { hero: { name: 'Version', line: 'x' }, projects: [{ id: 'p0', title: 'Zero', tags: [] }] };
const VERSIONS = { 'content/published/versions/v1': version(OLD), 'content/draft_archive': { content: OLD } };
const replacements = [
  ['revert to a published version', (admin) => admin.hook.revertToPublishedVersion('v1')],
  ['restore of the archive', (admin) => admin.hook.revertDraftFromArchive()],
];

for (const [name, replace] of replacements) {
  shared(`after a ${name}, a change made elsewhere is not written over`, async (open) => {
    const admin = await open(VERSIONS);
    admin.type('Before');
    await admin.autosave();
    assert.equal((await replace(admin)).ok, true);
    await settle();
    admin.approveOnServer();
    await settle();
    await admin.autosave();
    assert.deepEqual([admin.hero, admin.projects], ['Version', ['new', 'p0']]);
    assert.deepEqual([admin.draft.hero.name, admin.draft.projects.length], ['Version', 2]);
  });

  shared(`a ${name} drops an edit that is not saved, on the screen and in Firestore`, async (open) => {
    const admin = await open(VERSIONS);
    admin.type('Unsaved');
    assert.equal((await replace(admin)).ok, true);
    await settle();
    await admin.autosave();
    assert.deepEqual([admin.hero, admin.draft.hero.name, admin.projects], ['Version', 'Version', ['p0']]);
    admin.type('Next');
    await admin.autosave();
    assert.deepEqual([admin.hero, admin.draft.hero.name], ['Next', 'Next']);
  });

  shared(`a failed ${name} keeps an edit that is not saved`, async (open) => {
    const admin = await open();
    admin.type('Unsaved');
    assert.equal((await replace(admin)).ok, false);
    await admin.autosave();
    assert.deepEqual([admin.hero, admin.draft.hero.name], ['Unsaved', 'Unsaved']);
  });
}

shared('discarding drops unpublished edits, and keeps a change made elsewhere', async (open) => {
  const admin = await open();
  admin.type('Saved');
  await admin.autosave();
  admin.type('Unsaved');
  admin.server.docs['content/draft'] = { content: { ...admin.draft, projects: [APPROVED, ...START.projects] }, updatedAt: { toMillis: () => 5000 } }; // not heard of yet
  assert.equal((await admin.hook.discardDraft()).ok, true);
  await admin.autosave();
  assert.deepEqual([admin.hero, admin.projects], ['Old', ['new', 'p1']]);
  assert.deepEqual([admin.draft.hero.name, admin.draft.projects.length], ['Old', 2]);
  admin.server.server('content/draft', { content: { ...admin.draft, projects: START.projects } });
  await settle();
  await admin.autosave();
  assert.deepEqual([admin.projects, admin.draft.projects.length, admin.hero], [['p1'], 1, 'Old']);
});

shared('replacing the draft waits while the server changes it', async (open) => {
  const admin = await open(VERSIONS);
  await admin.change(async () => {
    for (const [, replace] of replacements) assert.match((await replace(admin)).message, /being changed/);
    assert.match((await admin.hook.discardDraft()).message, /being changed/);
  });
  assert.equal(admin.server.writes, 0);
});

/* ---------- publishing ---------- */

shared('an edit typed while publishing stays on the screen and is saved', async (open) => {
  const admin = await open();
  admin.type('Published');
  const release = admin.server.hold();
  const publishing = admin.hook.publish();
  await settle();
  admin.type('Typed meanwhile');
  release();
  assert.equal((await publishing).ok, true);
  assert.equal(admin.hero, 'Typed meanwhile');
  assert.equal(admin.hook.hasUnpublishedEdits, true);
  await admin.autosave();
  assert.deepEqual([admin.hero, admin.draft.hero.name, admin.server.docs['content/published'].content.hero.name], ['Typed meanwhile', 'Typed meanwhile', 'Published']);
});

shared('a change made elsewhere while publishing is taken over', async (open) => {
  const admin = await open();
  admin.type('Published');
  admin.server.after = async (path) => { if (path === 'content/published') admin.approveOnServer(); };
  assert.equal((await admin.hook.publish()).ok, true);
  await settle();
  await admin.autosave();
  assert.deepEqual([admin.hero, admin.projects, admin.draft.projects.length], ['Published', ['new', 'p1'], 2]);
});

shared('publishing stops when the draft was changed elsewhere, and joins both', async (open) => {
  const admin = await open();
  admin.type('Typed');
  admin.server.docs['content/draft'] = { content: { ...START, projects: [APPROVED, ...START.projects] }, updatedAt: { toMillis: () => 5000 } };
  const { ok, message } = await admin.hook.publish();
  assert.deepEqual([ok, /joined/.test(message)], [false, true]);
  assert.equal(admin.server.docs['content/published'].content.hero.name, 'Old');
  await admin.autosave();
  assert.deepEqual([admin.draft.hero.name, admin.draft.projects.length], ['Typed', 2]);
  assert.equal((await admin.hook.publish()).ok, true);
});

shared('a write that fails is not called published', async (open) => {
  const admin = await open();
  admin.type('Typed');
  admin.server.failOn = 'content/published';
  assert.match((await admin.hook.publish()).message, /Publish failed/);
  assert.equal(admin.hook.publishedSnapshot.hero.name, 'Old');
  admin.server.failOn = '';
  await admin.autosave();
  assert.equal((await admin.hook.publish()).ok, true);
  assert.equal(admin.server.docs['content/published'].content.hero.name, 'Typed');
});

const addElsewhere = (admin) => admin.server.server('content/draft', { content: { ...START, projects: [APPROVED, ...START.projects] } });

for (const isHeardFirst of [false, true]) {
  shared(`publishing stops when the autosave it waits for finds a change made elsewhere (${isHeardFirst ? 'heard of before' : 'not heard of before'})`, async (open) => {
    const admin = await open();
    const release = admin.server.hold();
    admin.type('Typed');
    await admin.autosave(); // on its way
    let publishing;
    if (isHeardFirst) { addElsewhere(admin); publishing = admin.hook.publish(); } else { publishing = admin.hook.publish(); addElsewhere(admin); }
    await settle();
    release();
    const { ok, message } = await publishing;
    assert.deepEqual([ok, /^Not published.*joined.*publish again/.test(message)], [false, true]);
    assert.deepEqual(admin.server.docs['content/published'].content, START);
    await settle();
    await admin.autosave();
    assert.deepEqual([admin.hero, admin.projects, admin.draft.projects.length], ['Typed', ['new', 'p1'], 2]);
    assert.equal((await admin.hook.publish()).ok, true);
    assert.equal(admin.server.docs['content/published'].content.projects.length, 2);
  });
}

shared('discarding stops when the autosave it waits for finds a change made elsewhere', async (open) => {
  const admin = await open();
  const release = admin.server.hold();
  admin.type('Typed');
  await admin.autosave();
  const discarding = admin.hook.discardDraft();
  addElsewhere(admin);
  release();
  const { ok, message } = await discarding;
  assert.deepEqual([ok, /^Nothing was discarded.*joined/.test(message)], [false, true]);
  await admin.autosave();
  assert.deepEqual([admin.hero, admin.projects, admin.draft.projects.length], ['Typed', ['new', 'p1'], 2]);
});

for (const [name, replace] of replacements) {
  shared(`a ${name} goes on when the autosave it waits for finds a change made elsewhere`, async (open) => {
    const admin = await open(VERSIONS);
    const release = admin.server.hold();
    admin.type('Typed');
    await admin.autosave();
    const replacing = replace(admin);
    addElsewhere(admin);
    release();
    assert.equal((await replacing).ok, true);
    await settle();
    await admin.autosave();
    assert.deepEqual([admin.hero, admin.projects, admin.draft.hero.name, admin.draft.projects.length], ['Version', ['p0'], 'Version', 1]);
  });
}

shared('entries added here are not doubled when only the second half of publishing fails', async (open) => {
  const admin = await open({ draft: WITH_QA, published: WITH_QA });
  admin.hook.setAt('bot.qa', [...WITH_QA.bot.qa, qa('three', '3')]);
  admin.server.failOn = 'content/published';
  const release = admin.server.hold();
  const publishing = admin.hook.publish();
  await settle();
  admin.hook.setAt('bot.qa', [...WITH_QA.bot.qa, qa('three', '3 and more')]);
  release();
  assert.equal((await publishing).ok, false);
  await settle();
  await admin.autosave();
  await admin.autosave();
  const expected = [...WITH_QA.bot.qa, qa('three', '3 and more')];
  assert.deepEqual(JSON.parse(JSON.stringify([admin.hook.content.bot.qa, admin.draft.bot.qa])), [expected, expected]);
});

shared('bot settings that were not saved are named, and publishing again saves them', async (open) => {
  const admin = await open();
  admin.type('Typed');
  admin.server.failOn = 'config/llm';
  const { ok, message } = await admin.hook.publish();
  assert.deepEqual([ok, /is published, but the bot settings were not saved/.test(message)], [true, true]);
  assert.equal(admin.server.docs['content/published'].content.hero.name, 'Typed');
  assert.equal(admin.hook.canPublish, true);
  admin.server.failOn = '';
  assert.deepEqual({ ...await admin.hook.publish() }, { ok: true, message: '' });
  assert.ok(admin.server.docs['config/llm']);
  assert.equal(admin.hook.canPublish, false);
});

/* ---------- a revert that is only half done ---------- */

shared('a revert that changed the site but not the draft says so', async (open) => {
  const admin = await open(VERSIONS);
  admin.server.failOn = 'content/draft';
  const { ok, message } = await admin.hook.revertToPublishedVersion('v1');
  assert.deepEqual([ok, /live site was changed.*draft was not/.test(message)], [false, true]);
  assert.deepEqual([admin.server.docs['content/published'].content.hero.name, admin.hook.publishedSnapshot.hero.name], ['Version', 'Version']);
  assert.deepEqual([admin.hero, admin.draft.hero.name], ['Old', 'Old']);
  admin.server.failOn = '';
  assert.ok(admin.hook.showSyncFromLive || admin.hook.hasUnpublishedEdits); // one of the two buttons is there
  assert.equal((await admin.hook.syncDraftFromPublished()).ok, true);
  assert.deepEqual([admin.hero, admin.draft.hero.name], ['Version', 'Version']);
});

shared('a revert that could not save the bot settings says so', async (open) => {
  const admin = await open(VERSIONS);
  admin.server.failOn = 'config/llm';
  const { ok, message } = await admin.hook.revertToPublishedVersion('v1');
  assert.deepEqual([ok, /bot settings were not saved/.test(message), admin.hero], [true, true, 'Version']);
});

for (const [name, replace] of replacements) {
  shared(`a ${name} changes nothing when the draft cannot be read`, async (open) => {
    const admin = await open(VERSIONS);
    admin.server.failRead = 'content/draft';
    const { ok, message } = await replace(admin);
    assert.deepEqual([ok, /Nothing was changed/.test(message)], [false, true]);
    assert.equal(admin.server.writes, 0);
  });
}

/* ---------- a draft that could not be read at sign-in ---------- */

const LOCAL = { hero: { name: 'Stale copy', line: 'x' }, projects: [] };
const UNREADABLE = { local: LOCAL, isLoaded: false, state: { failRead: 'content/draft' } };

shared('without a draft in Firestore the local copy is saved there', async (open) => {
  const admin = await open({ draft: null, local: LOCAL });
  assert.equal(admin.draft.hero.name, 'Stale copy');
  assert.equal(admin.hook.draftLoadFailed, false);
});

shared('a draft that cannot be read at sign-in is never written over', async (open) => {
  const admin = await open(UNREADABLE);
  assert.deepEqual([admin.hook.draftLoadFailed, admin.server.writes], [true, 0]);
  admin.type('Typed');
  await admin.autosave();
  for (const call of ['publish', 'flushDraftNow', 'discardDraft', 'revertDraftFromArchive']) {
    const { ok, message } = await admin.hook[call]();
    assert.deepEqual([call, ok, /has not loaded/.test(message)], [call, false, true]);
  }
  assert.equal(await admin.hook.saveLLMConfig(), false);
  await admin.hook.retryDraftLoad();
  await admin.autosave();
  assert.deepEqual([admin.hook.synced, admin.hook.draftLoadFailed, admin.server.writes, admin.draft.hero.name], [false, true, 0, 'Old']);
});

shared('after trying again the real draft counts, with what was typed meanwhile on top', async (open) => {
  const admin = await open(UNREADABLE);
  admin.type('Typed');
  admin.server.failRead = '';
  await admin.hook.retryDraftLoad();
  assert.deepEqual([admin.hook.synced, admin.hook.draftLoadFailed, admin.hero, admin.projects], [true, false, 'Typed', ['p1']]);
  await admin.autosave();
  assert.deepEqual([admin.draft.hero.name, admin.draft.projects.length], ['Typed', 1]);
});

shared('trying again without edits writes nothing', async (open) => {
  const admin = await open(UNREADABLE);
  admin.server.failRead = '';
  await admin.hook.retryDraftLoad();
  await admin.autosave();
  assert.deepEqual([admin.hero, admin.projects, admin.server.writes], ['Old', ['p1'], 0]);
});

shared('the listener loads the draft too when the read failed', async (open) => {
  const admin = await open(UNREADABLE);
  admin.type('Typed');
  admin.server.failRead = '';
  admin.approveOnServer();
  await settle();
  await admin.autosave();
  assert.deepEqual([admin.hook.synced, admin.hook.draftLoadFailed, admin.projects, admin.draft.hero.name, admin.draft.projects.length], [true, false, ['new', 'p1'], 'Typed', 2]);
});

shared('an empty answer from the cache while offline does not count as "no draft"', async (open) => {
  const admin = await open({ local: LOCAL, isLoaded: false, state: { isOffline: true } });
  assert.deepEqual([admin.hook.draftLoadFailed, admin.server.writes, admin.draft.hero.name], [true, 0, 'Old']);
});

shared('a draft created elsewhere right after "no draft" was read is not written over', async (open) => {
  let isTold = false;
  const admin = await open({ draft: null, local: LOCAL, state: { onTransaction(server) { if (!isTold) { isTold = true; server.docs['content/draft'] = { content: START, updatedAt: { toMillis: () => 5000 } }; } } } });
  await admin.autosave();
  assert.ok(admin.draft.projects.some(({ id }) => id === 'p1'));
});

/* ---------- several at once ---------- */

shared('autosave waits until the last of two server changes is done', async (open) => {
  const admin = await open();
  admin.hook.setAgentBusy(true); // agent turn
  admin.hook.setAgentBusy(true); // review decision
  admin.type('Typed');
  admin.hook.setAgentBusy(false);
  await admin.autosave();
  assert.deepEqual([admin.server.writes, admin.hook.agentBusy], [0, true]);
  admin.hook.setAgentBusy(false);
  await admin.autosave();
  assert.deepEqual([admin.draft.hero.name, admin.hook.agentBusy], ['Typed', false]);
});

const qa = (q, a) => ({ qs: [q], as: [a] });
const WITH_QA = { ...START, bot: { qa: [qa('one', '1'), qa('two', '2')] } };

shared('a question added elsewhere while another is edited here is kept', async (open) => {
  const admin = await open({ draft: WITH_QA, published: WITH_QA });
  admin.hook.setAt('bot.qa', [qa('one', 'typed'), qa('two', '2')]);
  admin.server.server('content/draft', { content: { ...WITH_QA, bot: { qa: [...WITH_QA.bot.qa, qa('three', '3')] } } });
  await settle();
  await admin.autosave();
  const expected = [qa('one', 'typed'), qa('two', '2'), qa('three', '3')];
  assert.deepEqual(JSON.parse(JSON.stringify([admin.hook.content.bot.qa, admin.draft.bot.qa])), [expected, expected]);
  assert.deepEqual([...admin.hook.remoteDraftNotice.lines], []);
});

shared('the notice names what was changed on both sides, and a deleted project', async (open) => {
  const two = { ...START, projects: [...START.projects, { id: 'p2', title: 'Two', tags: [] }] };
  const admin = await open({ draft: two, published: two });
  admin.type('Mine');
  admin.hook.setAt('projects', [two.projects[0], { ...two.projects[1], desc: 'typed' }]);
  admin.server.server('content/draft', { content: { hero: { name: 'Theirs', line: 'x' }, projects: START.projects } });
  await settle();
  const { lines } = admin.hook.remoteDraftNotice;
  assert.equal(lines.length, 2);
  assert.match(lines[0], /Yours was kept. Check: Hero & intro\./);
  assert.match(lines[1], /"Two" \(Projects\) was deleted elsewhere/);
  assert.deepEqual([admin.hero, admin.projects], ['Mine', ['p1']]);
});

/* ---------- a draft changed outside this browser ---------- */

const status = ({ hook }) => [hook.draftDiffersFromPublished, hook.hasUnpublishedEdits, hook.canPublish, hook.showSyncFromLive];
const [IN_SYNC, UNPUBLISHED, LIVE_IS_NEWER] = [[false, false, false, false], [true, true, true, false], [true, false, false, true]];
const NEW_TEXT = { ...START, hero: { name: 'New text', line: 'x' } };
const at = (ms) => new Date(ms).toISOString();

shared('a draft changed on the server while the admin was closed can be published', async (open) => {
  // This browser last saw the draft and the site equal, at the last publish.
  const admin = await open({ draft: NEW_TEXT, stored: { 'amritos.publishedAt': at(800), 'amritos.draftUpdatedAt': at(800) } });
  assert.deepEqual(status(admin), UNPUBLISHED);
  const changes = () => JSON.parse(JSON.stringify(admin.hook.draftChanges));
  assert.deepEqual(changes(), [{ label: 'Hero & intro', route: 'hero' }]);
  assert.equal((await admin.hook.publish()).ok, true);
  await settle();
  assert.equal(admin.server.docs['content/published'].content.hero.name, 'New text');
  assert.deepEqual(changes(), []);
  assert.deepEqual(status(admin), IN_SYNC);
});

shared('the time of the last publish comes from the server too', async (open) => {
  const admin = await open({ draft: NEW_TEXT, stored: { 'amritos.publishedAt': at(5000), 'amritos.draftUpdatedAt': at(5000) } });
  assert.deepEqual(status(admin), UNPUBLISHED);
});

shared('publishing and changing the draft on the server shows in an open admin', async (open) => {
  const admin = await open();
  assert.deepEqual(status(admin), IN_SYNC);
  admin.server.server('content/draft', { content: NEW_TEXT });
  await settle();
  assert.deepEqual(status(admin), UNPUBLISHED);
  admin.server.server('content/published', { content: NEW_TEXT });
  await settle();
  assert.deepEqual(status(admin), IN_SYNC);
});

shared('only a site newer than the draft offers to sync from live', async (open) => {
  const admin = await open();
  admin.server.server('content/published', { content: NEW_TEXT });
  await settle();
  assert.deepEqual(status(admin), LIVE_IS_NEWER);
});

/* ---------- an agent request that is dropped ---------- */

test('a dropped agent request says what is known, by how long it took', async () => {
  const admin = await openAdmin();
  const dropAfter = (ms) => { admin.fetch = async () => { admin.wait(ms); throw new TypeError('Failed to fetch'); }; };
  dropAfter(61e3);
  const late = await admin.Store.agentTurn({ message: 'go' });
  assert.equal(late.error, 'connection-lost');
  assert.match(late.message, /may still be working/);
  assert.match(late.message, /Press Retry.*does not run twice/);
  assert.doesNotMatch(late.message, /deploy|reach/);
  assert.equal((await admin.Store.automation('runWorkflow')).error, 'unreachable'); // the other pages have their own words
  dropAfter(1e3);
  const early = await admin.Store.agentTurn({ message: 'go', requestId: 'id-1' });
  assert.equal(early.error, 'unreachable');
  assert.match(early.message, /press Retry.*does not run twice/);
});

test('only the server can mark an answer as the end of the turn', async () => {
  const admin = await openAdmin();
  const answer = (status, body) => { admin.fetch = async () => ({ ok: status < 400, status, text: async () => JSON.stringify(body) }); return admin.Store.agentTurn({ message: 'go', requestId: 'id-1' }); };
  assert.equal((await answer(502, { error: 'provider-error', message: 'Down', isFinal: true })).isFinal, true);
  for (const [status, error] of [[403, 'forbidden'], [500, 'internal'], [202, 'still-working']]) assert.equal((await answer(status, { error })).isFinal, undefined);
});

test('a message carries its request ID, and Undo names the turn', async () => {
  const admin = await openAdmin();
  const sent = [];
  admin.fetch = async (_, { body }) => { sent.push(JSON.parse(body)); throw new TypeError('Failed to fetch'); };
  await admin.Store.agentTurn({ message: 'go', requestId: 'id-1' });
  await admin.Store.agentUndo('default', 'turn_1');
  await admin.Store.agentRevertPath('default', 'turn_1', 'hero.title');
  assert.equal(sent[0].requestId, 'id-1');
  assert.deepEqual(sent.slice(1), [
    { action: 'undo', chatId: 'default', turnId: 'turn_1' },
    { action: 'revert-path', chatId: 'default', turnId: 'turn_1', path: 'hero.title' },
  ]);
});

shared('what a turn commits after its request was dropped is joined with later edits', async (open) => {
  const admin = await open();
  await admin.hook.flushDraftNow();
  admin.hook.setAgentBusy(true);
  admin.hook.setAgentBusy(false); // dropped, while the server goes on
  admin.type('Typed after');
  admin.approveOnServer(); // stands for the commit of the turn
  await admin.autosave();
  await admin.autosave();
  assert.deepEqual([admin.draft.hero.name, admin.draft.projects.map(({ id }) => id)], ['Typed after', ['new', 'p1']]);
  assert.deepEqual([admin.hero, admin.projects], ['Typed after', ['new', 'p1']]);
});

/* ---------- undo and redo ---------- */

shared('an undo is saved like an edit, and a redo brings it back', async (open) => {
  const admin = await open();
  const first = admin.hero;
  admin.type('Typed');
  await admin.autosave();
  assert.equal(admin.hook.takeStep('undo').ok, true);
  assert.equal(admin.hero, first);
  await admin.autosave();
  assert.equal(admin.draft.hero.name, first);
  assert.equal(admin.hook.takeStep('redo').ok, true);
  await admin.autosave();
  assert.deepEqual([admin.hero, admin.draft.hero.name], ['Typed', 'Typed']);
  assert.equal(admin.hook.takeStep('redo').ok, false);
});

shared('an undo after an approval keeps the approved project', async (open) => {
  const admin = await open();
  const first = admin.hero;
  admin.type('Typed');
  await admin.change(async () => admin.approveOnServer());
  assert.equal(admin.hook.takeStep('undo').ok, true);
  await admin.autosave();
  assert.deepEqual([admin.hero, admin.projects], [first, ['new', 'p1']]);
  assert.deepEqual(admin.draft.projects.map(({ id }) => id), ['new', 'p1']);
  assert.equal(admin.hook.nextSteps.undo, null);
});

shared('a discard can be taken back', async (open) => {
  const admin = await open();
  admin.type('Typed');
  await admin.autosave();
  assert.equal((await admin.hook.discardDraft()).ok, true);
  assert.notEqual(admin.hero, 'Typed');
  assert.equal(admin.hook.takeStep('undo').ok, true);
  await admin.autosave();
  assert.deepEqual([admin.hero, admin.draft.hero.name], ['Typed', 'Typed']);
});
