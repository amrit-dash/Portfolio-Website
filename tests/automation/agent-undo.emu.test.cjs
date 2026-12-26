// Undo and per-path revert of the admin agent, against the Firestore emulator.
// Run: npm run test:automation:emu
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { executeTool } = require('../../functions/agent/tools');
const { DraftSession } = require('../../functions/agent/content-ops');
const { undoLastChange, revertPath } = require('../../functions/agent/undo');
const { runAgentTurn } = require('../../functions/agent/loop');
const providers = require('../../functions/agent/providers');

const functionsRequire = createRequire(require.resolve('../../functions/index.js'));
const { initializeApp, deleteApp } = functionsRequire('firebase-admin/app');
const { getFirestore, FieldValue } = functionsRequire('firebase-admin/firestore');

const COLLECTIONS = ['content', 'agent_chats', 'agent_snapshots', 'agent_audit', 'agent_daily', 'config', 'bot_questions'];
const project = (id, over = {}) => ({ id, title: id.toUpperCase(), desc: `${id} text`, tags: ['t'], links: [], ...over });
const START = {
  hero: { title: 'Hi', line: 'x' },
  about: { meta: [{ label: 'City', value: 'Pune' }, { label: 'Role', value: 'Dev' }] },
  projects: [project('p1'), project('p2'), project('p3')],
  expertise: [{ num: '01', icon: 'bot', title: 'A' }, { num: '02', icon: 'web', title: 'B' }, { num: '03', icon: 'data', title: 'C' }],
  bot: { behavior: { tone: 'playful' }, qa: [{ qs: ['q1'], as: ['a1'] }] },
};
const APPROVED = project('repo-new', { links: [{ label: 'GitHub', href: 'https://github.com/octo/new' }] });

let app, db, turnCount;
before(() => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'run through npm run test:automation:emu');
  app = initializeApp({ projectId: 'demo-amritos' }, 'agent-undo-test');
  db = getFirestore(app);
});
after(async () => { await deleteApp(app); });
beforeEach(async () => {
  turnCount = 0;
  for (const name of COLLECTIONS) await db.recursiveDelete(db.collection(name));
  await store(START);
});

const store = (content) => db.doc('content/draft').set({ content, updatedAt: FieldValue.serverTimestamp() });
const draft = async () => (await db.doc('content/draft').get()).data().content;
const change = async (edit) => { const content = await draft(); edit(content); await store(content); };
const ids = async () => (await draft()).projects.map(({ id }) => id);
const snapshots = async () => (await db.collection('agent_snapshots/t/turns').get()).docs.map(({ id }) => id).sort();
const undo = (turnId) => undoLastChange({ db, FieldValue, chatId: 't', turnId });
const revert = (turnId, path) => revertPath({ db, FieldValue, chatId: 't', turnId, path });

async function open(turnId = `turn_${turnCount += 1}`, over = {}) {
  const session = new DraftSession({ db, FieldValue, chatId: 't', turnId, ...over });
  await session.load();
  const ctx = { session, db, FieldValue, chatId: 't' };
  return { turnId, session, use: (name, args = {}) => executeTool(name, args, ctx) };
}
// One turn that runs these tools. -> its ID
async function turn(...calls) {
  const { turnId, session, use } = await open();
  for (const [name, args] of calls) assert.equal((await use(name, args)).ok, true, `${name} ${JSON.stringify(args)}`);
  assert.equal((await session.commit()).ok, true);
  return turnId;
}
const set = (path, value) => ['setContentPath', { path, value: typeof value === 'string' ? value : JSON.stringify(value) }];
const remove = (id) => ['removeItem', { collection: 'projects', id }];
const add = (item) => ['addItem', { collection: 'projects', item }];

/* ---------- the whole turn ---------- */

test('a project approved after the turn, and other edits, stay', async () => {
  const id = await turn(set('hero.title', 'Agent'), remove('p2'));
  await change((c) => { c.projects.unshift(APPROVED); c.hero.line = 'typed'; c.projects.reverse(); });
  const result = await undo(id);
  assert.deepEqual([result.ok, result.left], [true, []]);
  const now = await draft();
  assert.deepEqual(now.hero, { title: 'Hi', line: 'typed' });
  assert.deepEqual(now.projects.filter((p) => p.id !== 'p2').map((p) => p.id), ['p3', 'p1', 'repo-new']);
  assert.deepEqual(now.projects.find((p) => p.id === 'p2'), START.projects[1]);
  assert.deepEqual(await snapshots(), []);
});

