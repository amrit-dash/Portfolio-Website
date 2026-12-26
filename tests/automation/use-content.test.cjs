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
// function is called; `fail` makes them throw. With `isEchoFirst` the listeners hear of a write
// before the writer does; Firestore gives no order.
function fakeFirestore(docs) {
  let clock = 1000;
  const listeners = [];
  const state = { docs, gate: null, fail: false, isEchoFirst: false, writes: 0 };
  const stamp = (data) => ({ ...structuredClone(data), updatedAt: { toMillis: ((ms) => () => ms)(clock += 10) } });
  const snapOf = (path) => ({ exists: !!docs[path], data: () => docs[path] });
  const write = (path, { updatedAt, ...data }) => {
    docs[path] = stamp(data);
    state.writes += 1;
    listeners.filter((one) => one.path === path).forEach(({ cb }) => {
      const tell = () => cb(snapOf(path));
      if (state.isEchoFirst) tell(); else setImmediate(tell);
    });
  };
  const sent = async () => {
    if (state.gate) await state.gate;
    if (state.fail) throw new Error('offline');
  };
  const doc = (path) => ({
    path,
    get: async () => snapOf(path),
    set: async (data) => { await sent(); write(path, data); },
    onSnapshot: (cb) => { listeners.push({ path, cb }); setImmediate(() => cb(snapOf(path))); return () => {}; },
  });
  const empty = { empty: true, size: 0, docs: [], forEach() {} };
  const query = { get: async () => empty, orderBy: () => query, limit: () => query, doc: () => doc('x') };
  Object.assign(state, {
    server: write, // a change made by the server or another device
    hold() { let open; state.gate = new Promise((resolve) => { open = resolve; }); return () => { state.gate = null; open(); }; },
    db: {
      doc,
      collection: () => query,
      batch: () => ({ set() {}, update() {}, delete() {}, commit: async () => {} }),
      runTransaction: async (work) => {
        await sent();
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

async function open({ draft = START, published = START } = {}) {
  const server = fakeFirestore({
    'content/draft': { content: structuredClone(draft), updatedAt: { toMillis: () => 900 } },
    'content/published': { content: structuredClone(published), updatedAt: { toMillis: () => 800 } },
  });
  const storage = new Map();
  const timers = new Map();
  let lastTimer = 0;
  const { React, render } = fakeReact();
  const fb = {
    db: server.db, serverTimestamp: () => null,
    auth: { currentUser: {}, onAuthStateChanged: (cb) => { setImmediate(() => cb({})); return () => {}; } },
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
  });
  const admin = {
    server, focused: null,
    get hook() { return render(window.ADMIN_STORE.useContent); },
    get draft() { return server.docs['content/draft'].content; },
    get hero() { return admin.hook.content.hero.name; },
    get projects() { return admin.hook.content.projects.map(({ id }) => id); },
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
  for (const file of ['shared-schema.js', 'admin/draft-merge.js']) vm.runInContext(readFileSync(join(PUBLIC, file), 'utf8'), context);
  vm.runInContext(STORE, context);
  admin.hook;
  await settle();
  assert.equal(admin.hook.synced, true);
  return admin;
}

/* ---------- flushDraftNow ---------- */

test('an edit typed just before is saved at once, and approving keeps it', async () => {
  const admin = await open();
  admin.type('Typed');
  const flushed = await admin.change(async () => { assert.equal(admin.draft.hero.name, 'Typed'); admin.approveOnServer(); });
  assert.equal(flushed.ok, true);
  await admin.autosave();
  assert.deepEqual([admin.draft.hero.name, admin.draft.projects.map(({ id }) => id)], ['Typed', ['new', 'p1']]);
  assert.deepEqual([admin.hero, admin.projects], ['Typed', ['new', 'p1']]);
});

test('without edits nothing is written', async () => {
  const admin = await open();
  assert.equal((await admin.hook.flushDraftNow()).ok, true);
  assert.equal(admin.server.writes, 0);
});

test('several edits in one event are all saved', async () => {
  const admin = await open();
  const { setAt, flushDraftNow } = admin.hook;
  setAt('hero.name', 'Typed');
  setAt('hero.line', 'too');
  assert.equal((await flushDraftNow()).ok, true);
  assert.deepEqual(admin.draft.hero, { name: 'Typed', line: 'too' });
});

test('an edit made while a save is on its way is saved as well', async () => {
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

for (const isEchoFirst of [false, true]) test(`the echo of an own save does not hold up later edits in a focused field (echo ${isEchoFirst ? 'first' : 'last'})`, async () => {
  const admin = await open();
  admin.server.isEchoFirst = isEchoFirst;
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

test('a failed save stops, keeps the edit, and the next try saves it', async () => {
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

test('a conflict stops and keeps both changes', async () => {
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

test('a newer draft that waits to be taken over stops it, and nothing typed is lost', async () => {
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

test('publishing in progress stops it', async () => {
  const admin = await open();
  admin.type('Typed');
  const release = admin.server.hold();
  const publishing = admin.hook.publish();
  assert.match((await admin.hook.flushDraftNow()).message, /being published/);
  release();
  assert.equal(await publishing, true);
  assert.equal((await admin.hook.flushDraftNow()).ok, true);
  assert.equal(admin.server.docs['content/published'].content.hero.name, 'Typed');
});

/* ---------- while the server works ---------- */

for (const isFocused of [false, true]) {
  test(`an edit typed while approving is kept, and so is the project (${isFocused ? 'focused' : 'unfocused'} field)`, async () => {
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

test('an edit typed while a request fails is still saved', async () => {
  const admin = await open();
  await admin.change(async () => { admin.type('Typed'); });
  await admin.autosave();
  assert.equal(admin.draft.hero.name, 'Typed');
});

test('publishing and a second change wait while the server changes the draft', async () => {
  const admin = await open();
  await admin.change(async () => {
    assert.equal(await admin.hook.publish(), false);
    assert.match((await admin.hook.flushDraftNow()).message, /being changed/);
  });
});

test('an undo that makes the draft equal to the site takes the project out for good', async () => {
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

test('an undo right after publishing is taken over although the listener is paused', async () => {
  const admin = await open();
  await admin.change(async () => admin.approveOnServer());
  assert.equal(await admin.hook.publish(), true);
  await admin.change(async () => { admin.server.server('content/draft', { content: structuredClone(START) }); await settle(); });
  assert.deepEqual(admin.projects, ['p1']);
});

test('an undo that brings back exactly what was saved last is not taken for an echo', async () => {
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
