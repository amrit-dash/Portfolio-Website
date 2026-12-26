// The owner's decisions on review items, against the Firestore emulator with a fake
// GitHub, model and bucket. Run: npm run test:automation:emu
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { createAutomationHandler } = require('../../functions/automation/endpoint');
const { createGenerateImage } = require('../../functions/automation/generated-image');
const multimodal = require('../../functions/agent/multimodal');
const { rawRepo } = require('./fake-github.cjs');

const functionsRequire = createRequire(require.resolve('../../functions/index.js'));
const { initializeApp, deleteApp } = functionsRequire('firebase-admin/app');
const { getFirestore, FieldValue } = functionsRequire('firebase-admin/firestore');

const T0 = new Date('2026-12-26T00:00:00Z').getTime();
const EXPERTISE = [{ icon: 'web', title: 'Web' }, { icon: 'rag', title: 'AI' }];
const STORAGE = 'https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/';

let app, db, clock, logs, world;

before(() => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'run through npm run test:automation:emu');
  app = initializeApp({ projectId: 'demo-amritos' }, 'review-test');
  db = getFirestore(app);
});
after(async () => { await deleteApp(app); });

beforeEach(async () => {
  clock = T0;
  logs = [];
  world = { github: {}, asked: [], saved: [], deleted: [], deleteFails: false, prompts: [], capChecks: 0 };
  for (const name of ['github_repos', 'review_items', 'content']) await db.recursiveDelete(db.collection(name));
  await site({});
});

/* ---------- fakes and seeds ---------- */

const bucket = {
  name: 'demo.appspot.com',
  file: (path) => ({
    save: async (buffer, options) => { world.saved.push({ path, buffer, options }); },
    delete: async () => {
      if (world.deleteFails) throw new Error('storage down');
      world.deleted.push(path);
    },
  }),
};

const deps = () => ({
  db, FieldValue, bucket, now: () => new Date(clock), alog: (...entry) => logs.push(entry),
  // world.github: 'owner/name' -> a raw repository, or an HTTP status
  fetchImpl: async (input) => {
    const { host, pathname } = new URL(input);
    if (host !== 'api.github.com') return new Response('no', { status: 404 });
    const [, , owner, name, rest] = pathname.split('/');
    if (rest === 'languages') return Response.json({ CSS: 1 });
    if (rest) return new Response('{}', { status: 404 });
    world.asked.push(`${owner}/${name}`);
    if (world.onAsk) await world.onAsk();
    const found = world.github[`${owner}/${name}`] || 404;
    return typeof found === 'number' ? new Response('{}', { status: found }) : Response.json(found);
  },
  checkCap: async () => { world.capChecks += 1; return { ok: !world.capReached }; },
  generateImage: async (prompt) => {
    world.prompts.push(prompt);
    if (world.onGenerate) await world.onGenerate();
    return world.output || png();
  },
  generateDraft: async () => JSON.stringify({ title: 'Again', desc: 'Drafted again.', cat: 'Web', type: '.app', tags: [], skills: [] }),
});

const call = (action, body, use = deps()) => createAutomationHandler(use)({ action, ...body });
async function ok(action, body) {
  const res = await call(action, body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}
async function fails(action, body, error, status, more = {}) {
  const res = await call(action, body);
  const { message, ...rest } = res.body;
  assert.deepEqual([res.status, rest], [status, { error, ...more }]);
  assert.ok(message.length > 10);
}

const repoOf = (id, name) => ({
  repoId: id, fullName: name, name: name.split('/')[1], owner: 'octo', url: `https://github.com/${name}`, description: 'Own words',
  homepage: 'https://demo.example.com', defaultBranch: 'main', fork: false, archived: false, private: false, topics: [],
  pushedAt: null, createdAt: null, language: 'CSS',
});
const imageOf = (itemId, file) => {
  const path = `public/review/${itemId}/${file}.png`;
  return { url: `${STORAGE}${encodeURIComponent(path)}?alt=media`, path, name: 'shot.png', width: 800, height: 500, source: 'readme' };
};
// `extra` makes otherwise identical images different files.
function png(width = 1024, height = 768, extra = '') {
  const head = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(head);
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.from(extra)]);
}
const project = (over = {}) => ({
  id: 'p1', title: 'Something Else', cat: 'Web', type: '.app', image: 'assets/projects/i.svg', gallery: 'g', desc: 'd', tags: [], skills: [], links: [], ...over,
});
const link = (name) => ({ label: 'GitHub', href: `https://github.com/${name}` });

async function site({ draft = [], published = [], ...rest }) {
  await db.doc('content/draft').set({ content: { hero: { name: 'Draft' }, expertise: EXPERTISE, projects: draft, ...rest }, updatedAt: new Date(T0), other: 1 });
  await db.doc('content/published').set({ content: { hero: { name: 'Live' }, expertise: EXPERTISE, projects: published }, updatedAt: new Date(T0) });
}

// A pending item and its ledger entry, the way the pipeline leaves them.
async function seedNew(over = {}, { repoId = 42, name = 'octo/demo', entry = {} } = {}) {
  const id = `repo_${repoId}`;
  const images = [imageOf(id, 'aaa'), imageOf(id, 'bbb')];
  const { proposal, ...rest } = over;
  await db.doc(`review_items/${id}`).set({
    kind: 'new', status: 'pending', repoId, repo: repoOf(repoId, name), relationship: 'owner',
    proposal: {
      id: 'demo-app', title: 'Demo App', cat: 'Web', type: '.app', image: images[0].url, gallery: images[1].url,
      desc: 'A demo of things.', tags: ['JS'], skills: ['web'], links: [link(name)], repoId, ...proposal,
    },
    targetProjectId: null, current: null, acceptFields: [], images, flags: [], unsure: [], roleLine: '', changeKey: null,
    workflowId: null, applied: null, createdAt: new Date(T0), updatedAt: new Date(T0), decidedAt: null, ...rest,
  });
  await db.doc(`github_repos/${repoId}`).set({
    repoId, names: [name], status: 'proposed', itemId: id, baseline: null, decidedChangeKeys: [], updatedAt: new Date(T0), ...entry,
  });
  return id;
}

const target = (over = {}) => project({ id: 'mine', title: 'Mine', desc: 'Old text.', links: [link('octo/first')], custom: 'kept', ...over });
async function seedUpdate(over = {}, where = {}) {
  const mine = target();
  world.github['octo/first'] = rawRepo({ id: 9, full_name: 'octo/first' });
  await site({ draft: [project(), mine], published: [mine], ...where });
  const { proposal, ...rest } = over;
  return seedNew({
    kind: 'update', targetProjectId: 'mine', current: mine, acceptFields: ['links'],
    proposal: { links: [link('octo/first'), link('octo/demo')], ...proposal }, ...rest,
  });
}