test('without later edits the draft is what it was', async () => {
  const id = await turn(set('hero.title', 'Agent'), remove('p1'), add(project('p9')), ['reorder', { collection: 'projects', order: ['p9', 'p3', 'p2'] }], set('about.meta.1.value', 'Lead'));
  assert.equal((await undo(id)).ok, true);
  assert.deepEqual(await draft(), START);
});

test('a value changed again since stays, and the answer names it', async () => {
  const id = await turn(set('hero.title', 'Agent'), set('projects.0.title', 'Agent one'), set('hero.line', 'agent'));
  await change((c) => { c.hero.title = 'Owner'; c.projects[0].title = 'Mine'; });
  const result = await undo(id);
  assert.equal(result.ok, true);
  assert.deepEqual(result.left, ['hero › title', 'projects › Mine › title']);
  assert.match(result.message, /hero › title/);
  const now = await draft();
  assert.deepEqual([now.hero, now.projects[0].title], [{ title: 'Owner', line: 'x' }, 'Mine']);
});

test('an added project goes, also when it has no ID and the admin saved the draft since', async () => {
  const id = await turn(add({ title: 'Nameless', desc: 'x' }));
  const added = (await draft()).projects[3];
  assert.ok(added.id);
  await change((c) => { c.projects = [APPROVED, ...c.projects.map((p) => ({ ...p, tags: p.tags || [] }))]; });
  assert.equal((await undo(id)).ok, true);
  assert.deepEqual(await ids(), ['repo-new', 'p1', 'p2', 'p3']);
});

test('an added project the owner worked on since stays', async () => {
  const id = await turn(add(project('p9')));
  await change((c) => { c.projects[3].desc = 'typed'; });
  const result = await undo(id);
  assert.deepEqual(result.left, ['projects › P9']);
  assert.deepEqual([result.ok, result.error], [false, 'nothing-undone']);
  assert.match(result.message, /Nothing was changed/);
  assert.deepEqual(await snapshots(), [id]);
  assert.deepEqual(await ids(), ['p1', 'p2', 'p3', 'p9']);
});

test('a removed project comes back under another ID when its own is taken now', async () => {
  const id = await turn(remove('p2'));
  await change((c) => { c.projects.push(project('p2', { title: 'Approved later' })); });
  assert.equal((await undo(id)).ok, true);
  const now = (await draft()).projects;
  assert.equal(now.find((p) => p.id === 'p2').title, 'Approved later');
  assert.equal(now.find((p) => p.id === 'p2-2').title, 'P2');
});

test('the numbers of the expertise modules follow, and are no clash', async () => {
  const id = await turn(['removeItem', { collection: 'expertise', index: 0 }]);
  await change((c) => { c.expertise.push({ num: '03', icon: 'new', title: 'D' }); });
  const result = await undo(id);
  assert.deepEqual(result.left, []);
  assert.deepEqual((await draft()).expertise.map(({ num, title }) => num + title), ['01A', '02B', '03C', '04D']);
});

/* ---------- which turn ---------- */

test('a turn that changes nothing leaves no snapshot and does not write', async () => {
  const stamp = (await db.doc('content/draft').get()).updateTime;
  const { session, use } = await open();
  await use(...set('hero.title', 'Hi'));
  assert.deepEqual(await session.commit(), { ok: true, changed: false });
  assert.deepEqual([await snapshots(), session.changedPaths], [[], []]);
  assert.ok((await db.doc('content/draft').get()).updateTime.isEqual(stamp));
});

test('a turn whose write is refused leaves no snapshot', async () => {
  const { session, use } = await open();
  await use(...set('hero.title', 'Agent'));
  await change((c) => { c.hero.line = 'typed'; });
  assert.equal((await session.commit()).reason, 'stale-precondition');
  assert.deepEqual(await snapshots(), []);
});

