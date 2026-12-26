// One repository in, one review item out, against the Firestore emulator with a fake
// GitHub, model and bucket. Run: npm run test:automation:emu
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { processRepo, proposeChange, draftFromLink, draftAgain } = require('../../functions/automation/pipeline');
const { convertToNew } = require('../../functions/automation/review');
const { createAutomationHandler } = require('../../functions/automation/endpoint');
const { changeKeyOf } = require('../../functions/automation/project-changes');
const { githubError } = require('../../functions/automation/github-client');

const functionsRequire = createRequire(require.resolve('../../functions/index.js'));
const { initializeApp, deleteApp } = functionsRequire('firebase-admin/app');
const { getFirestore, FieldValue } = functionsRequire('firebase-admin/firestore');

const T0 = new Date('2026-12-26T00:00:00Z').getTime();
const DAY = 86400e3;
const RAW = 'https://raw.githubusercontent.com/octo/demo/main';
const ANSWER = { title: 'Demo App', cat: 'Web', type: '.app', desc: 'A demo of things.', tags: ['JS'], skills: ['web'], unsure: ['cat'] };

let app, db, clock, logs, world;

before(() => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'run through npm run test:automation:emu');
  app = initializeApp({ projectId: 'demo-amritos' }, 'pipeline-test');
  db = getFirestore(app);
});
after(async () => { await deleteApp(app); });

beforeEach(async () => {
  clock = T0;
  logs = [];
  world = {
    repos: { 'octo/demo': repo() }, readme: '![shot](shot.png)', files: [], asked: [], prompts: [], capCalls: 0, capOk: true,
    answer: async () => JSON.stringify(ANSWER), images: { [`${RAW}/shot.png`]: png(800, 500) }, saved: new Map(), deleted: [],
  };
  for (const name of ['github_repos', 'review_items', 'content', 'github_accounts', 'server_secrets']) await db.recursiveDelete(db.collection(name));
  await site({ published: [{ id: 'style', title: 'Style Example', desc: 'STYLEMARK' }] });
});

/* ---------- fakes ---------- */

const repo = (over = {}) => ({
  repoId: 42, fullName: 'octo/demo', name: 'demo', owner: 'octo', url: `https://github.com/${over.fullName || 'octo/demo'}`,
  description: 'Own words', homepage: '', defaultBranch: 'main', fork: false, archived: false, private: false,
  topics: [], pushedAt: '2026-12-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z', language: 'JavaScript', ...over,
});

function png(width, height, extra = '') {
  const b = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(b);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return Buffer.concat([b, Buffer.from(extra)]);
}

const bucket = {
  name: 'demo.appspot.com',
  file: (path) => ({
    save: async (buffer) => { world.saved.set(path, buffer); },
    delete: async () => { world.saved.delete(path); world.deleted.push(path); },
  }),
};

const client = {
  getRepo: async (name) => {
    world.asked.push(name);
    if (world.onAsk) await world.onAsk(name);
    const found = world.repos[name.toLowerCase()];
    if (found instanceof Error) throw found;
    return found || null;
  },
  getReadme: async () => {
    if (world.readme instanceof Error) throw world.readme;
    return world.readme === null ? null : { path: 'README.md', text: world.readme };
  },
  getLanguages: async () => ['JavaScript'],
  getLatestReleaseTag: async () => {
    if (world.release instanceof Error) throw world.release;
    return world.release || null;
  },
  listFiles: async () => world.files,
};

const deps = () => ({
  db, FieldValue, bucket, now: () => new Date(clock), alog: (...entry) => logs.push(entry),
  fetchImpl: async (url) => {
    const body = world.images[String(url)];
    return body ? new Response(body) : new Response('no', { status: 404 });
  },
  checkCap: async () => { world.capCalls += 1; return { ok: world.capOk }; },
  generateDraft: async (prompt) => { world.prompts.push(prompt); return world.answer(prompt); },
});

const run = ({ change, ...over } = {}, use = deps()) => (change ? proposeChange : processRepo)(use, { repo: repo(), relationship: 'owner', workflowId: 'wf', client, ...over, ...change });
const again = (id = 'repo_42') => draftAgain(deps(), { id, client });

const project = (over = {}) => ({ id: 'p1', title: 'Something Else', cat: 'Web', type: '.app', image: 'i', gallery: 'g', desc: 'd', tags: [], skills: [], links: [], ...over });
const linked = (name, over = {}) => project({ links: [{ label: 'GitHub', href: `https://github.com/${name}` }], ...over });
async function site({ draft = [], published = [] }) {
  const expertise = [{ icon: 'web', title: 'Web' }];
  await db.doc('content/draft').set({ content: { projects: draft, expertise } });
  await db.doc('content/published').set({ content: { projects: published, expertise } });
}

// A homepage that was added to the repository of the project 'mine'.
const BEFORE = { description: 'Own words', homepage: '', releaseTag: null };
const AFTER = { ...BEFORE, homepage: 'https://demo.example.com' };
const CHANGE = { projectId: 'mine', after: AFTER, names: ['octo/demo'] };
const CHANGE_ID = `repo_42_${changeKeyOf(AFTER)}`;
const mine = (over = {}) => linked('octo/demo', { id: 'mine', title: 'Mine', ...over });
async function seedChange(over = {}) {
  await site({ draft: [mine()] });
  await seedLedger({ status: 'linked', itemId: null, baseline: BEFORE, ...over });
}
const LIVE = { label: 'Live Site', href: 'https://demo.example.com/' };

const read = async (path) => (await db.doc(path).get()).data();
const item = (id = 'repo_42') => read(`review_items/${id}`);
const ledger = (id = 42) => read(`github_repos/${id}`);
const count = async (name) => (await db.collection(name).get()).size;
const seedLedger = (over) => db.doc('github_repos/42').set({
  repoId: 42, names: ['octo/demo'], status: 'proposed', itemId: 'repo_42', baseline: null, decidedChangeKeys: [], updatedAt: new Date(T0 - DAY), ...over,
});
// Marks the item as the owner decided it, the way Review will.
async function decide(status, id = 'repo_42') {
  await db.doc(`review_items/${id}`).update({ status, decidedAt: new Date(clock) });
  await db.doc('github_repos/42').update({ status });
}