// A change to a project that is linked to the repository already.
async function seedChange(over = {}) {
  const mine = target({ links: [link('octo/demo')], repoId: 42 });
  await site({ draft: [mine], published: [mine] });
  const id = await seedNew({ kind: 'update', targetProjectId: 'mine', current: mine, changeKey: 'abc123', images: [], acceptFields: ['desc'],
    proposal: { ...mine, desc: 'New text.' }, ...over }, { entry: { status: 'linked', itemId: null } });
  const ref = db.doc(`review_items/${id}`);
  await db.doc(`review_items/${id}_abc123`).set((await ref.get()).data());
  await ref.delete();
  return `${id}_abc123`;
}

const read = async (path) => (await db.doc(path).get()).data();
const item = (id = 'repo_42') => read(`review_items/${id}`);
const ledger = (id = 42) => read(`github_repos/${id}`);
const draft = async () => (await read('content/draft')).content;
const projects = async () => (await draft()).projects;
const setItem = (over, id = 'repo_42') => db.doc(`review_items/${id}`).update(over);
const setProject = async (index, over) => {
  const list = await projects();
  list[index] = { ...list[index], ...over };
  await db.doc('content/draft').update({ 'content.projects': list });
};
// Without the ledger entries of other repositories: what a link leads to may be remembered.
const everything = async () => {
  const all = [await ledger()];
  for (const name of ['review_items', 'content']) {
    (await db.collection(name).get()).forEach((doc) => all.push([doc.ref.path, doc.data()]));
  }
  return all;
};
// Runs `work` and checks that no document changed.
async function unchanged(work) {
  const was = await everything();
  await work();
  assert.deepEqual(await everything(), was);
}
const liveClaim = (over = 60e3) => ({ claim: { id: 'other', until: new Date(T0 + over) } });

/* ---------- approve: new ---------- */

test('approving a new item puts its project first in the draft only', async () => {
  const old = project();
  await site({ draft: [old], published: [old], bot: { providers: { byProvider: { gemini: { apiKey: 'k' } } } } });
  const live = await read('content/published');
  const was = await read('content/draft');
  const id = await seedNew({}, { entry: { claim: { id: 'dead', until: new Date(T0 - 1) } } });
  clock += 5000;
  assert.deepEqual(await ok('approveItem', { id }), { outcome: 'approved', itemId: id, projectId: 'demo-app' });

  const { proposal, ...saved } = await item();
  const now = await read('content/draft');
  assert.deepEqual(now.content, { ...was.content, projects: [proposal, old] });
  assert.equal(now.content.projects[0].repoId, 42);
  assert.equal(now.other, 1);
  assert.notEqual(now.updatedAt.toMillis(), T0);
  assert.deepEqual(await read('content/published'), live);
  assert.deepEqual([saved.status, saved.decidedAt.toMillis(), saved.applied], ['approved', T0 + 5000, { projectId: 'demo-app', before: null, after: proposal }]);
  const entry = await ledger();
  assert.deepEqual([entry.status, entry.itemId, entry.claim.id], ['approved', id, 'dead']);
  // Undo needs the candidates that were not chosen, too.
  assert.deepEqual([saved.images.length, world.deleted], [2, []]);
});

test('approving uses the stored item, not what the request holds', async () => {
  const id = await seedNew();
  await ok('approveItem', { id, proposal: { title: 'Injected' }, repoId: 7, status: 'x' });
  assert.equal((await projects())[0].title, 'Demo App');
});

test('a role line becomes the last sentence of the description', async () => {
  for (const [desc, roleLine, expected] of [
    ['A demo.', 'I did the design', 'A demo. I did the design.'],
    ['A demo', ' I did the design. ', 'A demo. I did the design.'],
    ['A demo. I did the design.', 'I did the design.', 'A demo. I did the design.'],
    ['A demo.', '  ', 'A demo.'],
  ]) {
    await site({});
    const id = await seedNew({ roleLine, proposal: { desc } });
    await ok('approveItem', { id });
    assert.equal((await projects())[0].desc, expected);
    assert.equal((await item()).proposal.desc, desc);
  }
});

test('title, description and thumbnail are required; the gallery is not', async () => {
  const id = await seedNew({ roleLine: 'I helped.', proposal: { title: ' ', desc: '', image: '' } });
  await unchanged(() => fails('approveItem', { id }, 'missing-fields', 400, { fields: ['title', 'desc', 'image'] }));
  await seedNew({ proposal: { gallery: '' } });
  await ok('approveItem', { id });
  const [added] = await projects();
  assert.ok(added.image);
  assert.equal(added.gallery, added.image);
});

test('approving twice at once adds one project', async () => {
  const id = await seedNew();
  const results = await Promise.all([1, 2, 3].map(() => call('approveItem', { id })));
  assert.deepEqual(results.map((res) => res.status).sort(), [200, 409, 409]);
  assert.equal((await projects()).length, 1);
  await fails('approveItem', { id }, 'review-item-approved', 409);
});

test('a repository that became a project meanwhile is not added again', async () => {
  const id = await seedNew({}, { entry: { names: ['octo/old-name', 'octo/demo'] } });
  const exact = [{ repoId: 42 }, { links: [link('octo/demo')] }, { links: [link('Octo/Old-Name')] }];
  for (const over of exact) {
    for (const where of ['draft', 'published']) {
      await site({ [where]: [project({ id: 'there', ...over })] });
      await unchanged(() => fails('approveItem', { id }, 'already-project', 409, { projectId: 'there' }));
    }
  }
  // A link under a name nobody has seen yet: GitHub knows where it leads.
  await site({ draft: [project({ id: 'there', links: [link('octo/older')] })] });
  world.github['octo/older'] = rawRepo();
  await fails('approveItem', { id }, 'already-project', 409, { projectId: 'there' });
});