test('Undo is for the named turn only, and only once', async () => {
  const first = await turn(set('hero.title', 'One'));
  await turn(set('hero.line', 'two'));
  assert.equal((await undo(first)).ok, true);
  assert.deepEqual((await draft()).hero, { title: 'Hi', line: 'two' });
  const again = await undo(first);
  assert.deepEqual([again.ok, again.error], [false, 'no-snapshot']);
  assert.match(again.message, /Nothing was changed/);
  for (const bad of ['a/b', '..', 7, 'x'.repeat(200)]) assert.equal((await undo(bad)).error, 'no-snapshot');
  assert.deepEqual((await draft()).hero, { title: 'Hi', line: 'two' });
});

test('two undos at the same moment take the change back once', async () => {
  const older = await turn(set('hero.line', 'older'));
  const id = await turn(set('hero.title', 'One'));
  // The second may answer "undone" as well, which is true by then.
  const results = await Promise.all([undo(id), undo(id)]);
  assert.ok(results.some(({ ok }) => ok));
  assert.deepEqual([(await draft()).hero, await snapshots()], [{ title: 'Hi', line: 'older' }, [older]]);
});

test('the tool undoes the latest earlier turn and keeps what this turn did', async () => {
  await turn(set('hero.title', 'One'));
  const second = await turn(remove('p1'));
  const { turnId, session, use } = await open();
  await use(...set('hero.line', 'now'));
  const result = await use('undoLastChange');
  assert.deepEqual([result.ok, result.restoredFrom], [true, second]);
  assert.deepEqual(session.content.projects.map(({ id }) => id), ['p1', 'p2', 'p3']);
  assert.equal((await session.commit()).ok, true);
  const now = await draft();
  assert.deepEqual([now.hero, now.projects.length], [{ title: 'One', line: 'now' }, 3]);
  assert.equal((await undo(turnId)).ok, true);
  assert.deepEqual((await draft()).hero, { title: 'One', line: 'x' });
  assert.deepEqual(await ids(), ['p1', 'p2', 'p3']);
});

test('what the undo tool brings back is known to the guard, a new repository is not', async () => {
  await store({ ...START, projects: [APPROVED] });
  await turn(['removeItem', { collection: 'projects', id: 'repo-new' }]);
  const { use } = await open();
  assert.equal((await use('undoLastChange')).ok, true);
  assert.equal((await use(...set('projects.0.desc', 'edited'))).ok, true);
  assert.equal((await use(...set('projects', [APPROVED, project('z', { links: [{ href: 'https://github.com/octo/other' }] })]))).error, 'github-project-needs-review');
});

test('a snapshot of the old code is refused', async () => {
  await db.doc('agent_snapshots/t/turns/old').set({ content: { hero: { title: 'Ancient' } }, priorUpdateTime: null, createdAt: FieldValue.serverTimestamp() });
  for (const result of [await undo('old'), await undo(), await revert('old', 'hero.title')]) {
    assert.deepEqual([result.ok, result.error], [false, 'old-snapshot']);
    assert.match(result.message, /Nothing was changed/);
  }
  assert.deepEqual(await draft(), START);
});

test('the last ten changes can be undone', async () => {
  const made = [];
  for (let i = 0; i < 12; i += 1) made.push(await turn(set('hero.title', `T${i}`)));
  assert.deepEqual(await snapshots(), made.slice(2).sort());
});

/* ---------- size ---------- */

test('a large draft can still be changed and undone', async () => {
  const words = () => crypto.randomBytes(230e3).toString('base64');
  const big = { ...START, projects: [project('p1', { desc: words() }), project('p2', { desc: words() }), project('p3', { desc: words() })] };
  await store(big); // about 920 kB
  const id = await turn(set('projects.0.title', 'Agent'));
  assert.equal((await undo(id)).ok, true);
  assert.deepEqual(await draft(), big);
});