/* ---------- new repositories ---------- */

test('a new repository becomes one pending item and a ledger entry', async () => {
  assert.deepEqual(await run(), { outcome: 'created', itemId: 'repo_42', projectId: null });
  const saved = await item();
  const [image] = saved.images;
  assert.match(image.path, /^public\/review\/repo_42\//);
  assert.deepEqual({ ...saved, images: 1, createdAt: 0, updatedAt: 0 }, {
    kind: 'new', status: 'pending', repoId: 42, repo: repo(), relationship: 'owner',
    proposal: {
      id: 'demo-app', title: 'Demo App', cat: 'Web', type: '.app', image: image.url, gallery: image.url, desc: 'A demo of things.',
      tags: ['JS'], skills: ['web'], links: [{ label: 'GitHub', href: 'https://github.com/octo/demo' }], repoId: 42,
    },
    targetProjectId: null, current: null, acceptFields: [], images: 1, flags: [], unsure: ['cat'], roleLine: '',
    changeKey: null, workflowId: 'wf', applied: null, createdAt: 0, updatedAt: 0, decidedAt: null,
  });
  const { updatedAt, ...entry } = await ledger();
  assert.equal(updatedAt.toMillis(), T0);
  assert.deepEqual(entry, { repoId: 42, names: ['octo/demo'], status: 'proposed', itemId: 'repo_42', baseline: null, decidedChangeKeys: [] });
  assert.equal(world.capCalls, 1);
  assert.ok(world.prompts[0].userText.includes('STYLEMARK'));
  // A second run knows it and spends nothing.
  assert.deepEqual(await run(), { outcome: 'known', itemId: 'repo_42', projectId: null });
  assert.deepEqual([world.capCalls, world.prompts.length], [1, 1]);
  assert.equal((await run({ force: true })).outcome, 'known');
});

test('style examples come from published projects only', async () => {
  await site({ draft: [project({ desc: 'DRAFTMARK' })], published: [project({ desc: 'LIVEMARK' })] });
  await run();
  assert.ok(world.prompts[0].userText.includes('LIVEMARK') && !world.prompts[0].userText.includes('DRAFTMARK'));
});

test('without images the item says so', async () => {
  world.readme = null;
  await run();
  const saved = await item();
  assert.deepEqual([saved.flags, saved.images, saved.proposal.image], [['needs-images'], [], '']);
});

test('a model failure still gives an item with repository facts', async () => {
  world.answer = async () => { throw new Error('SECRET README'); };
  assert.equal((await run()).outcome, 'created');
  const saved = await item();
  assert.deepEqual(saved.flags, ['draft-failed']);
  assert.deepEqual([saved.proposal.title, saved.proposal.desc], ['Demo', 'Own words']);
  assert.ok(!JSON.stringify([saved, logs]).includes('SECRET'));
});

test('maxImages, guidance and the deadline are passed on', async () => {
  world.readme = '![a](a.png)![b](b.png)';
  world.images = { [`${RAW}/a.png`]: png(800, 500, 'a'), [`${RAW}/b.png`]: png(800, 500, 'b') };
  await run({ maxImages: 1, guidance: 'GUIDEMARK' });
  assert.equal((await item()).images.length, 1);
  assert.ok(world.prompts[0].systemPrompt.includes('GUIDEMARK'));
  const late = repo({ repoId: 43, fullName: 'octo/late', name: 'late' });
  await run({ repo: late, deadline: Date.now() - 1 });
  assert.deepEqual((await item('repo_43')).flags, ['needs-images']);
});

test('the model chooses the thumbnail and the gallery picture', async () => {
  world.files = [{ path: 'public/logo.png', size: 9 }];
  world.images[`${RAW}/public/logo.png`] = png(512, 512);
  world.answer = async ({ images }) => JSON.stringify({ ...ANSWER, image: 1, gallery: images.length });
  await run();
  const saved = await item();
  const [shot, logo] = saved.images;
  assert.deepEqual([shot.name, logo.name], ['shot.png', 'logo.png']);
  assert.deepEqual([saved.proposal.image, saved.proposal.gallery, saved.flags], [shot.url, logo.url, []]);
  assert.deepEqual(world.prompts[0].images.map(({ data }) => data), [png(800, 500), png(512, 512)].map((b) => b.toString('base64')));
  for (const image of saved.images) assert.deepEqual(Object.keys(image).sort(), ['height', 'name', 'path', 'source', 'url', 'width']);
  // Drafting again chooses again.
  world.answer = async () => JSON.stringify({ ...ANSWER, image: 2, gallery: 1 });
  await again();
  const second = await item();
  assert.deepEqual([second.proposal.image, second.proposal.gallery], [second.images[1].url, second.images[0].url]);
});

test('when the model wants no picture, the owner chooses from the images', async () => {
  world.answer = async () => JSON.stringify({ ...ANSWER, image: null, gallery: null });
  await run();
  const saved = await item();
  assert.deepEqual([saved.proposal.image, saved.flags, saved.unsure, saved.images.length], ['', ['needs-images'], ['cat', 'image'], 1]);
});

test('a second try without pictures costs one turn of the cap', async () => {
  world.answer = async ({ images }) => {
    if (images) throw new Error('no pictures please');
    return JSON.stringify({ ...ANSWER, image: 1 });
  };
  await run();
  assert.deepEqual([world.prompts.length, world.capCalls, (await item()).flags], [2, 1, []]);
});

test('an update keeps the images its project has; missing ones are filled, never ticked, and not for a change', async () => {
  const drafted = async (over) => {
    for (const name of ['github_repos', 'review_items']) await db.recursiveDelete(db.collection(name));
    await site({ draft: [project({ id: 'mine', title: 'Demo', ...over })] });
    await run();
    return item();
  };
  world.answer = async () => JSON.stringify({ ...ANSWER, image: null, gallery: 1 });
  const kept = await drafted({});
  assert.deepEqual(kept.chosen, { image: '', gallery: kept.images[0].url });
  assert.deepEqual([kept.kind, kept.proposal.image, kept.proposal.gallery, kept.unsure, kept.flags], ['update', 'i', 'g', ['cat'], []]);
  world.answer = async () => JSON.stringify({ ...ANSWER, image: 1, gallery: 1 });
  const filled = await drafted({ image: '', gallery: 'g' });
  assert.deepEqual([filled.proposal.image, filled.proposal.gallery, filled.flags], [filled.images[0].url, 'g', []]);
  assert.ok(!filled.acceptFields.includes('image') && !filled.acceptFields.includes('gallery'));
  await db.doc('review_items/repo_42').delete();
  await site({ draft: [project({ id: 'mine', title: 'Demo', image: '', gallery: '' })] });
  await seedLedger({ status: 'linked', itemId: null, baseline: BEFORE });
  await run({ change: CHANGE });
  const change = await item(CHANGE_ID);
  assert.deepEqual([change.proposal.image, change.proposal.gallery, change.images], ['', '', []]);
});

test('an update that is turned into a new project shows its own pictures', async () => {
  await site({ draft: [project({ id: 'mine', title: 'Demo', image: 'theirs.png', gallery: 'theirs-wide.png' })] });
  world.files = [{ path: 'logo.png', size: 9 }];
  world.images[`${RAW}/logo.png`] = png(512, 512);
  world.answer = async () => JSON.stringify({ ...ANSWER, image: 2, gallery: 1 });
  await run();
  const { proposal, images: [shot, logo] } = await item();
  assert.deepEqual([proposal.image, proposal.gallery], ['theirs.png', 'theirs-wide.png']);
  await convertToNew(deps(), { id: 'repo_42', client });
  const saved = await item();
  assert.deepEqual([saved.kind, saved.proposal.image, saved.proposal.gallery, saved.flags], ['new', logo.url, shot.url, []]);
});

/* ---------- simultaneous calls and failures ---------- */

test('two simultaneous calls create one item with one model call', async () => {
  let finish;
  world.answer = () => new Promise((resolve) => { finish = () => resolve(JSON.stringify(ANSWER)); });
  const first = run();
  while (!finish) await new Promise((resolve) => { setTimeout(resolve, 5); });
  assert.deepEqual(await run(), { outcome: 'known', itemId: null, projectId: null, inProgress: true });
  finish();
  assert.equal((await first).outcome, 'created');

  world.answer = async () => JSON.stringify(ANSWER);
  const other = repo({ repoId: 43, fullName: 'octo/two', name: 'two' });
  const results = await Promise.all([run({ repo: other }), run({ repo: other }), run({ repo: other })]);
  assert.equal(results.filter((r) => r.outcome === 'created').length, 1);
  assert.deepEqual([await count('review_items'), world.prompts.length], [2, 2]);
});

test('a claim left by a crash lasts ten minutes', async () => {
  await db.doc('github_repos/42').set({ repoId: 42, claim: { id: 'dead', until: new Date(T0 + 10 * 60e3) } });
  assert.equal((await run()).inProgress, true);
  clock += 10 * 60e3;
  assert.equal((await run()).outcome, 'created');
  assert.equal((await ledger()).claim, undefined);
});

test('at the daily cap nothing is written and the repository stays unknown', async () => {
  world.capOk = false;
  assert.deepEqual(await run(), { outcome: 'cap', itemId: null, projectId: null });
  assert.deepEqual([await count('review_items'), await count('github_repos'), world.prompts.length, world.saved.size], [0, 0, 0, 0]);
  world.capOk = true;
  assert.equal((await run()).outcome, 'created');
});

test('a failure leaves no item, ledger entry or stored image', async () => {
  for (const code of ['github-rate-limit', 'github-auth', 'github-unavailable']) {
    world.readme = githubError(code, 'x');
    await assert.rejects(run(), { code });
    assert.deepEqual([await count('review_items'), await count('github_repos'), world.saved.size], [0, 0, 0]);
  }
  // Failing at the very end, after the images were stored.
  world.readme = '![shot](shot.png)';
  world.answer = async () => { await db.doc('github_repos/42').update({ 'claim.id': 'someone-else' }); return JSON.stringify(ANSWER); };
  await assert.rejects(run(), { code: 'review-busy' });
  assert.equal(await count('review_items'), 0);
  assert.equal(world.saved.size, 0);
  assert.equal(world.deleted.length, 1);
});

test('a failure leaves an existing ledger entry as it was', async () => {
  await seedLedger({ status: 'rejected' });
  const before = await ledger();
  world.capOk = false;
  assert.equal((await run({ force: true })).outcome, 'cap');
  assert.deepEqual(await ledger(), before);
  world.capOk = true;
  world.readme = githubError('github-auth', 'x');
  await assert.rejects(run({ force: true }), { code: 'github-auth' });
  assert.deepEqual(await ledger(), before);
});

// A database whose transactions, once the model was asked, go through `wrap`.
function brokenDb(wrap, { unreadableItem = false } = {}) {
  return new Proxy(db, {
    get(target, key) {
      if (key === 'runTransaction') {
        return (work) => (world.prompts.length ? wrap(() => db.runTransaction(work)) : db.runTransaction(work));
      }
      if (key === 'collection' && unreadableItem) {
        return (name) => {
          const collection = db.collection(name);
          if (name !== 'review_items') return collection;
          return { doc: (id) => Object.assign(collection.doc(id), { get: async () => { throw new Error('unreadable'); } }) };
        };
      }
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

test('images are deleted even when the claim cannot be released', async () => {
  const down = () => { throw new Error('database down'); };
  await assert.rejects(run({}, { ...deps(), db: brokenDb(down) }), /database down/);
  assert.deepEqual([world.saved.size, world.deleted.length], [0, 1]);
  assert.ok(logs.length >= 1);
});

test('images are kept when it is unknown whether the item uses them', async () => {
  const down = () => { throw new Error('database down'); };
  await assert.rejects(run({}, { ...deps(), db: brokenDb(down, { unreadableItem: true }) }), /database down/);
  assert.equal(world.saved.size, 1);
});

test('a save whose answer was lost keeps the item and its images', async () => {
  let lost = false;
  const loseFirst = async (commit) => {
    const value = await commit();
    if (lost) return value;
    lost = true;
    throw new Error('answer lost');
  };
  await assert.rejects(run({}, { ...deps(), db: brokenDb(loseFirst) }), /answer lost/);
  const saved = await item();
  assert.equal(saved.status, 'pending');
  assert.deepEqual([...world.saved.keys()], saved.images.map(({ path }) => path));
  assert.equal((await ledger()).status, 'proposed');
});

/* ---------- the site changes meanwhile ---------- */

test('a project added while drafting stops the item', async () => {
  world.answer = async () => { await site({ draft: [linked('octo/demo', { id: 'mine' })] }); return JSON.stringify(ANSWER); };
  assert.deepEqual(await run(), { outcome: 'already-project', itemId: null, projectId: 'mine' });
  assert.deepEqual([await count('review_items'), world.saved.size], [0, 0]);
  assert.deepEqual([(await ledger()).status, (await ledger()).claim], ['linked', undefined]);
});

const approved = () => ({ status: 'approved', applied: { projectId: 'mine', before: null, after: { id: 'mine' } } });

test('force does not undo an approval that has just happened', async () => {
  await run();
  await decide('rejected');
  await site({ draft: [linked('octo/other', { id: 'other', title: 'Other' })] });
  world.repos['octo/other'] = repo({ repoId: 9, fullName: 'octo/other' });
  // Runs after the site was read and before the repository is claimed.
  world.onAsk = async () => {
    await db.doc('review_items/repo_42').update(approved());
    await db.doc('github_repos/42').update({ status: 'approved' });
    await site({ draft: [linked('octo/demo', { id: 'mine', repoId: 42 })] });
  };
  assert.deepEqual(await run({ force: true }), { outcome: 'already-project', itemId: null, projectId: 'mine' });
  assert.deepEqual([(await item()).status, (await item()).applied], ['approved', approved().applied]);
  assert.deepEqual([(await ledger()).status, (await ledger()).claim, world.capCalls], ['approved', undefined, 1]);
});

test('force leaves an approved update alone while its project is on the site', async () => {
  await site({ draft: [project({ id: 'mine', title: 'Demo' })] });
  await run();
  await db.doc('review_items/repo_42').update(approved()); // the links were not accepted
  await db.doc('github_repos/42').update({ status: 'approved' });
  assert.deepEqual(await run({ force: true }), { outcome: 'known', itemId: 'repo_42', projectId: null });
  assert.deepEqual((await item()).applied, approved().applied);
  await db.doc('github_repos/42').update({ baseline: BEFORE });
  await run({ change: CHANGE });
  await db.doc(`review_items/${CHANGE_ID}`).update(approved());
  await db.doc('github_repos/42').update({ baseline: AFTER });
  assert.equal((await run({ change: CHANGE })).outcome, 'known');
  assert.equal((await item(CHANGE_ID)).status, 'approved');
  await site({});
  assert.equal((await run({ force: true })).outcome, 'created');
});

/* ---------- already decided ---------- */

test('a rejected repository comes back only when forced', async () => {
  await run();
  await decide('rejected');
  assert.deepEqual(await run(), { outcome: 'rejected-before', itemId: 'repo_42', projectId: null });
  assert.equal(world.prompts.length, 1);
  world.answer = async () => JSON.stringify({ ...ANSWER, title: 'Fresh' });
  assert.equal((await run({ force: true })).outcome, 'created');
  const saved = await item();
  assert.deepEqual([saved.status, saved.proposal.title, saved.decidedAt, saved.applied], ['pending', 'Fresh', null, null]);
  assert.equal((await ledger()).status, 'proposed');
  assert.equal(await count('review_items'), 1);
});

test('an approved project that left the site stays silent unless forced', async () => {
  await run();
  await decide('approved');
  assert.deepEqual(await run(), { outcome: 'known', itemId: 'repo_42', projectId: null });
  const [old] = (await item()).images;
  assert.equal((await run({ force: true })).outcome, 'created');
  assert.equal((await item()).status, 'pending');
  // Earlier versions of the site can still show the approved images.
  assert.ok(world.saved.has(old.path));
});

test('a linked project is already a project, even when forced', async () => {
  for (const where of ['draft', 'published']) {
    await db.recursiveDelete(db.collection('github_repos'));
    await site({ [where]: [linked('octo/demo', { id: 'mine' })] });
    for (const force of [false, true]) {
      assert.deepEqual(await run({ force }), { outcome: 'already-project', itemId: null, projectId: 'mine' });
    }
    assert.equal((await ledger()).status, 'linked');
  }
  await site({ draft: [project({ id: 'by-id', repoId: 42 })] });
  assert.equal((await run()).projectId, 'by-id');
  assert.deepEqual([world.capCalls, await count('review_items')], [0, 0]);
  // Taken off the site: silent, but the owner can ask for it.
  await site({});
  assert.equal((await run()).outcome, 'known');
  assert.equal((await run({ force: true })).outcome, 'created');
});

/* ---------- links in projects ---------- */

test('a project link that uses an old name is resolved once', async () => {
  await site({ draft: [linked('Octo/Old-Name', { id: 'mine' })] });
  world.repos['octo/old-name'] = repo();
  assert.deepEqual(await run(), { outcome: 'already-project', itemId: null, projectId: 'mine' });
  assert.deepEqual((await ledger()).names.sort(), ['octo/demo', 'octo/old-name']);
  await run();
  assert.deepEqual(world.asked, ['octo/old-name']);
});

test('a link that no longer resolves is not looked up on every run', async () => {
  await site({ draft: [linked('octo/gone'), linked('topics/a-name-with-no-repo')] });
  await run();
  assert.equal(world.asked.length, 2);
  await run({ repo: repo({ repoId: 43, fullName: 'octo/two', name: 'two' }) });
  assert.equal(world.asked.length, 2);
  // Checked again after a while, in case it became public.
  clock += 8 * DAY;
  world.repos['octo/gone'] = repo({ repoId: 77, fullName: 'octo/back' });
  assert.equal((await run({ repo: repo({ repoId: 77, fullName: 'octo/back', name: 'back' }) })).outcome, 'already-project');
  assert.equal(world.asked.length, 4);
  assert.equal((await db.collection('github_repos').where('names', 'array-contains', 'octo/gone').get()).size, 1);
});

test('looking up links stops for a rate limit or refused sign-in', async () => {
  await site({ draft: [linked('octo/other')] });
  for (const code of ['github-rate-limit', 'github-auth']) {
    world.repos['octo/other'] = githubError(code, 'x');
    await assert.rejects(run(), { code });
    assert.deepEqual([await count('github_repos'), world.capCalls], [0, 0]);
  }
});

test('while GitHub cannot confirm a project link, nothing new is proposed', async () => {
  // The project is this repository under its old name.
  await site({ draft: [linked('octo/old-name', { id: 'mine' })] });
  for (const status of [undefined, 500, 503, 408]) {
    world.repos['octo/old-name'] = githubError('github-unavailable', 'x', { status });
    for (const force of [false, true]) await assert.rejects(run({ force }), { code: 'github-unavailable' });
  }
  assert.deepEqual([await count('github_repos'), await count('review_items'), world.capCalls], [0, 0, 0]);
  world.repos['octo/old-name'] = repo();
  assert.equal((await run()).outcome, 'already-project');
});

test('a repository handled before gets its earlier result without looking up links', async () => {
  await run();
  await site({ draft: [linked('octo/other')] });
  world.repos['octo/other'] = githubError('github-unavailable', 'x');
  world.asked = [];
  for (const [status, outcome] of [['pending', 'known'], ['rejected', 'rejected-before'], ['approved', 'known']]) {
    await decide(status);
    assert.deepEqual(await run(), { outcome, itemId: 'repo_42', projectId: null }, status);
  }
  assert.deepEqual(world.asked, []);
  // Bringing it back, or another repository, still needs the answer.
  await assert.rejects(run({ force: true }), { code: 'github-unavailable' });
  await assert.rejects(run({ repo: repo({ repoId: 43, fullName: 'octo/two', name: 'two' }) }), { code: 'github-unavailable' });
  assert.equal(await count('review_items'), 1);
});

test('an exact match needs no other link, and a permanent refusal is remembered', async () => {
  await site({ draft: [linked('octo/other'), linked('octo/demo', { id: 'mine' })] });
  world.repos['octo/other'] = githubError('github-unavailable', 'x');
  assert.equal((await run()).projectId, 'mine');
  await db.recursiveDelete(db.collection('github_repos'));
  await site({ draft: [linked('octo/other')] });
  world.asked = [];
  world.repos['octo/other'] = githubError('github-unavailable', 'x', { status: 451 });
  assert.equal((await run()).outcome, 'created');
  await run({ repo: repo({ repoId: 43, fullName: 'octo/two', name: 'two' }) });
  assert.deepEqual(world.asked, ['octo/other']);
});

test('more links than one query can hold', async () => {
  await site({ draft: Array.from({ length: 35 }, (_, i) => linked(`octo/r${i}`, { id: `p${i}`, title: `T${i}x` })) });
  for (let i = 0; i < 35; i += 1) world.repos[`octo/r${i}`] = repo({ repoId: 100 + i, fullName: `octo/r${i}` });
  await run();
  await run();
  assert.equal(world.asked.length, 35);
});

/* ---------- probable matches ---------- */

test('a probable match becomes an update of that project', async () => {
  const target = linked('octo/dtp-ai', { id: 'test-made-easy', title: 'Test Made Easy' });
  world.repos['octo/dtp-ai'] = repo({ repoId: 9, fullName: 'octo/dtp-ai' });
  await site({ draft: [target] });
  const testmadeeasy = repo({ fullName: 'octo/testmadeeasy', name: 'testmadeeasy' });
  assert.deepEqual(await run({ repo: testmadeeasy }), { outcome: 'created', itemId: 'repo_42', projectId: 'test-made-easy' });
  const saved = await item();
  assert.deepEqual([saved.kind, saved.targetProjectId, saved.current, saved.acceptFields], ['update', 'test-made-easy', target, ['links']]);
  // The project's own link stays, and the new one is added.
  assert.deepEqual(saved.proposal.links.map((l) => l.href), ['https://github.com/octo/dtp-ai', 'https://github.com/octo/testmadeeasy']);
  for (const [status, outcome] of [['approved', 'known'], ['rejected', 'rejected-before']]) {
    await decide(status);
    assert.equal((await run({ repo: testmadeeasy })).outcome, outcome);
  }
  assert.equal((await run({ repo: testmadeeasy, force: true })).outcome, 'created');
});

test('a probable match on a project without an ID is still an update', async () => {
  const { id, ...target } = project({ title: 'Demo' });
  await site({ draft: [target] });
  assert.deepEqual(await run(), { outcome: 'created', itemId: 'repo_42', projectId: null });
  const check = async () => {
    const { kind, targetProjectId, current, acceptFields } = await item();
    assert.deepEqual({ kind, targetProjectId, current, acceptFields }, { kind: 'update', targetProjectId: null, current: target, acceptFields: ['links'] });
  };
  await check();
  await again();
  await check();
});

test('a project that is no longer in the draft is not offered for updating', async () => {
  await site({ draft: [project()], published: [project({ id: 'demo', title: 'Demo' })] });
  await run();
  assert.equal((await item()).kind, 'new');
});

/* ---------- changes to linked repositories ---------- */

test('a change to a linked repository gets its own item', async () => {
  await seedChange({ names: ['octo/demo', 'octo/old'] });
  world.readme = new Error('the README is not read');
  assert.deepEqual(await run({ change: CHANGE }), { outcome: 'created', itemId: CHANGE_ID, projectId: 'mine' });
  const saved = await item(CHANGE_ID);
  assert.deepEqual({ ...saved, createdAt: 0, updatedAt: 0 }, {
    kind: 'update', status: 'pending', repoId: 42, repo: repo(), relationship: 'owner',
    proposal: { ...mine(), desc: 'A demo of things.', tags: ['JS'], links: [...mine().links, LIVE] },
    targetProjectId: 'mine', current: mine(), acceptFields: ['desc', 'tags', 'links'], images: [], flags: [], unsure: [], roleLine: '',
    changeKey: changeKeyOf(AFTER), change: { fields: ['homepage'], before: BEFORE, after: AFTER },
    workflowId: 'wf', applied: null, createdAt: 0, updatedAt: 0, decidedAt: null,
  });
  const { updatedAt, ...entry } = await ledger();
  assert.deepEqual(entry, { repoId: 42, names: ['octo/demo', 'octo/old'], status: 'linked', itemId: null, baseline: BEFORE, decidedChangeKeys: [] });
  assert.equal((await run({ change: CHANGE })).outcome, 'known');
  await db.doc(`review_items/${CHANGE_ID}`).delete();
  await db.doc('github_repos/42').update({ decidedChangeKeys: [changeKeyOf(AFTER)] });
  assert.equal((await run({ change: CHANGE })).outcome, 'rejected-before');
  await db.doc('github_repos/42').update({ decidedChangeKeys: [], baseline: AFTER });
  assert.equal((await run({ change: CHANGE })).outcome, 'known');
  assert.deepEqual([world.prompts.length, world.capCalls], [1, 1]);
});

test('a project has one open update, also when two calls propose one at once', async () => {
  const other = repo({ repoId: 9, fullName: 'octo/second' });
  await seedChange();
  await db.doc('github_repos/9').set({ repoId: 9, names: ['octo/second'], status: 'linked', itemId: null, baseline: BEFORE, decidedChangeKeys: [], updatedAt: new Date(T0) });
  const calls = [run({ change: CHANGE }), run({ repo: other, change: { ...CHANGE, names: ['octo/second'] } })];
  assert.deepEqual((await Promise.all(calls)).map(({ outcome }) => outcome).sort(), ['created', 'known']);
  const [open] = (await db.collection('review_items').get()).docs;
  assert.equal(await count('review_items'), 1);
  assert.deepEqual([(await ledger()).claim, (await ledger(9)).claim], [undefined, undefined]);
  const asked = world.prompts.length;
  const again = { repo: other, change: { ...CHANGE, after: { ...AFTER, releaseTag: 'v2' }, names: [] } };
  assert.equal((await run(again)).outcome, 'known');
  assert.equal(world.prompts.length, asked);
  // An update from a repository of the same name is one as well; a decided one is not open.
  await open.ref.update({ changeKey: null });
  assert.equal((await run(again)).outcome, 'known');
  await open.ref.update({ status: 'rejected' });
  assert.equal((await run(again)).outcome, 'created');
});

test('a repository of the same name waits while its project has an open update', async () => {
  await seedChange();
  await site({ draft: [mine({ title: 'Second' })] });
  await run({ change: CHANGE });
  const second = repo({ repoId: 9, fullName: 'octo/second', name: 'second' });
  const spent = [world.prompts.length, world.capCalls];
  const open = { outcome: 'known', itemId: CHANGE_ID, projectId: null };
  assert.deepEqual(await run({ repo: second }), open);
  assert.deepEqual(await run({ repo: second, force: true }), open);
  world.repos['octo/second'] = second;
  assert.deepEqual(await draftFromLink({ ...deps(), fetchImpl: async () => Response.json({
    id: 9, full_name: 'octo/second', name: 'second', owner: { login: 'octo' }, html_url: second.url, private: false,
  }) }, { url: second.url }), { ...open, repoId: 9 });
  assert.deepEqual([await ledger(9), await count('review_items'), world.prompts.length, world.capCalls], [undefined, 1, ...spent]);
  // Once the other is decided, a later run proposes it.
  await db.doc(`review_items/${CHANGE_ID}`).update({ status: 'rejected' });
  assert.deepEqual(await run({ repo: second }), { outcome: 'created', itemId: 'repo_9', projectId: 'mine' });
  // The other way round the change waits.
  await db.doc('github_repos/42').update({ baseline: { ...BEFORE, releaseTag: 'v0' } });
  const asked = world.prompts.length;
  assert.deepEqual(await run({ change: CHANGE }), { ...open, itemId: 'repo_9' });
  assert.equal(world.prompts.length, asked);
});

test('an update that opens while a repository of the same name is drafted comes first', async () => {
  await site({ draft: [mine({ title: 'Second' })] });
  await seedLedger({ status: 'linked', itemId: null, baseline: BEFORE });
  world.answer = async () => {
    await db.doc(`review_items/${CHANGE_ID}`).set({ kind: 'update', status: 'pending', targetProjectId: 'mine' });
    return JSON.stringify(ANSWER);
  };
  const second = repo({ repoId: 9, fullName: 'octo/second', name: 'second' });
  assert.deepEqual(await run({ repo: second }), { outcome: 'known', itemId: CHANGE_ID, projectId: null });
  assert.deepEqual([await ledger(9), await item('repo_9'), [...world.saved.keys()]], [undefined, undefined, []]);
});

test('a change that calls for nothing makes no item and is not looked at again', async () => {
  await seedChange();
  await site({ draft: [mine({ links: [...mine().links, LIVE] })] });
  world.answer = async () => JSON.stringify({ desc: 'd', tags: [] });
  const { updatedAt, ...before } = await ledger();
  assert.deepEqual(await run({ change: CHANGE }), { outcome: 'known', itemId: null, projectId: 'mine' });
  const { updatedAt: _, ...after } = await ledger();
  assert.deepEqual([await count('review_items'), after], [0, { ...before, baseline: AFTER, baselineItemId: null }]);
  assert.equal((await run({ change: CHANGE })).outcome, 'known');
  assert.equal(world.prompts.length, 1);
});

test('when the model fails, the text stays and the item says so', async () => {
  world.answer = async () => { throw new Error('model down'); };
  await seedChange();
  await run({ change: CHANGE });
  let saved = await item(CHANGE_ID);
  assert.deepEqual([saved.proposal, saved.acceptFields, saved.flags], [{ ...mine(), links: [...mine().links, LIVE] }, ['links'], ['draft-failed']]);
  // Without a link to change the owner still learns of it, and can draft it again.
  await db.recursiveDelete(db.collection('review_items'));
  const release = { ...BEFORE, releaseTag: 'v2' };
  const id = `repo_42_${changeKeyOf(release)}`;
  assert.equal((await run({ change: { ...CHANGE, after: release } })).outcome, 'created');
  saved = await item(id);
  assert.deepEqual([saved.proposal, saved.acceptFields, saved.flags], [mine(), [], ['draft-failed']]);
  assert.deepEqual((await ledger()).baseline, BEFORE);
  world.answer = async () => JSON.stringify(ANSWER);
  world.release = 'v2';
  await again(id);
  saved = await item(id);
  assert.deepEqual([saved.proposal.desc, saved.acceptFields, saved.flags], ['A demo of things.', ['desc', 'tags'], []]);
});

test('a project that leaves the draft while its change is drafted gets no item', async () => {
  await seedChange();
  world.answer = async () => { await site({}); return JSON.stringify(ANSWER); };
  assert.equal((await run({ change: CHANGE })).outcome, 'known');
  assert.deepEqual([await count('review_items'), (await ledger()).baseline, (await ledger()).claim], [0, BEFORE, undefined]);
  assert.equal((await run({ change: CHANGE })).outcome, 'known');
  assert.equal(world.prompts.length, 1);
});

test('at the daily cap a change stays unhandled', async () => {
  await seedChange();
  const before = await ledger();
  world.capOk = false;
  assert.equal((await run({ change: CHANGE })).outcome, 'cap');
  assert.deepEqual([await count('review_items'), await ledger()], [0, before]);
});

test('drafting a change again is about the repository as it is now', async () => {
  await seedChange({ names: ['octo/demo', 'octo/old'] });
  await site({ draft: [mine({ links: [{ label: 'Code', href: 'https://github.com/octo/old' }] })] });
  await run({ change: CHANGE });
  world.repos['octo/demo'] = repo({ homepage: 'https://later.example.com' });
  world.release = githubError('github-unavailable', 'x', { status: 500 });
  const before = [await item(CHANGE_ID), await ledger()];
  await assert.rejects(again(CHANGE_ID), { code: 'github-unavailable' });
  assert.deepEqual([await item(CHANGE_ID), await ledger()], before);
  world.release = 'v3';
  assert.equal((await again(CHANGE_ID)).outcome, 'drafted');
  const saved = await item(CHANGE_ID);
  const later = { ...BEFORE, homepage: 'https://later.example.com', releaseTag: 'v3' };
  assert.deepEqual(saved.change, { fields: ['homepage', 'releaseTag'], before: BEFORE, after: later });
  assert.deepEqual(saved.proposal.links, [{ label: 'Code', href: 'https://github.com/octo/demo' }, { label: 'Live Site', href: 'https://later.example.com/' }]);
  assert.equal(saved.changeKey, changeKeyOf(AFTER));
});

/* ---------- links ---------- */

test('draftFromLink drafts one public repository', async () => {
  const asked = [];
  const api = (routes) => async (url) => {
    const { host, pathname } = new URL(url);
    asked.push(pathname);
    if (host !== 'api.github.com') return new Response('no', { status: 404 });
    const body = routes[pathname];
    return body ? Response.json(body) : new Response('{}', { status: 404 });
  };
  const raw = {
    id: 42, full_name: 'octo/demo', name: 'demo', owner: { login: 'octo' }, html_url: 'https://github.com/octo/demo', description: 'x',
    homepage: null, default_branch: 'main', private: false, topics: [], pushed_at: null, created_at: null, language: null,
  };
  const routes = { '/repos/octo/demo': raw, '/repos/octo/demo/languages': { CSS: 1 }, '/repos/octo/hidden': { ...raw, id: 5, private: true } };
  const handle = createAutomationHandler({ ...deps(), fetchImpl: api(routes) });
  for (const url of ['https://github.com/octo/hidden', 'https://github.com/octo/none', 'https://example.com/octo/demo', 'nonsense', undefined]) {
    const res = await handle({ action: 'draftFromLink', url });
    assert.deepEqual([res.status, res.body.error], [404, 'github-not-found'], url);
    assert.ok(res.body.message.length > 10);
  }
  assert.deepEqual([await count('review_items'), await count('github_repos'), world.capCalls], [0, 0, 0]);
  const res = await handle({ action: 'draftFromLink', url: 'https://github.com/octo/demo/tree/main' });
  assert.deepEqual(res, { status: 200, body: { outcome: 'created', itemId: 'repo_42', projectId: null, repoId: 42 } });
  assert.equal((await item()).relationship, 'link');
  await decide('rejected');
  const ask = (force) => draftFromLink({ ...deps(), fetchImpl: api(routes) }, { url: 'github.com/octo/demo', force });
  assert.equal((await ask()).outcome, 'rejected-before');
  assert.equal((await ask(true)).outcome, 'created');
});

test('a private repository is refused', async () => {
  for (const over of [{ private: true }, { private: undefined }]) {
    await assert.rejects(run({ repo: repo(over) }), { code: 'github-not-found' });
  }
  await assert.rejects(run({ repo: null }), { code: 'github-not-found' });
  assert.deepEqual([await count('review_items'), await count('github_repos')], [0, 0]);
});

/* ---------- draft again ---------- */

test('drafting again replaces text and images, then deletes the old images', async () => {
  await run();
  const old = await item();
  await db.doc('review_items/repo_42').update({ roleLine: 'I did the design.' });
  world.images = { [`${RAW}/shot.png`]: png(900, 600) };
  world.repos['octo/demo'] = repo({ description: 'New words' });
  world.answer = async () => {
    assert.ok(world.saved.has(old.images[0].path), 'deleted before the new item was saved');
    return JSON.stringify({ ...ANSWER, title: 'Second' });
  };
  clock += DAY;
  assert.deepEqual(await again(), { outcome: 'drafted', itemId: 'repo_42', projectId: null });
  const saved = await item();
  assert.deepEqual([saved.proposal.title, saved.images[0].width, saved.repo.description, saved.roleLine], ['Second', 900, 'New words', 'I did the design.']);
  assert.deepEqual([saved.createdAt.toMillis(), saved.updatedAt.toMillis()], [T0, T0 + DAY]);
  assert.deepEqual(world.deleted, [old.images[0].path]);
  assert.deepEqual([...world.saved.keys()], [saved.images[0].path]);
});

test('drafting again keeps images the site still shows', async () => {
  await run();
  const [old] = (await item()).images;
  await site({ published: [project({ image: old.url })] });
  await again();
  assert.ok(world.saved.has(old.path));
});

test('drafting again keeps an image that was published meanwhile', async () => {
  await run();
  const [old] = (await item()).images;
  world.answer = async () => { await site({ published: [project({ image: old.url })] }); return JSON.stringify(ANSWER); };
  assert.equal((await again()).outcome, 'drafted');
  assert.ok(world.saved.has(old.path));
});

test('drafting a rejected item again makes it pending', async () => {
  await run();
  await decide('rejected');
  assert.equal((await again()).outcome, 'drafted');
  assert.deepEqual([(await item()).status, (await item()).decidedAt, (await ledger()).status], ['pending', null, 'proposed']);
});

test('drafting again keeps an update an update', async () => {
  await site({ draft: [project({ id: 'demo', title: 'Demo' })] });
  await run();
  await db.doc('review_items/repo_42').update({ acceptFields: ['desc'] });
  assert.equal((await again()).projectId, 'demo');
  const saved = await item();
  assert.deepEqual([saved.kind, saved.targetProjectId, saved.current.id, saved.acceptFields], ['update', 'demo', 'demo', ['desc']]);
});

test('drafting a rejected change again leaves the repository status alone', async () => {
  await seedChange();
  await run({ change: CHANGE });
  await db.doc(`review_items/${CHANGE_ID}`).update({ status: 'rejected' });
  await db.doc('github_repos/42').update({ decidedChangeKeys: [changeKeyOf(AFTER), 'other'] });
  world.repos['octo/demo'] = repo({ homepage: AFTER.homepage });
  assert.equal((await again(CHANGE_ID)).outcome, 'drafted');
  assert.equal((await item(CHANGE_ID)).status, 'pending');
  const entry = await ledger();
  assert.deepEqual([entry.status, entry.decidedChangeKeys, entry.baseline], ['linked', ['other'], BEFORE]);
});

test('drafting again refuses approved, missing and vanished ones and changes nothing', async () => {
  await assert.rejects(again(), { code: 'review-item-not-found' });
  for (const id of ['a/b', '', undefined, 7]) await assert.rejects(draftAgain(deps(), { id, client }), { code: 'review-item-not-found' });
  await run();
  await decide('approved');
  await assert.rejects(again(), { code: 'review-item-approved' });
  await decide('pending');
  await db.doc('github_repos/42').update({ status: 'proposed' });
  const before = [await item(), await ledger()];
  const unchanged = async () => assert.deepEqual([await item(), await ledger()], before);
  world.repos = {};
  await assert.rejects(again(), { code: 'github-not-found' });
  world.repos = { 'octo/demo': repo({ repoId: 99 }) }; // the name now belongs to another repository
  await assert.rejects(again(), { code: 'github-not-found' });
  await unchanged();
  world.repos = { 'octo/demo': repo() };
  world.capOk = false;
  assert.equal((await again()).outcome, 'cap');
  await unchanged();
  world.capOk = true;
  await site({ draft: [linked('octo/demo', { id: 'mine' })] });
  assert.deepEqual(await again(), { outcome: 'already-project', itemId: 'repo_42', projectId: 'mine' });
  assert.deepEqual(await item(), before[0]);
  const res = await createAutomationHandler(deps())({ action: 'draftAgain', id: 'nope' });
  assert.deepEqual([res.status, res.body.error], [404, 'review-item-not-found']);
});

test('an item decided while it is drafted again keeps that decision', async () => {
  await run();
  const old = await item();
  world.answer = async () => { await decide('approved'); return JSON.stringify(ANSWER); };
  await assert.rejects(again(), { code: 'review-busy' });
  const saved = await item();
  assert.equal(saved.status, 'approved');
  assert.deepEqual([...world.saved.keys()], [old.images[0].path]);
  assert.equal((await ledger()).claim, undefined);
});