test('a repository linked from a project of another repository gets no second project', async () => {
  const names = { entry: { names: ['octo/app-api', 'octo/api-old'] }, repoId: 43, name: 'octo/app-api' };
  await db.doc('github_repos/42').set({ repoId: 42, names: ['octo/app'], status: 'linked', itemId: null, baseline: null, decidedChangeKeys: [], updatedAt: new Date(T0) });
  for (const href of ['Octo/App-API', 'octo/api-old']) {
    for (const where of ['draft', 'published']) {
      const mono = project({ id: 'app', repoId: 42, links: [link('octo/app'), link(href)] });
      const id = await seedNew({}, names);
      await site({ [where]: [mono] });
      await unchanged(() => fails('approveItem', { id }, 'already-project', 409, { projectId: 'app' }));
      await seedNew({ kind: 'update', targetProjectId: 'app', current: mono, acceptFields: ['desc'] }, names);
      await fails('convertToNew', { id }, 'already-project', 409, { projectId: 'app' });
      assert.equal((await item(id)).kind, 'update');
      if (where === 'draft') await ok('approveItem', { id }); // its own target does not block it
    }
  }
});

test('while a project link cannot be confirmed nothing is approved', async () => {
  const id = await seedNew();
  await site({ published: [project({ links: [link('octo/other')] })] });
  world.github['octo/other'] = 500;
  await unchanged(() => fails('approveItem', { id }, 'github-unavailable', 502));
  // An exact match is certain without it.
  await site({ draft: [project({ repoId: 42 })], published: [project({ links: [link('octo/other')] })] });
  await fails('approveItem', { id }, 'already-project', 409, { projectId: 'p1' });
});

test('a link added after the links were looked up is not trusted', async () => {
  const id = await seedNew();
  await site({ draft: [project({ links: [link('octo/other')] })] });
  world.github['octo/other'] = rawRepo({ id: 9, full_name: 'octo/other' });
  world.onAsk = async () => { world.onAsk = null; await setProject(0, { links: [link('octo/unseen')] }); };
  await fails('approveItem', { id }, 'github-unavailable', 502);
  assert.equal((await item()).status, 'pending');
});

test('a draft without updatedAt works, but a missing draft is never made up', async () => {
  const id = await seedNew();
  await db.doc('content/draft').set({ content: { projects: [project()] } });
  await ok('approveItem', { id });
  assert.ok((await read('content/draft')).updatedAt);
  // The published site has no bot keys, so a draft made from it would lose them.
  await seedNew();
  for (const remove of [() => db.doc('content/draft').set({ updatedAt: new Date(T0) }), () => db.doc('content/draft').delete()]) {
    await remove();
    await unchanged(() => fails('approveItem', { id }, 'draft-missing', 409));
  }
  const update = await seedUpdate();
  await db.doc('content/draft').delete();
  await unchanged(() => fails('approveItem', { id: update }, 'draft-missing', 409));
});

test('a taken project ID gets a number', async () => {
  await site({ draft: [project({ id: 'demo-app' })], published: [project({ id: 'demo-app-2' })] });
  const id = await seedNew();
  assert.equal((await ok('approveItem', { id })).projectId, 'demo-app-3');
  assert.equal((await projects())[0].id, 'demo-app-3');
  assert.equal((await item()).applied.projectId, 'demo-app-3');
});

test('the project ID comes from the title at approval', async () => {
  const id = await seedNew({ proposal: { title: ' Live House ' } });
  assert.equal((await ok('approveItem', { id })).projectId, 'live-house');
  assert.deepEqual([(await projects())[0].id, (await projects())[0].title], ['live-house', 'Live House']);
});

test('an item being drafted again cannot be decided or edited', async () => {
  const id = await seedNew({}, { entry: liveClaim() });
  await unchanged(async () => {
    await fails('approveItem', { id }, 'review-busy', 409);
    await fails('saveItem', { id, roleLine: 'x' }, 'review-busy', 409);
    const { failed } = await ok('rejectItems', { ids: [id] });
    assert.equal(failed[0].error, 'review-busy');
  });
  clock += 60e3;
  await ok('approveItem', { id });
  await seedUpdate();
  await db.doc('github_repos/42').update({ claim: { id: 'other', until: new Date(clock + 1) } });
  await fails('convertToNew', { id }, 'review-busy', 409);
});

test('unknown items and wrong states', async () => {
  for (const action of ['approveItem', 'saveItem', 'restoreItem', 'undoApproval', 'convertToNew']) {
    for (const id of ['repo_1', 'a/b', '', undefined, 7, { a: 1 }]) await fails(action, { id }, 'review-item-not-found', 404);
  }
  const id = await seedNew({ status: 'rejected' });
  for (const action of ['approveItem', 'saveItem', 'undoApproval', 'convertToNew']) await fails(action, { id }, 'review-item-rejected', 409);
  await setItem({ status: 'pending' });
  for (const action of ['restoreItem', 'undoApproval']) await fails(action, { id }, 'review-item-pending', 409);
  await setItem({ status: 'approved' });
  for (const action of ['approveItem', 'saveItem', 'restoreItem', 'convertToNew']) await fails(action, { id }, 'review-item-approved', 409);
});

/* ---------- approve: update ---------- */

test('an update changes only the accepted fields of its target', async () => {
  const id = await seedUpdate({ acceptFields: ['desc', 'links'], roleLine: 'I led it.', proposal: { desc: 'New text.' } });
  const live = await read('content/published');
  const was = await projects();
  assert.deepEqual(await ok('approveItem', { id }), { outcome: 'approved', itemId: id, projectId: 'mine' });
  const links = [link('octo/first'), link('octo/demo')];
  assert.deepEqual(await projects(), [was[0], { ...was[1], desc: 'New text. I led it.', links }]);
  assert.deepEqual(await read('content/published'), live);
  assert.deepEqual((await item()).applied, {
    projectId: 'mine', before: { desc: 'Old text.', links: [link('octo/first')] }, after: { desc: 'New text. I led it.', links },
  });
  assert.equal((await ledger()).status, 'approved');
});

test('an update is not blocked by its own target, but by any other project', async () => {
  const id = await seedUpdate();
  world.github['octo/first'] = 500;
  await setProject(1, { links: [link('octo/first'), link('octo/demo')], repoId: 42 });
  await ok('approveItem', { id });
  await seedUpdate();
  await setProject(0, { links: [link('octo/demo')] });
  await fails('approveItem', { id }, 'already-project', 409, { projectId: 'p1' });
});

test('an update whose target is gone or has no ID', async () => {
  const id = await seedUpdate({}, { draft: [project()] });
  await unchanged(() => fails('approveItem', { id }, 'target-missing', 409));
  await setItem({ targetProjectId: null });
  const { id: _, ...noId } = project();
  await site({ draft: [noId, project({ id: null })] });
  await unchanged(() => fails('approveItem', { id }, 'target-missing', 409));
});