test('a change too large to remember is made all the same, and Undo says so', async () => {
  const words = () => crypto.randomBytes(230e3).toString('base64');
  const make = () => ['p1', 'p2', 'p3'].map((id) => project(id, { desc: words() }));
  await store({ ...START, projects: make() });
  const next = make();
  const id = await turn(set('projects', next));
  assert.deepEqual((await draft()).projects, next);
  assert.equal((await undo(id)).error, 'too-large');
  assert.deepEqual((await draft()).projects, next);
});

/* ---------- one path ---------- */

test('reverting a path finds the same project after the list has shifted', async () => {
  const id = await turn(set('projects.1.title', 'Agent two'), set('hero.title', 'Agent'));
  await change((c) => { c.projects.unshift(APPROVED); });
  const result = await revert(id, 'projects.1.title');
  assert.equal(result.ok, true);
  const now = await draft();
  assert.deepEqual(now.projects.map(({ title }) => title), [APPROVED.title, 'P1', 'P2', 'P3']);
  assert.equal(now.hero.title, 'Agent');
  // The rest can still be undone.
  assert.equal((await undo(id)).ok, true);
  assert.deepEqual(await draft(), { ...START, projects: [APPROVED, ...START.projects] });
});

test('reverting a list keeps what was approved since', async () => {
  const id = await turn(add(project('p9')), remove('p1'));
  await change((c) => { c.projects.unshift(APPROVED); });
  assert.equal((await revert(id, 'projects')).ok, true);
  assert.deepEqual(await ids(), ['repo-new', 'p1', 'p2', 'p3']);
});

test('a path whose list shifted within the turn still means the project it was for', async () => {
  const id = await turn(set('projects.2.title', 'Agent three'), remove('p1'));
  assert.equal((await revert(id, 'projects.2.title')).ok, true);
  assert.deepEqual((await draft()).projects.map(({ title }) => title), ['P2', 'P3']);
});

test('a path that cannot be told apart, or was not changed, is refused', async () => {
  const id = await turn(set('about.meta.1.value', 'Lead'), ['removeItem', { collection: 'about.meta', index: 0 }], add(project('p9')), set('projects.3.title', 'Nine'));
  const now = await draft();
  for (const path of ['about.meta.1.value', 'projects.3.title', 'hero.title', '__proto__.x']) {
    const result = await revert(id, path);
    assert.equal(result.ok, false, path);
    assert.match(result.message, /Nothing was changed/);
  }
  assert.deepEqual(await draft(), now);
});

test('a value typed since stays when its path is reverted, and bot settings can be reverted', async () => {
  const id = await turn(set('hero.title', 'Agent'), ['setBotBehavior', { tone: 'concise' }]);
  await change((c) => { c.hero.title = 'Owner'; });
  assert.deepEqual((await revert(id, 'hero.title')).left, ['hero › title']);
  assert.equal((await revert(id, 'bot.behavior')).ok, true);
  const now = await draft();
  assert.deepEqual([now.hero.title, now.bot.behavior.tone], ['Owner', 'playful']);
});

/* ---------- whole turns ---------- */

const run = (t, ...answers) => {
  const { generate } = providers;
  t.after(() => { providers.generate = generate; });
  providers.generate = async () => { const next = answers.shift(); return typeof next === 'function' ? next() : next; };
  return runAgentTurn({
    db, FieldValue, agentConfig: { active: 'fake', byProvider: { fake: { model: 'm' } } }, providerKey: 'k', providerCatalog: { fake: { endpoint: '' } },
    message: 'go', chatId: 't', settings: {}, ...run.over,
  });
};
const down = () => { throw new Error('Provider is down.'); };
const DONE = { text: 'Done.', toolCalls: [] };
const asks = (...calls) => ({ text: '', toolCalls: calls.map(([name, args], i) => ({ id: `c${i}`, name, args })) });

test('a turn answers with the ID its change is undone by', async (t) => {
  const { status, body } = await run(t, asks(set('hero.title', 'Agent')), { text: 'Done.', toolCalls: [] });
  assert.equal(status, 200);
  assert.deepEqual(await snapshots(), [body.turnId]);
  assert.equal((await undo(body.turnId)).ok, true);
  assert.deepEqual(await draft(), START);
});