test('an update needs a field to accept, and accepted fields must be filled', async () => {
  const id = await seedUpdate({ acceptFields: [] });
  await fails('approveItem', { id }, 'nothing-selected', 400);
  await setItem({ acceptFields: ['desc', 'gallery'], 'proposal.desc': '', 'proposal.title': '', 'proposal.gallery': '' });
  await fails('approveItem', { id }, 'missing-fields', 400, { fields: ['desc'] });
  await setItem({ acceptFields: ['gallery'] });
  await ok('approveItem', { id });
  assert.equal((await projects())[1].gallery, 'assets/projects/i.svg');
});

test('a field edited in the draft meanwhile is shown first and approved after that', async () => {
  const id = await seedUpdate({ acceptFields: ['desc', 'cat', 'tags', 'links'], proposal: { desc: 'New text.', cat: 'New cat', tags: ['T'] } });
  // `tags` was edited to what is proposed, `title` is not accepted.
  await setProject(1, { desc: 'Edited.', tags: ['T'], title: 'Edited title', links: [link('octo/first'), link('octo/second')] });
  world.github['octo/second'] = rawRepo({ id: 10, full_name: 'octo/second' });
  const was = [await read('content/draft'), await read('content/published'), await ledger()];
  await fails('approveItem', { id }, 'changed-since', 409, { fields: ['desc'] });
  assert.deepEqual([await read('content/draft'), await read('content/published'), await ledger()], was);
  const live = (await projects())[1];
  const saved = await item();
  assert.deepEqual([saved.status, saved.current, saved.applied], ['pending', live, null]);
  await ok('approveItem', { id });
  assert.deepEqual((await projects())[1], {
    ...live, desc: 'New text.', cat: 'New cat', links: ['octo/first', 'octo/second', 'octo/demo'].map(link),
  });
});

test('two updates of one project keep each other\'s links', async () => {
  const first = await seedUpdate();
  const second = await seedNew({
    kind: 'update', targetProjectId: 'mine', current: target(), acceptFields: ['links'],
    proposal: { links: [link('octo/first'), link('octo/two')] },
  }, { repoId: 43, name: 'octo/two' });
  await ok('approveItem', { id: first });
  await ok('approveItem', { id: second });
  const hrefs = async () => (await projects())[1].links.map((l) => l.href.split('/').slice(3).join('/'));
  assert.deepEqual(await hrefs(), ['octo/first', 'octo/demo', 'octo/two']);
  // The first one no longer has the links it left, so they stay as they are.
  assert.deepEqual((await ok('undoApproval', { id: first })).kept, ['links']);
  assert.deepEqual((await ok('undoApproval', { id: second })).restored, ['links']);
  assert.deepEqual(await hrefs(), ['octo/first', 'octo/demo']);
  await ok('approveItem', { id: first });
  await ok('approveItem', { id: second });
  assert.deepEqual(await hrefs(), ['octo/first', 'octo/demo', 'octo/two']);
});

test('a link the owner removed or renamed in the form changes, others stay', async () => {
  const [a, b, c, added] = ['a', 'b', 'c', 'added'].map((n) => ({ label: n, href: `https://${n}.example.com` }));
  const renamed = { ...b, label: 'Renamed' };
  const current = target({ links: [a, b, c] });
  const cases = [
    [[a, b, c], [c, renamed, link('octo/demo')]], // nothing changed meanwhile: exactly what the form shows
    [[a, b, c, added], [c, added, renamed, link('octo/demo')]],
    [[{ ...a, label: 'relabelled' }, c], [c, renamed, link('octo/demo')]],
  ];
  for (const [live, expected] of cases) {
    const id = await seedUpdate({ current, proposal: { links: [c, renamed, link('octo/demo')] } });
    await setProject(1, { links: live });
    await ok('approveItem', { id });
    assert.deepEqual((await projects())[1].links, expected);
  }
});

test('undoing merged links keeps those added by others, also when approved again', async () => {
  const id = await seedUpdate();
  const other = { label: 'Docs', href: 'https://docs.example.com' };
  await setProject(1, { links: [link('octo/first'), other] });
  for (let i = 0; i < 2; i += 1) {
    await ok('approveItem', { id });
    assert.deepEqual((await projects())[1].links, [link('octo/first'), other, link('octo/demo')]);
    assert.deepEqual((await ok('undoApproval', { id })).restored, ['links']);
    assert.deepEqual((await projects())[1].links, [link('octo/first'), other]);
  }
});

test('a change to a linked project is approved without asking about other links', async () => {
  const id = await seedChange();
  await ok('approveItem', { id });
  assert.equal((await projects())[0].desc, 'New text.');
  const entry = await ledger();
  assert.deepEqual([entry.status, entry.itemId, entry.decidedChangeKeys, world.asked], ['linked', null, ['abc123'], []]);
  await ok('undoApproval', { id });
  assert.equal((await projects())[0].desc, 'Old text.');
  assert.deepEqual([(await ledger()).status, (await ledger()).decidedChangeKeys], ['linked', []]);
});

/* ---------- undo ---------- */

test('undoing a new item removes only its project', async () => {
  const id = await seedNew();
  await site({ draft: [project()] });
  await ok('approveItem', { id });
  await db.doc('content/draft').update({ 'content.hero.name': 'Edited later' });
  assert.deepEqual(await ok('undoApproval', { id }), {
    outcome: 'undone', itemId: id, projectId: 'demo-app', removed: true, restored: [], kept: [], published: false,
  });
  const content = await draft();
  assert.deepEqual([content.projects, content.hero.name], [[project()], 'Edited later']);
  const saved = await item();
  assert.deepEqual([saved.status, saved.applied, saved.decidedAt, saved.images.length], ['pending', null, null, 2]);
  assert.equal((await ledger()).status, 'proposed');
  assert.deepEqual(world.deleted, []);
  await ok('approveItem', { id });
  assert.equal((await projects()).length, 2);
});

test('undo says when the project is on the published site too', async () => {
  const id = await seedNew();
  await ok('approveItem', { id });
  await db.doc('content/published').set({ content: await draft() });
  const live = await read('content/published');
  assert.equal((await ok('undoApproval', { id })).published, true);
  assert.deepEqual(await read('content/published'), live);
});

test('undoing a project that was edited needs a confirmation', async () => {
  const id = await seedNew();
  await ok('approveItem', { id });
  const [added] = await projects();
  // The same values in another key order are not an edit.
  await db.doc('content/draft').update({ 'content.projects': [Object.fromEntries(Object.entries(added).reverse())] });
  await setProject(0, { title: 'Better', tags: ['JS', 'CSS'], note: 'mine' });
  for (const confirm of [undefined, false, 'true', 1]) {
    await unchanged(() => fails('undoApproval', { id, confirm }, 'edited-since', 409, { fields: ['tags', 'title', 'note'].sort() }));
  }
  assert.equal((await ok('undoApproval', { id, confirm: true })).removed, true);
  assert.deepEqual(await projects(), []);
});

test('undoing when the project was deleted already', async () => {
  const id = await seedNew();
  await ok('approveItem', { id });
  await site({ draft: [project()] });
  const was = await read('content/draft');
  assert.equal((await ok('undoApproval', { id })).removed, false);
  assert.deepEqual(await read('content/draft'), was);
  assert.equal((await item()).status, 'pending');
});

test('undoing an update restores only fields that were not edited since', async () => {
  const { cat: _, ...withoutCat } = target();
  const id = await seedUpdate({ acceptFields: ['desc', 'links', 'cat'], proposal: { desc: 'New text.', cat: 'New cat' }, current: withoutCat });
  await site({ draft: [project(), withoutCat], published: [withoutCat] });
  await ok('approveItem', { id });
  await setProject(1, { desc: 'My own words.', title: 'Renamed' });
  assert.deepEqual(await ok('undoApproval', { id }), {
    outcome: 'undone', itemId: id, projectId: 'mine', removed: false, restored: ['cat', 'links'], kept: ['desc'], published: false,
  });
  const expected = { ...withoutCat, desc: 'My own words.', title: 'Renamed' };
  assert.deepEqual(await projects(), [project(), expected]);
  const saved = await item();
  assert.deepEqual([saved.status, saved.current], ['pending', expected]);
});

test('undoing an update says whether the change is on the published site', async () => {
  const id = await seedUpdate();
  await ok('approveItem', { id });
  await db.doc('content/published').set({ content: await draft() });
  assert.equal((await ok('undoApproval', { id })).published, true);
});

/* ---------- reject and restore ---------- */

test('rejecting ten items marks all of them and deletes their images', async () => {
  const ids = [];
  for (let i = 0; i < 10; i += 1) ids.push(await seedNew({}, { repoId: 100 + i, name: `octo/r${i}` }));
  assert.deepEqual(await ok('rejectItems', { ids: [...ids, ids[0]] }), { outcome: 'rejected', rejected: ids, failed: [] });
  for (let i = 0; i < 10; i += 1) {
    const saved = await item(ids[i]);
    assert.deepEqual([saved.status, saved.decidedAt.toMillis(), (await ledger(100 + i)).status], ['rejected', T0, 'rejected']);
  }
  assert.equal(world.deleted.length, 20);
  assert.deepEqual(await projects(), []);
});

test('one bad ID does not stop the others', async () => {
  const good = await seedNew();
  const done = await seedNew({ status: 'approved' }, { repoId: 43, name: 'octo/two' });
  const { rejected, failed } = await ok('rejectItems', { ids: ['repo_1', done, null, good] });
  assert.deepEqual(rejected, [good]);
  assert.deepEqual(failed.map(({ id, error }) => [id, error]), [
    ['repo_1', 'review-item-not-found'], [done, 'review-item-approved'], [null, 'review-item-not-found'],
  ]);
  assert.ok(failed.every(({ message }) => message.length > 10));
  assert.equal((await item(done)).status, 'approved');
  assert.ok(world.deleted.every((path) => path.includes('repo_42/')));
});

test('an unexpected failure is reported for that item only, without its text', async () => {
  const [a, b] = [await seedNew(), await seedNew({}, { repoId: 43, name: 'octo/two' })];
  let calls = 0;
  const flaky = new Proxy(db, {
    get(to, key) {
      if (key === 'runTransaction') return (work) => { calls += 1; if (calls === 1) throw new Error('SECRET'); return db.runTransaction(work); };
      return typeof to[key] === 'function' ? to[key].bind(to) : to[key];
    },
  });
  const { body } = await call('rejectItems', { ids: [a, b] }, { ...deps(), db: flaky });
  assert.deepEqual([body.rejected, body.failed.map((f) => [f.id, f.error])], [[b], [[a, 'internal']]]);
  assert.ok(!JSON.stringify([body, logs]).includes('SECRET'));
  assert.ok(logs.length > 0);
});

test('a list of IDs is required, with at most 100', async () => {
  for (const ids of [undefined, 'repo_42', [], {}, Array(101).fill('repo_42')]) await fails('rejectItems', { ids }, 'invalid-request', 400);
});

test('images a project shows survive a rejection, and a failed delete is only logged', async () => {
  const id = await seedNew();
  const [first, second] = (await item()).images;
  await site({ published: [project({ gallery: first.url })] });
  await ok('rejectItems', { ids: [id] });
  assert.deepEqual(world.deleted, [second.path]);
  await seedNew();
  world.deleteFails = true;
  assert.deepEqual((await ok('rejectItems', { ids: [id] })).rejected, [id]);
});

test('images of an item that was approved once are kept', async () => {
  const id = await seedNew();
  await ok('approveItem', { id });
  await ok('undoApproval', { id });
  await ok('saveItem', { id, roleLine: 'x' });
  await ok('rejectItems', { ids: [id] });
  world.github['octo/demo'] = rawRepo();
  await ok('restoreItem', { id });
  assert.deepEqual(world.deleted, []);
  await db.doc(`review_items/${id}`).update({ images: [imageOf(id, 'ccc')] }); // drafted after the approval
  await ok('rejectItems', { ids: [id] });
  assert.deepEqual(world.deleted, [`public/review/${id}/ccc.png`]);
});

test('rejecting a change remembers it and leaves the repository status alone', async () => {
  const id = await seedChange();
  await db.doc('github_repos/42').update({ decidedChangeKeys: ['older'] });
  await ok('rejectItems', { ids: [id] });
  const entry = await ledger();
  assert.deepEqual([entry.status, entry.itemId, entry.decidedChangeKeys], ['linked', null, ['older', 'abc123']]);
  assert.equal((await item(id)).status, 'rejected');
});

test('restoring drafts a rejected item again', async () => {
  const id = await seedNew();
  await ok('rejectItems', { ids: [id] });
  world.github['octo/demo'] = rawRepo();
  assert.deepEqual(await ok('restoreItem', { id }), { outcome: 'drafted', itemId: id, projectId: null });
  const saved = await item();
  assert.deepEqual([saved.status, saved.proposal.title, (await ledger()).status], ['pending', 'Again', 'proposed']);
});