test('a turn that edits and publishes is finished, and its edit can be undone', async (t) => {
  const { status, body } = await run(t, asks(set('hero.title', 'Agent'), ['publish', {}], set('hero.line', 'later')), { text: 'Done.', toolCalls: [] });
  assert.equal(status, 200);
  assert.equal((await db.doc('content/published').get()).data().content.hero.title, 'Agent');
  assert.deepEqual((await draft()).hero, { title: 'Agent', line: 'later' });
  assert.equal((await undo(body.turnId)).ok, true);
  assert.deepEqual((await draft()).hero, START.hero);
});

test('a finished turn stays finished when its record cannot be stored', async (t) => {
  const long = 'x'.repeat(600e3); // twice in the chat message, which is over the limit of one document
  const { status, body } = await run(t, asks(set('hero.title', long)), asks(set('hero.title', 'Agent')), asks(set('hero.line', long)), { text: long, toolCalls: [] });
  assert.deepEqual([status, body.changedPaths], [200, ['hero.title', 'hero.line']]);
  assert.equal((await draft()).hero.title, 'Agent');
});

/* ---------- publishing ---------- */

const published = async () => (await db.doc('content/published').get()).data();

test('a turn that only publishes does not overwrite what was approved meanwhile', async (t) => {
  const { status, body } = await run(t, async () => { await change((c) => { c.projects.push(APPROVED); }); return asks(['publish', {}]); }, DONE);
  assert.deepEqual([status, body.toolCalls[0].result.error], [200, 'stale-draft']);
  assert.deepEqual(await ids(), ['p1', 'p2', 'p3', 'repo-new']);
  assert.equal(await published(), undefined);
});

test('a change right after the draft was read by publishing is not overwritten either', async () => {
  // The owner saves at each point between two steps of publishing.
  for (const at of [1, 2, 3, 4, 5, 6]) {
    await db.recursiveDelete(db.collection('content'));
    await store(START);
    let steps = 0;
    const approve = async () => { steps += 1; if (steps === at) await change((c) => { c.projects.push(APPROVED); }); };
    const between = {
      doc: (path) => { const ref = db.doc(path); for (const name of ['get', 'set']) { const real = ref[name].bind(ref); ref[name] = async (...args) => { await approve(); return real(...args); }; } return ref; },
      collection: (path) => db.collection(path), batch: () => db.batch(),
      runTransaction: async (job) => { await approve(); const result = await db.runTransaction(job); await approve(); return result; },
    };
    const session = new DraftSession({ db: between, FieldValue, chatId: 't', turnId: `publish_${at}` });
    await session.load();
    const ctx = { session, db: between, FieldValue, chatId: 't' };
    await executeTool(...set('hero.title', 'Agent'), ctx);
    await executeTool('publish', {}, ctx);
    await executeTool(...set('hero.line', 'later'), ctx);
    await session.commit();
    if (steps >= at) assert.ok((await ids()).includes('repo-new'), `step ${at}`);
  }
});

test('publishing without edits still publishes, with the keys taken out', async () => {
  await store({ ...START, bot: { ...START.bot, providers: { active: 'gemini', byProvider: { gemini: { apiKey: 'secret', model: 'm' } } } } });
  const { use, session } = await open();
  assert.deepEqual(await use('publish'), { ok: true, published: true });
  assert.equal((await published()).content.bot.providers.byProvider.gemini.apiKey, '');
  assert.equal((await db.doc('config/llm').get()).data().byProvider.gemini.apiKey, 'secret');
  assert.equal((await db.collection('content/published/versions').get()).size, 1);
  assert.deepEqual([await snapshots(), session.hasStored], [[], true]);
});

/* ---------- turns that stop early ---------- */

test('a model error after publishing is a finished answer that says what is done', async (t) => {
  const { status, body } = await run(t, asks(add(project('p9')), ['publish', {}]), asks(set('hero.line', 'later')), down);
  assert.deepEqual([status, body.error, body.stoppedEarly], [200, undefined, true]);
  assert.match(body.reply, /stopped.*Provider is down.*published the site.*projects, hero\.line/s);
  assert.deepEqual([body.changedPaths, body.perPathUndo.length], [['projects', 'hero.line'], 2]);
  const stored = (await db.collection('agent_chats/t/messages').orderBy('ts').get()).docs.map((doc) => doc.data());
  assert.deepEqual([stored[1].text, stored[1].turnMeta.stoppedEarly], [body.reply, true]);
  assert.equal((await undo(body.turnId)).ok, true);
  assert.deepEqual(await draft(), START);
});