/* ---------- convert ---------- */

test('an update can become a new project with only its own links', async () => {
  const id = await seedUpdate();
  assert.deepEqual(await ok('convertToNew', { id }), { outcome: 'converted', itemId: id });
  const saved = await item();
  assert.deepEqual([saved.kind, saved.targetProjectId, saved.current, saved.acceptFields, saved.status], ['new', null, null, [], 'pending']);
  assert.deepEqual(saved.proposal.links, [link('octo/demo'), { label: 'Live Site', href: 'https://demo.example.com/' }]);
  assert.deepEqual([saved.proposal.title, saved.proposal.repoId], ['Demo App', 42]);
  world.asked = [];
  await setProject(0, { links: [link('octo/unknown')] });
  await unchanged(() => ok('convertToNew', { id }));
  assert.deepEqual(world.asked, []);
  await setProject(0, { links: [] });
  await ok('approveItem', { id });
  assert.deepEqual((await projects()).map((p) => p.id), ['demo-app', 'p1', 'mine']);
});

test('an update of a project without an ID can become a new project', async () => {
  const id = await seedUpdate({ targetProjectId: null });
  await ok('convertToNew', { id });
  assert.equal((await item()).kind, 'new');
});

test('a repository on the site does not become a second project', async () => {
  const id = await seedUpdate();
  await setProject(1, { links: [link('octo/demo')] });
  await unchanged(() => fails('convertToNew', { id }, 'already-project', 409, { projectId: 'mine' }));
  await seedUpdate();
  world.github['octo/first'] = 503;
  await db.recursiveDelete(db.collection('github_repos'));
  await unchanged(() => fails('convertToNew', { id }, 'github-unavailable', 502));
  const change = await seedChange();
  await unchanged(() => fails('convertToNew', { id: change }, 'already-project', 409, { projectId: 'mine' }));
});

/* ---------- save ---------- */

test('edits are saved field by field', async () => {
  const id = await seedNew({ flags: ['needs-images', 'draft-failed'] });
  const own = (await item()).images[1].url;
  clock += 1000;
  const edits = {
    title: 'New Name', cat: 'Tools', type: '.tool', desc: 'Two\nlines.', tags: [' A ', 'A', '', 'B'], skills: ['rag'],
    links: [{ label: ' Live ', href: ' https://x.example.com ', extra: 1 }, { label: '', href: '' }], image: own,
  };
  const result = await ok('saveItem', { id, proposal: edits, roleLine: 'I helped.' });
  const saved = await item();
  assert.deepEqual(result, { outcome: 'saved', itemId: id, proposal: saved.proposal });
  assert.deepEqual(saved.proposal, {
    ...edits, id: 'demo-app', tags: ['A', 'B'], links: [{ label: 'Live', href: 'https://x.example.com' }], gallery: own, repoId: 42,
  });
  assert.deepEqual([saved.roleLine, saved.updatedAt.toMillis(), saved.status, saved.flags], ['I helped.', T0 + 1000, 'pending', ['draft-failed']]);
  await ok('saveItem', { id, proposal: { image: '', title: '' } });
  assert.deepEqual([(await item()).flags, (await item()).proposal.title], [['draft-failed', 'needs-images'], '']);
});

test('the whole proposal can be sent back, but nothing else can be set', async () => {
  const id = await seedNew();
  const { proposal } = await item();
  const edited = { ...proposal, title: 'Live House' };
  for (const sent of [edited, edited, { ...edited, id: 'other' }]) await ok('saveItem', { id, proposal: sent });
  assert.deepEqual((await item()).proposal, edited);
  await unchanged(async () => {
    for (const over of [{ repoId: 7 }, { status: 'approved' }, { applied: {} }, { images: [] }, { targetProjectId: 'p1' }]) {
      await fails('saveItem', { id, proposal: over }, 'invalid-fields', 400, { fields: Object.keys(over) });
    }
    await fails('saveItem', JSON.parse(`{"id":"${id}","proposal":{"__proto__":{"a":1}}}`), 'invalid-fields', 400, { fields: ['__proto__'] });
  });
  const was = await item();
  await ok('saveItem', { id, roleLine: '', status: 'approved', repoId: 7, images: [], applied: {}, targetProjectId: 'p1', kind: 'update' });
  assert.deepEqual({ ...(await item()) }, was);
});

test('values of the wrong type, length or kind are refused', async () => {
  const id = await seedNew();
  const other = imageOf('repo_43', 'aaa').url;
  const bad = {
    title: [7, null, 'x'.repeat(121)],
    cat: [{}, 'x'.repeat(121)],
    type: [1, '', 'x'.repeat(21)],
    desc: [[], 'x'.repeat(3001)],
    tags: ['a', [1], Array.from({ length: 31 }, (_, i) => `t${i}`), ['x'.repeat(61)]],
    skills: ['web', ['cooking'], [1]],
    links: [{}, [null], [{ label: 'x', href: 'javascript:alert(1)' }], [{ label: 'x', href: '' }], [{ label: '', href: 'https://a.example.com' }],
      [{ label: 'x', href: 'https://user@a.example.com' }], [{ label: 1, href: 'https://a.example.com' }], [{ label: 'x', href: '/x' }]],
    image: [1, 'https://evil.example.com/a.png', 'data:image/png;base64,AA', 'assets/../admin.html', 'assets/x.js', '/assets/a.png', other,
      other.replace('demo.appspot.com', 'else.appspot.com'), `${STORAGE}private%2Fa.png?alt=media`, 'http://storage.googleapis.com/demo.appspot.com/public/a.png',
      other.replace('firebasestorage.googleapis.com', 'firebasestorage.googleapis.com.evil.example.com'), `${STORAGE}%E0%A4%A`,
      ...['../../else', '%2e%2e/%2e%2e/else', '..\\..\\else', '.\n./../else'].map((path) => `https://storage.googleapis.com/demo.appspot.com/public/${path}/a.png`)],
    gallery: ['javascript:x'],
  };
  await unchanged(async () => {
    for (const [field, values] of Object.entries(bad)) {
      for (const value of values) await fails('saveItem', { id, proposal: { [field]: value } }, 'invalid-fields', 400, { fields: [field] });
    }
    await fails('saveItem', { id, proposal: 'x', roleLine: 7 }, 'invalid-fields', 400, { fields: ['proposal', 'roleLine'] });
    await fails('saveItem', { id, roleLine: 'x'.repeat(301) }, 'invalid-fields', 400, { fields: ['roleLine'] });
    await fails('saveItem', { id, acceptFields: ['desc'] }, 'invalid-fields', 400, { fields: ['acceptFields'] });
  });
});