test('a model error after an undo is a finished answer, so nothing invites a second undo', async (t) => {
  await turn(set('hero.title', 'wanted'));
  await turn(set('hero.line', 'bad'));
  const { status, body } = await run(t, asks(['undoLastChange', {}]), down);
  assert.deepEqual([status, body.stoppedEarly], [200, true]);
  assert.match(body.reply, /undid an earlier change/);
  assert.deepEqual((await draft()).hero, { title: 'wanted', line: 'x' });
});

test('edits that cannot be stored any more are named, the stored ones stay', async (t) => {
  const { status, body } = await run(t, asks(set('hero.title', 'Agent'), ['publish', {}], set('hero.line', 'later')),
    async () => { await change((c) => { c.projects.push(APPROVED); }); return DONE; });
  assert.deepEqual([status, body.stoppedEarly, body.changedPaths], [200, true, ['hero.title']]);
  assert.match(body.reply, /Not stored: hero\.line/);
  assert.deepEqual([(await draft()).hero, (await ids()).length], [{ title: 'Agent', line: 'x' }, 4]);
});

test('settings and inbox changes count as done too', async (t) => {
  await db.doc('bot_questions/q').set({ q: 'Hello?' });
  const inbox = await run(t, asks(['acceptInboxToQA', { inboxId: 'q', qs: ['Hello?'], as: ['Hi'] }]), down);
  assert.deepEqual([inbox.status, inbox.body.stoppedEarly], [200, true]);
  assert.equal((await draft()).bot.qa.length, 2); // the question left the inbox, so its answer is not dropped
  const limits = await run(t, asks(['setLimits', { botRatePerHour: 20 }]), down);
  assert.deepEqual([limits.status, limits.body.stoppedEarly], [200, true]);
  assert.match(limits.body.reply, /changed the limits/);
});

test('a tool that breaks half way does not end the turn as a plain error', async (t) => {
  const real = DraftSession.prototype.commit;
  t.after(() => { DraftSession.prototype.commit = real; });
  let calls = 0;
  DraftSession.prototype.commit = async function commit(...args) { calls += 1; const result = await real.apply(this, args); if (calls === 1) throw new Error('answer lost'); return result; };
  const { status, body } = await run(t, asks(set('hero.title', 'Agent'), ['publish', {}]), down);
  assert.deepEqual([status, body.stoppedEarly, body.toolCalls[1].result.error], [200, true, 'tool-failed']);
  assert.match(body.reply, /published the site \(it broke off/);
});

test('a write whose answer got lost is a finished turn; one that failed says to check the draft', async (t) => {
  t.after(() => { run.over = {}; });
  const breaking = (isStored) => ({
    doc: (path) => db.doc(path), collection: (path) => db.collection(path), batch: () => db.batch(),
    runTransaction: async (job) => {
      let isCommit = false;
      const attempt = (tx) => job(new Proxy(tx, { get: (real, name) => { if (name === 'getAll') isCommit = true; return typeof real[name] === 'function' ? real[name].bind(real) : real[name]; } }));
      const failed = new Error('no answer');
      const result = await db.runTransaction(async (tx) => { const value = await attempt(tx); if (isCommit && !isStored) throw failed; return value; });
      if (isCommit) throw failed;
      return result;
    },
  });
  run.over = { db: breaking(false) };
  const failed = await run(t, asks(set('hero.title', 'Agent')), DONE);
  assert.deepEqual([failed.status, failed.body.error, (await draft()).hero.title], [500, 'not-saved', 'Hi']);
  assert.match(failed.body.message, /Check the draft/);
  run.over = { db: breaking(true) };
  const lost = await run(t, asks(set('hero.title', 'Agent')), DONE);
  assert.deepEqual([lost.status, lost.body.changedPaths, (await draft()).hero.title], [200, ['hero.title'], 'Agent']);
});

test('without anything stored a model error stays an error', async (t) => {
  const { status, body } = await run(t, asks(set('hero.title', 'Agent')), down);
  assert.deepEqual([status, body.error], [502, 'provider-error']);
  assert.deepEqual(await draft(), START);
});

/* ---------- more than one write in a turn ---------- */

test('publish, undo, then another edit: undoing the turn takes back both of its edits', async () => {
  await turn(set('hero.title', 'first'));
  const id = await turn(set('hero.line', 'A'), ['publish', {}], ['undoLastChange', {}], set('projects.0.desc', 'B'));
  assert.deepEqual((await draft()).hero, { title: 'Hi', line: 'A' });
  assert.equal((await undo(id)).ok, true);
  assert.deepEqual(await draft(), START);
});

/* ---------- what counts as undone ---------- */

test('an undo that changes nothing keeps the snapshot, for when it can', async () => {
  const id = await turn(set('hero.title', 'Agent'));
  await change((c) => { c.hero.title = 'Owner'; });
  for (const result of [await undo(id), await undo(), await revert(id, 'hero.title')]) {
    assert.deepEqual([result.ok, result.error, result.left], [false, 'nothing-undone', ['hero › title']]);
    assert.match(result.message, /^Nothing was changed\./);
  }
  assert.deepEqual(await snapshots(), [id]);
  await change((c) => { c.hero.title = 'Agent'; });
  assert.equal((await undo(id)).ok, true);
  assert.deepEqual(await draft(), START);
});

test('old fields that are only tidied are no undone change, and are left alone', async () => {
  const old = { hero: { title: 'Hi' }, projects: [{ id: 'p1', title: 'x', description: 'legacy' }], experience: [{ id: 'e', company: 'c', date: '2020 - 2021' }], expertise: [{ title: 'a' }] };
  await store(old);
  const id = await turn(set('hero.title', 'Agent'), set('projects.0.title', 'Agent'));
  await change((c) => { c.hero.title = 'Owner'; c.projects[0].title = 'Owner'; });
  assert.equal((await undo(id)).error, 'nothing-undone');
  await change((c) => { c.hero.title = 'Agent'; });
  assert.equal((await undo(id)).ok, true);
  assert.deepEqual(await draft(), { ...old, projects: [{ ...old.projects[0], title: 'Owner' }] });
});

test('a list without IDs that both changed is left as it is, and named', async () => {
  const cases = [
    [{ about: { bio: ['one', 'two'] } }, set('about.bio.0', 'agent para'), (c) => { c.about.bio[0] = 'agent para, fixed'; }, 'about › bio'],
    [{ projects: [project('p1', { tags: ['x', 'y'] })] }, set('projects.0.tags.0', 'agent'), (c) => { c.projects[0].tags[0] = 'mine'; }, 'projects › P1 › tags'],
    [{ experience: [{ id: 'e1', company: 'C', roles: [{ name: 'R1', date: 'a' }, { name: 'R2', date: 'b' }] }] }, set('experience.0.roles.0.date', 'agent'), (c) => { c.experience[0].roles[0].name = 'Mine'; }, 'experience › C › roles'],
    [{ about: { impact: [{ label: 'Now', html: 'a' }, { label: 'Then', html: 'b' }] } }, set('about.impact.0.html', 'agent'), (c) => { c.about.impact[0].html = 'agent, fixed'; }, 'about › impact › Now › html'],
  ];
  for (const [content, call, edit, place] of cases) {
    await store(content);
    const id = await turn(call);
    await change(edit);
    const now = await draft();
    assert.deepEqual((await undo(id)).left, [place]);
    assert.deepEqual(await draft(), now);
  }
});

test('entries keep their places when a list without IDs is left alone', async () => {
  await store({ about: { bio: ['x', 'y'] }, hero: { title: 'Hi' } });
  const id = await turn(set('about.bio.0', 'agent'), set('hero.title', 'Agent'));
  await change((c) => { c.about.bio[1] = 'y2'; });
  const result = await undo(id);
  assert.deepEqual([result.ok, result.left], [true, ['about › bio']]);
  assert.deepEqual(await draft(), { about: { bio: ['agent', 'y2'] }, hero: { title: 'Hi' } });
});

test('a change that is gone already is done with, and the older one is next', async () => {
  const older = await turn(set('hero.title', 'one'));
  const id = await turn(set('hero.line', 'two'));
  assert.equal((await revert(id, 'hero.line')).ok, true);
  const again = await revert(id, 'hero.line');
  assert.deepEqual([again.ok, again.left], [true, []]);
  const { use } = await open();
  const gone = await use('undoLastChange');
  assert.deepEqual([gone.ok, gone.left], [true, []]);
  assert.match(gone.message, /already gone/);
  assert.doesNotMatch(gone.message, /undone/);
  assert.deepEqual(await snapshots(), [older]);
  assert.equal((await use('undoLastChange')).ok, true);
  assert.deepEqual(await draft(), START);
});

test('an older turn is undone alone, and the message says so', async () => {
  const older = await turn(set('hero.title', 'one'));
  await turn(set('hero.line', 'two'));
  assert.match((await undo(older)).message, /only what this message changed/i);
  assert.deepEqual((await draft()).hero, { title: 'Hi', line: 'two' });
  assert.match((await undo(older)).message, /can no longer be undone/);
});

test('the undo tool points to the buttons when later edits block the latest change', async () => {
  const id = await turn(set('hero.title', 'Agent'));
  await change((c) => { c.hero.title = 'Owner'; });
  const { use } = await open();
  const result = await use('undoLastChange');
  assert.deepEqual([result.ok, result.left], [false, ['hero › title']]);
  assert.match(result.message, /Undo button/);
  assert.doesNotMatch((await undo(id)).message, /Undo button/);
});

// Firestore runs the transaction again when the answer to its commit got lost.
const repeating = (between = async () => {}) => ({
  doc: (path) => db.doc(path),
  collection: (path) => db.collection(path),
  runTransaction: async (job) => { await db.runTransaction(job); await between(); return db.runTransaction(job); },
});

test('an undo that is repeated after it was stored takes back one change only', async () => {
  const older = await turn(set('hero.title', 'one'));
  await turn(set('hero.line', 'two'));
  const result = await undoLastChange({ db: repeating(), FieldValue, chatId: 't' });
  assert.equal(result.ok, true);
  assert.match(result.message, /undone/);
  assert.deepEqual([(await draft()).hero, await snapshots()], [{ title: 'one', line: 'x' }, [older]]);
  const named = await undoLastChange({ db: repeating(() => change((c) => { c.hero.line = 'mine'; })), FieldValue, chatId: 't', turnId: older });
  assert.equal(named.ok, true);
  assert.deepEqual((await draft()).hero, { title: 'Hi', line: 'mine' });
});

test('a repeated revert of one path answers what it did', async () => {
  const id = await turn(set('hero.title', 'one'));
  const result = await revertPath({ db: repeating(), FieldValue, chatId: 't', turnId: id, path: 'hero.title' });
  assert.deepEqual([result.ok, result.path], [true, 'hero.title']);
  assert.match(result.message, /reverted/);
});

/* ---------- time ---------- */

test('nothing is stored once the time of the turn is over', async (t) => {
  const { session, use } = await open('late', { endsAt: Date.now() + 4e3 });
  await use(...set('hero.title', 'Agent'));
  assert.equal((await session.commit()).reason, 'out-of-time');
  assert.equal((await use('publish')).error, 'out-of-time');
  await turn(set('hero.line', 'earlier'));
  assert.equal((await use('undoLastChange')).error, 'out-of-time');
  assert.deepEqual([(await draft()).hero, await published()], [{ title: 'Hi', line: 'earlier' }, undefined]);

  run.over = { endsAt: Date.now() + 5.3e3 };
  t.after(() => { run.over = {}; });
  const slow = async () => { await new Promise((r) => { setTimeout(r, 500); }); return asks(['setLimits', { botRatePerHour: 21 }]); };
  const { status, body } = await run(t, slow, DONE);
  assert.deepEqual([status, body.error], [504, 'out-of-time']);
  assert.equal((await db.doc('config/settings').get()).exists, false);
});