test('images may come from this site and its own Storage', async () => {
  const id = await seedNew();
  for (const image of [
    'assets/projects/dtp-card.svg', `${STORAGE}public%2Fimages%2Fprojects%2Fp-thumb-1.webp?alt=media&token=abc`,
    'https://storage.googleapis.com/demo.appspot.com/public/agent-upload/up_1.png', '',
  ]) {
    await ok('saveItem', { id, proposal: { image } });
    assert.equal((await item()).proposal.image, image);
  }
});

test('on an update, accepted fields are saved and existing odd values stay', async () => {
  const odd = { skills: ['retired'], links: [{ label: '', href: 'x' }], image: 'https://elsewhere.example.com/a.png' };
  const id = await seedUpdate({ proposal: odd, current: target({ gallery: 'https://elsewhere.example.com/g.png' }) });
  await ok('saveItem', { id, acceptFields: ['desc', 'tags', 'desc'], proposal: { ...odd, skills: ['retired', 'web'], gallery: 'https://elsewhere.example.com/g.png' } });
  const saved = await item();
  assert.deepEqual([saved.acceptFields, saved.proposal.skills], [['desc', 'tags'], ['retired', 'web']]);
  await unchanged(async () => {
    for (const acceptFields of ['desc', ['repoId'], ['id'], [1], ['__proto__']]) {
      await fails('saveItem', { id, acceptFields }, 'invalid-fields', 400, { fields: ['acceptFields'] });
    }
  });
  await ok('saveItem', { id, acceptFields: [] });
  assert.deepEqual((await item()).acceptFields, []);
});

/* ---------- generated image ---------- */

const seedBare = (over = {}, where) => seedNew({
  images: [], flags: ['needs-images', 'draft-failed'], ...over, proposal: { image: '', gallery: '', ...over.proposal },
}, where);
// The database, with `run(number, work)` in place of its transactions.
const withTransactions = (run) => {
  let calls = 0;
  return { ...deps(), db: new Proxy(db, {
    get(to, key) {
      if (key === 'runTransaction') return (work) => { calls += 1; return run(calls, work); };
      return typeof to[key] === 'function' ? to[key].bind(to) : to[key];
    },
  }) };
};

test('a generated thumbnail is stored, chosen and clears needs-images', async () => {
  const id = await seedBare();
  clock += 1000;
  const was = await item();
  const result = await ok('generateImage', { id, slot: 'image', prompt: '  A blue house.  ' });
  const [{ path, buffer, options }] = world.saved;
  assert.match(path, /^public\/review\/repo_42\/[0-9a-f]{24}\.png$/);
  assert.deepEqual([buffer, options], [png(), { contentType: 'image/png', resumable: false, metadata: { cacheControl: 'public, max-age=31536000' } }]);
  const image = {
    url: `${STORAGE}${encodeURIComponent(path)}?alt=media`, path, name: 'generated.png', width: 1024, height: 768, source: 'generated',
  };
  const proposal = { ...was.proposal, image: image.url };
  assert.deepEqual(result, { outcome: 'generated', itemId: id, image, proposal });
  const { updatedAt, ...saved } = await item();
  const { updatedAt: _, ...before } = was;
  assert.deepEqual(saved, { ...before, images: [image], proposal, flags: ['draft-failed'] });
  assert.equal(updatedAt.toMillis(), T0 + 1000);
  assert.deepEqual([world.prompts, world.capChecks, world.deleted], [['A blue house.'], 1, []]);
  // From here on it is an image of the item like any other.
  await ok('saveItem', { id, proposal: { gallery: image.url } });
  await ok('rejectItems', { ids: [id] });
  assert.deepEqual(world.deleted, [path]);
});

test('a generated gallery image does not stand in for a thumbnail', async () => {
  const id = await seedBare();
  const { image } = await ok('generateImage', { id, slot: 'gallery' });
  const saved = await item();
  assert.deepEqual([saved.proposal.image, saved.proposal.gallery], ['', image.url]);
  assert.ok(saved.flags.includes('needs-images'));
  await ok('generateImage', { id, slot: 'image' });
  assert.deepEqual([(await item()).flags, (await item()).images.length], [['draft-failed'], 2]);
});

test('without a prompt, the title, category and description describe the subject', async () => {
  const id = await seedBare({ proposal: { desc: 'Shows trains.' } });
  for (const prompt of [undefined, null, '', ' \n ']) await ok('generateImage', { id, slot: 'image', prompt });
  assert.equal(new Set(world.prompts).size, 1);
  for (const text of ['Demo App', 'Web', 'Shows trains.']) assert.ok(world.prompts[0].includes(text));
});

test('a bad slot or prompt and an item in the wrong state cost nothing', async () => {
  const id = await seedBare();
  await unchanged(async () => {
    for (const slot of [undefined, 'thumb', 'title', '__proto__', ['image'], 1]) await fails('generateImage', { id, slot }, 'invalid-fields', 400, { fields: ['slot'] });
    for (const prompt of [1, {}, ['a'], 'x'.repeat(1001)]) await fails('generateImage', { id, slot: 'image', prompt }, 'invalid-fields', 400, { fields: ['prompt'] });
    for (const wrong of ['repo_1', 'a/b', undefined]) await fails('generateImage', { id: wrong, slot: 'image' }, 'review-item-not-found', 404);
  });
  for (const status of ['approved', 'rejected']) {
    await setItem({ status });
    await unchanged(() => fails('generateImage', { id, slot: 'image' }, `review-item-${status}`, 409));
  }
  await seedBare({}, { entry: liveClaim() });
  await unchanged(() => fails('generateImage', { id, slot: 'image' }, 'review-busy', 409));
  assert.deepEqual([world.prompts, world.saved, world.capChecks], [[], [], 0]);
  await seedBare();
  await ok('generateImage', { id, slot: 'image', prompt: ` ${'x'.repeat(1000)} ` });
});

test('the daily cap stops it before anything is generated', async () => {
  const id = await seedBare();
  world.capReached = true;
  await unchanged(async () => {
    assert.deepEqual(await ok('generateImage', { id, slot: 'image' }), { outcome: 'cap', itemId: id, projectId: null });
  });
  assert.deepEqual([world.capChecks, world.prompts, world.saved], [1, [], []]);
});

test('without an image key the existing message is shown and nothing changes', async () => {
  const id = await seedBare();
  const generateImage = createGenerateImage({
    getAgentConfig: async () => ({}), resolveImageGenConfig: () => ({ imageGemini: null, imageOpenai: null, imagePrefer: null }),
    generate: multimodal.generateImage,
  });
  await unchanged(async () => {
    const { status, body } = await call('generateImage', { id, slot: 'image' }, { ...deps(), generateImage });
    assert.deepEqual([status, body.error], [400, 'no-image-key']);
    assert.match(body.message, /^No image-generation key configured\. Add a Gemini key .* text-only\.$/);
  });
  assert.deepEqual(world.saved, []);
});

test('JPEG and WebP pictures are stored as what they are', async () => {
  const jpeg = Buffer.from(`ffd8ffe000104a46494600010100000100010000${'ffc00011080200030003012200021101031101'}${'00'.repeat(8)}`, 'hex');
  const webp = Buffer.concat([Buffer.from('RIFF\x16\0\0\0WEBPVP8X\x0a\0\0\0', 'latin1'), Buffer.from('00000000ff0200ff0100', 'hex')]);
  const id = await seedBare();
  for (const [output, ext, mime] of [[jpeg, 'jpg', 'image/jpeg'], [webp, 'webp', 'image/webp']]) {
    world.saved = [];
    world.output = output;
    const { image } = await ok('generateImage', { id, slot: 'image' });
    assert.match(world.saved[0].path, new RegExp(`^public/review/repo_42/[0-9a-f]{24}\\.${ext}$`));
    assert.equal(world.saved[0].options.contentType, mime);
    assert.deepEqual([image.name, image.width, image.height], [`generated.${ext}`, 768, 512]);
  }
});

test('output that is not a usable PNG, JPEG or WebP is refused', async () => {
  const id = await seedBare();
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([16, 0, 16, 0]), Buffer.alloc(20)]);
  await unchanged(async () => {
    for (const output of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.from('SECRET answer text'), gif, png(0, 0), png(8, 8, Buffer.alloc(8 * 1024 * 1024))]) {
      world.output = output;
      await fails('generateImage', { id, slot: 'image' }, 'image-failed', 502);
    }
  });
  assert.deepEqual(world.saved, []);
  assert.equal(logs.filter(([, , { summary }]) => summary === 'generating an image failed: unusable-output').length, 5);
  assert.ok(!JSON.stringify(logs).includes('SECRET'));
});

test('when the item was decided, removed or is redrafted meanwhile, the new file is deleted', async () => {
  const cases = [
    [() => setItem({ status: 'approved' }), 'review-item-approved', 409],
    [() => setItem({ status: 'rejected' }), 'review-item-rejected', 409],
    [() => db.doc('review_items/repo_42').delete(), 'review-item-not-found', 404],
    [() => db.doc('github_repos/42').update(liveClaim()), 'review-busy', 409],
  ];
  for (const [change, code, status] of cases) {
    const id = await seedBare();
    let was;
    world.onGenerate = async () => { await change(); was = await everything(); };
    await fails('generateImage', { id, slot: 'image' }, code, status);
    assert.deepEqual(await everything(), was);
  }
  assert.equal(world.saved.length, 4);
  assert.deepEqual(world.deleted, world.saved.map(({ path }) => path));
});

test('edits made while the image is generated stay', async () => {
  const id = await seedBare();
  world.onGenerate = () => ok('saveItem', { id, proposal: { title: 'Newer' }, roleLine: 'I helped.' });
  const { proposal, image } = await ok('generateImage', { id, slot: 'image' });
  assert.deepEqual([proposal.title, (await item()).proposal, (await item()).roleLine], ['Newer', { ...proposal, image: image.url }, 'I helped.']);
});

test('two clicks at once keep both images', async () => {
  const id = await seedBare();
  const [a, b] = await Promise.all(['image', 'gallery'].map((slot) => ok('generateImage', { id, slot })));
  const saved = await item();
  assert.deepEqual(saved.images.map(({ url }) => url).sort(), [a.image.url, b.image.url].sort());
  assert.deepEqual([saved.proposal.image, saved.proposal.gallery, saved.flags], [a.image.url, b.image.url, ['draft-failed']]);
  await Promise.all([1, 2].map(() => ok('generateImage', { id, slot: 'image' })));
  assert.equal((await item()).images.length, 4);
});

test('a failed save deletes the file', async () => {
  const id = await seedBare();
  const use = withTransactions((n, work) => { if (n === 2) throw new Error('SECRET'); return db.runTransaction(work); });
  await unchanged(async () => {
    const { status, body } = await call('generateImage', { id, slot: 'image' }, use);
    assert.deepEqual([status, body.error], [500, 'internal']);
  });
  assert.deepEqual(world.deleted, [world.saved[0].path]);
  assert.ok(!JSON.stringify(logs).includes('SECRET'));
});

test('a save whose answer was lost counts, and is not made twice', async () => {
  const id = await seedBare();
  const lost = withTransactions(async (n, work) => {
    const result = await db.runTransaction(work);
    if (n === 2) throw new Error('answer lost');
    return result;
  });
  const { status, body } = await call('generateImage', { id, slot: 'image' }, lost);
  assert.deepEqual([status, body.outcome, body.proposal], [200, 'generated', (await item()).proposal]);
  // The database client runs the work again after such an error.
  const repeated = withTransactions(async (n, work) => { if (n === 2) await db.runTransaction(work); return db.runTransaction(work); });
  assert.equal((await call('generateImage', { id, slot: 'image' }, repeated)).status, 200);
  assert.equal((await item()).images.length, 2);
  assert.deepEqual(world.deleted, []);
});

test('on an update or a change the slot is not accepted by itself', async () => {
  for (const seed of [seedUpdate, seedChange]) {
    const id = await seed();
    const { acceptFields, targetProjectId } = await item(id);
    const { image } = await ok('generateImage', { id, slot: 'image' });
    assert.deepEqual((await item(id)).acceptFields, acceptFields);
    await ok('approveItem', { id });
    assert.notEqual((await projects()).find((p) => p.id === targetProjectId).image, image.url);
  }
  const id = await seedUpdate();
  const { image } = await ok('generateImage', { id, slot: 'image' });
  await ok('saveItem', { id, acceptFields: ['image'] });
  await ok('approveItem', { id });
  assert.equal((await projects()).find((p) => p.id === 'mine').image, image.url);
});
