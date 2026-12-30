// One repository in, one review item out. Nothing here changes site content.
// No Firebase or provider imports: everything arrives through `deps`.

const { isDeepStrictEqual } = require('node:util');
const { createGithubClient, githubError } = require('./github-client');
const { matchRepo, parseRepoUrl } = require('./repo-identity');
const { collectImages, deleteImages } = require('./repo-images');
const { draftProject, mergeLinks } = require('./drafter');
const { createLedger } = require('./ledger');
const { createAccounts } = require('./accounts');
const { readState, isSameState, changeKeyOf, changedFields, draftUpdate } = require('./project-changes');

const UPDATE_FIELDS = ['desc', 'tags', 'links'];

const result = (outcome, { itemId = null, projectId = null } = {}) => ({ outcome, itemId, projectId });
const reviewError = (code, message) => Object.assign(new Error(message), { code });
const busy = (message) => reviewError('review-busy', message);
const statusOf = (item) => (item ? item.status : null);
const publicClient = (deps) => createGithubClient({ fetchImpl: deps.fetchImpl });
const itemRefFor = (deps, id) => deps.db.collection('review_items').doc(id);

const notFound = () => reviewError('review-item-not-found', 'That review item does not exist.');

// For an ID that came with a request.
function findItemRef(deps, id) {
  if (typeof id !== 'string' || !/^repo_[\w-]+$/.test(id)) throw notFound();
  return itemRefFor(deps, id);
}

// `reader` is the database or a transaction. `editable` is what an update can apply to:
// the draft, or the published site without one. `draft` and `published` are the whole contents.
async function loadSite(reader, db) {
  const [draft, published] = (await reader.getAll(db.doc('content/draft'), db.doc('content/published')))
    .map((snap) => (snap.data() || {}).content);
  const projectsOf = (content) => (content && Array.isArray(content.projects) ? content.projects.filter(Boolean) : []);
  const editable = draft || published || {};
  return {
    draft,
    published,
    all: [...projectsOf(draft), ...projectsOf(published)],
    editable: projectsOf(editable),
    examples: projectsOf(published).slice(0, 3),
    expertise: Array.isArray(editable.expertise) ? editable.expertise : [],
  };
}

// Private access is only for the repository at hand: other links are looked up as anyone would.
async function resolveSiteLinks(deps, { repo, client }) {
  const { all } = await loadSite(deps.db, deps.db);
  return createLedger(deps).resolveLinks({ projects: all, client: client.isPrivate ? publicClient(deps) : client, repo });
}

const matchIn = ({ projects, repo, entry }) => matchRepo({ repo, projects, names: entry ? entry.names : [] });

// -> { projectId } when the repository is one of these projects already, else null
function exactMatch(found) {
  const { match, projectId } = matchIn(found);
  return match === 'exact' ? { projectId } : null;
}

// `names` are links GitHub did not answer for just now. One of them could be the
// repository at hand, so without an exact match nothing is decided.
function requireConfirmed(names) {
  if (names.length) {
    // Marked, because it is no problem of the repository at hand: it stops every new one.
    throw githubError('github-unavailable', 'GitHub could not confirm where a project link leads. Try again later.', { isProjectLink: true });
  }
}

// -> the project this repository probably is, or null
function probableMatch({ site, repo, entry }) {
  const match = (projects) => matchIn({ projects, repo, entry });
  const found = match(site.editable);
  if (found.match === 'none') return null;
  // Looked up by its match, because an old project may have no ID.
  const isFound = (one) => one.match === found.match && one.reason === found.reason;
  return site.editable.find((project) => isFound(match([project])));
}

const isStillApplied = (item, site) => !!item && item.status === 'approved' && !!item.applied
  && site.all.some((project) => project.id === item.applied.projectId);

// The result for a repository that was dealt with before; null when it still has to be
// drafted. Force never replaces a pending item, nor an approved one
// whose project is on the site.
function earlierResult({ entry, item, site, itemId, force }) {
  if (item && item.status === 'pending') return result('known', { itemId });
  const settled = entry && entry.status;
  if (!settled || (force && !isStillApplied(item, site))) return null;
  return result(settled === 'rejected' ? 'rejected-before' : 'known', { itemId: item ? itemId : null });
}

// A project has one update at a time in Review, whatever repository it comes from.
// -> the result that names the one that waits, or null. A project without an ID has none.
async function openUpdate(tx, db, { projectId, exceptId }) {
  if (!projectId) return null;
  const { docs } = await tx.get(db.collection('review_items').where('targetProjectId', '==', projectId));
  const open = docs.find((doc) => doc.id !== exceptId && doc.data().status === 'pending' && doc.data().kind === 'update');
  return open ? result('known', { itemId: open.id }) : null;
}

// The project a draft would change keeps the pictures it has.
function keepPictures({ proposal, unsure }, target) {
  const kept = ['image', 'gallery'].filter((slot) => target[slot]);
  for (const slot of kept) proposal[slot] = target[slot];
  // The layout was chosen for a picture that is not used.
  if (kept.includes('gallery')) delete proposal.layout;
  return unsure.filter((field) => !kept.includes(field));
}

// The text and pictures for an item that is about the repository itself. Pictures stored here
// are added to `images`, so that the caller can delete them whatever fails later.
async function draftFromRepo(deps, { repo, itemId, client, site, target, guidance, maxImages, deadline, images }) {
  const readme = await client.getReadme(repo.fullName);
  const languages = await client.getLanguages(repo.fullName);
  // Stored pictures can be seen by anyone with their address, so none leave a private repository.
  const { images: stored, candidates } = repo.private ? { images: [], candidates: [] } : await collectImages({
    client, repo, readme, itemId, bucket: deps.bucket, fetchImpl: deps.fetchImpl, max: maxImages, deadline,
  });
  images.push(...stored);
  const drafted = await draftProject({
    repo, readme, languages, guidance, candidates, expertise: site.expertise, examples: site.examples, generateDraft: deps.generateDraft,
  });
  const { proposal, failed } = drafted;
  if (!target) return drafted;
  // For convertToNew: what fits the repository when it is not the project it would update.
  const chosen = { image: proposal.image, gallery: proposal.gallery };
  const unsure = keepPictures(drafted, target);
  // Accepting the links must not drop the ones the project already has.
  proposal.links = mergeLinks(target.links, proposal.links);
  return { proposal, unsure, failed, chosen };
}

// Drafts a claimed repository and saves the item. If that fails, or it turns out that no item
// is needed, the claim is released and the images stored here are deleted.
// `previous` is the item being replaced, if any.
// `isAgain`: the owner asked for this item, which exists already.
// `change`: { before, after, names } when this is about a change to a repository that
// belongs to the project `target`; `before` and `after` are states of project-changes.js.
async function draftClaimed(deps, {
  claimId, previous, itemId, repo, client, site, target, change = null, changeKey = null, relationship, workflowId,
  guidance, maxImages, deadline, acceptFields, isAgain = false,
}) {
  const { db, generateDraft } = deps;
  const ledger = createLedger(deps);
  const held = { repoId: repo.repoId, claimId };
  const itemRef = itemRefFor(deps, itemId);
  const names = change ? change.names : [];
  const images = [];
  let item;
  let instead; // the result when no item is needed after all
  try {
    if (!(await deps.checkCap()).ok) {
      await ledger.release(held);
      return result('cap');
    }
    const drafted = change
      ? await draftUpdate({ ...change, project: target, repo, guidance, generateDraft })
      : await draftFromRepo(deps, { repo, itemId, client, site, target, guidance, maxImages, deadline, images });
    const { proposal, unsure, failed, chosen } = drafted;
    if (deps.noteDraft) deps.noteDraft({ failed }); // the runner counts failures

    const suggested = change ? UPDATE_FIELDS.filter((field) => !isDeepStrictEqual(proposal[field], target[field])) : acceptFields || ['links'];
    // After a failure the model has not seen the change, so the owner hears of it.
    const needsNoEdit = !!change && !isAgain && !suggested.length && !failed;
    item = {
      kind: target ? 'update' : 'new',
      status: 'pending',
      repoId: repo.repoId,
      repo,
      relationship,
      proposal,
      ...(chosen ? { chosen } : {}),
      targetProjectId: target ? target.id ?? null : null,
      current: target,
      acceptFields: target ? suggested : [],
      images,
      flags: [!proposal.image && 'needs-images', failed && 'draft-failed'].filter(Boolean),
      unsure,
      roleLine: (previous && previous.roleLine) || '',
      changeKey,
      ...(change ? { change: { fields: changedFields(change.before, change.after), before: change.before, after: change.after } } : {}),
      workflowId,
      applied: null,
      ...(previous && previous.wasApproved ? { wasApproved: true } : {}),
      createdAt: (previous && previous.createdAt) || deps.now(),
      updatedAt: deps.now(),
      decidedAt: null,
    };
    // The site may have changed while the model was working.
    const unresolved = change ? [] : await resolveSiteLinks(deps, { repo, client });
    instead = await db.runTransaction(async (tx) => {
      const entry = await ledger.readClaimed(tx, held);
      const stored = (await tx.get(itemRef)).data();
      const current = await loadSite(tx, db);
      const open = target && !isAgain ? await openUpdate(tx, db, { projectId: target.id, exceptId: itemId }) : null;
      if (!entry) throw busy('Another call took over this repository. Try again.');
      const found = change ? null : exactMatch({ projects: current.all, repo, entry });
      if (found) return result('already-project', found);
      requireConfirmed(unresolved);
      if (statusOf(stored) !== statusOf(previous) || isStillApplied(stored, current)) {
        throw busy('This item was decided while it was being drafted.');
      }
      if (open) return open;
      const isGone = !!change && !isAgain && !current.editable.some((project) => project.id === target.id);
      if (isGone) return result('known');
      if (needsNoEdit) {
        ledger.writeHandled(tx, { entry, repo, names, baseline: change.after });
        return result('known', { projectId: target.id });
      }
      tx.set(itemRef, item);
      ledger.writeProposed(tx, { entry, repo, itemId, item, previous, names });
      return null;
    });
  } catch (error) {
    await undo(deps, { ledger, held, itemRef, images });
    throw error;
  }
  if (instead) {
    await undo(deps, { ledger, held, itemRef, images });
    return instead;
  }
  await deleteReplaced(deps, { previous, images });
  return result('created', { itemId, projectId: item.targetProjectId });
}

function logCleanup(deps, what) {
  deps.alog('WARNING', 'automation', { ok: false, summary: `cleaning up failed: ${what}` });
}

// Deletes images no longer needed, except those a project on the site shows by now.
async function deleteUnshown(deps, { images, keepUrls = [] }) {
  let shown;
  try {
    shown = (await loadSite(deps.db, deps.db)).all.flatMap((project) => [project.image, project.gallery]);
  } catch {
    logCleanup(deps, 'the site could not be read, so images were kept');
    return;
  }
  await deleteImages({ bucket: deps.bucket, images, keepUrls: [...keepUrls, ...shown] });
}

// Earlier versions of the site can still show the images of an item that was approved once.
const mayBePublished = (item) => item.status === 'approved' || !!item.wasApproved;

async function deleteReplaced(deps, { previous, images }) {
  if (!previous || mayBePublished(previous)) return;
  await deleteUnshown(deps, { images: previous.images, keepUrls: images.map(({ url }) => url) });
}

// Deletes new images after their item could not be saved. The save may have gone through
// although its answer was lost, so images the item holds stay.
async function deleteUnsaved(deps, { itemRef, images }) {
  let stored;
  try {
    stored = (await itemRef.get()).data();
  } catch {
    logCleanup(deps, `new images of ${itemRef.id} were kept, because the item could not be read`);
    return;
  }
  const inUse = ((stored && stored.images) || []).map(({ url }) => url);
  await deleteImages({ bucket: deps.bucket, images, keepUrls: inUse });
}

// Failures here are logged, so the caller sees the first error. An unreleased claim expires.
async function undo(deps, { ledger, held, itemRef, images }) {
  try {
    await ledger.release(held);
  } catch {
    logCleanup(deps, `the claim on repository ${held.repoId} was not released`);
  }
  await deleteUnsaved(deps, { itemRef, images });
}

function requireReadable(repo, client) {
  if (!repo || (repo.private !== false && !(client && client.isPrivate))) throw githubError('github-not-found', 'That repository is not public.');
}

// -> { outcome: 'created'|'known'|'rejected-before'|'already-project'|'cap', itemId, projectId }
// `itemId` with 'known' can be another item: the open update of the project this repository
// probably is. `inProgress: true` is added to 'known' while another call is working on the repository.
// `force` brings back what was rejected or is no longer on the site.
async function processRepo(deps, {
  repo, relationship = 'link', workflowId = null, guidance = '', maxImages, force = false, client = publicClient(deps), deadline,
}) {
  requireReadable(repo, client);
  const itemId = `repo_${repo.repoId}`;
  const ledger = createLedger(deps);
  const itemRef = itemRefFor(deps, itemId);

  // -> { refused } when there is nothing to draft, else { site }
  const look = ({ entry, item, site }) => {
    const onSite = exactMatch({ projects: site.all, repo, entry });
    if (onSite) return { refused: result('already-project', onSite) };
    return { refused: earlierResult({ entry, item, site, itemId, force }), site };
  };

  // What was handled before needs no answer from GitHub about other projects' links.
  const handled = force ? null : await ledger.getEntry(repo.repoId);
  if (handled) {
    const { refused } = look({ entry: handled, item: (await itemRef.get()).data(), site: await loadSite(deps.db, deps.db) });
    if (refused) return refused;
  }

  const unresolved = await resolveSiteLinks(deps, { repo, client });
  const check = async (entry, item, tx) => {
    const { refused, site } = look({ entry, item, site: await loadSite(tx, deps.db) });
    if (refused) return { refused };
    requireConfirmed(unresolved);
    const target = probableMatch({ site, repo, entry });
    // Nothing is written then, so a later run tries again.
    const open = target && await openUpdate(tx, deps.db, { projectId: target.id, exceptId: itemId });
    return open ? { refused: open } : { site, target };
  };
  const claim = await ledger.claim({ repoId: repo.repoId, itemRef, check });
  if (claim.refused) return claim.refused;
  if (claim.inProgress) return { ...result('known'), inProgress: true };
  return draftClaimed(deps, {
    claimId: claim.claimId, previous: claim.item, itemId, repo, client, site: claim.site, target: claim.target,
    relationship, workflowId, guidance, maxImages, deadline,
  });
}

// Proposes an update to the project a repository belongs to. `after` is the state it is in now,
// compared with the baseline in the ledger; `names` are names of the repository found in links
// of the project. Results as for processRepo.
// The item's ID is repo_<repoId>_<changeKey>. When that state was approved before and the
// repository has been in another one since, the older item stays, and the ID ends in _2, _3...
async function proposeChange(deps, { repo, projectId, after, names, client, relationship = 'link', workflowId = null, guidance = '' }) {
  requireReadable(repo, client);
  const changeKey = changeKeyOf(after);
  const check = async (entry, _, tx) => {
    const site = await loadSite(tx, deps.db);
    const target = site.editable.find((project) => project.id === projectId);
    // Without a baseline nobody knows what changed.
    if (!target || !entry || !entry.baseline || isSameState(entry.baseline, after)) return { refused: result('known') };
    const open = await openUpdate(tx, deps.db, { projectId });
    if (open) return { refused: open };
    if (entry.decidedChangeKeys.includes(changeKey)) return { refused: result('rejected-before') };
    const { docs } = await tx.get(deps.db.collection('review_items').where('changeKey', '==', changeKey));
    const taken = new Set(docs.map(({ id }) => id));
    const first = `repo_${repo.repoId}_${changeKey}`;
    let itemId = first;
    for (let n = 2; taken.has(itemId); n += 1) itemId = `${first}_${n}`;
    return { site, target, itemId, before: entry.baseline };
  };
  const claim = await createLedger(deps).claim({ repoId: repo.repoId, check });
  if (claim.refused) return claim.refused;
  if (claim.inProgress) return { ...result('known'), inProgress: true };
  const { claimId, itemId, site, target, before } = claim;
  return draftClaimed(deps, {
    claimId, previous: null, itemId, repo, client, site, target, change: { before, after, names }, changeKey, relationship, workflowId, guidance,
  });
}

// Compares the repository of a project with what was seen of it before, and proposes to update
// the project when it changed. The first time, it only notes the state. Results as for processRepo.
async function processChange(deps, { repo, projectId, names, client, ...options }) {
  const after = await readState(client, repo);
  const ledger = createLedger(deps);
  const { baseline } = await ledger.getEntry(repo.repoId) || {};
  if (!baseline) await ledger.startBaseline({ repo, names, baseline: after });
  if (!baseline || isSameState(baseline, after)) return result('known', { projectId });
  return proposeChange(deps, { repo, projectId, after, names, client, ...options });
}

// Looks a repository up with a connected account, which GitHub allows far more requests
// than an unsigned caller. Without one whose sign-in works, the request goes unsigned.
// With `allowPrivate`, what nobody else can see is looked up with private access.
// -> { repo|null, client }
async function lookUpRepo(deps, fullName, { allowPrivate = false } = {}) {
  const found = await lookUpWith(deps, fullName, 'signed-in');
  const client = found ? found.client : publicClient(deps);
  const repo = found ? found.repo : await client.getRepo(fullName);
  return (!repo && allowPrivate && await lookUpWith(deps, fullName, 'private')) || { client, repo };
}

// -> { repo|null, client } from the first account of this kind that works, or null. One with
// private access counts only when it sees the repository.
async function lookUpWith(deps, fullName, wanted) {
  const accounts = createAccounts(deps);
  const { docs } = await deps.db.collection('github_accounts').get();
  const isUsable = ({ kind, status }) => kind === wanted && status === 'ok';
  for (const { id } of docs.filter((doc) => isUsable(doc.data()))) {
    const client = await accounts.clientFor(id).catch(() => null);
    if (!client) continue;
    try {
      const repo = await client.getRepo(fullName);
      if (repo || wanted !== 'private') return { client, repo };
    } catch (error) {
      if (error.code !== 'github-auth') throw error;
    }
  }
  return null;
}

// Drafts the repository behind a pasted GitHub link. Results as for processRepo, with its `repoId`.
async function draftFromLink(deps, { url, force = false, allowPrivate = false }) {
  const fullName = parseRepoUrl(url);
  if (!fullName) throw githubError('github-not-found', 'That is not a link to a GitHub repository.');
  const { repo, client } = await lookUpRepo(deps, fullName, { allowPrivate });
  if (!repo) throw githubError('github-not-found', 'GitHub has no public repository at that link.');
  return { ...await processRepo(deps, { repo, relationship: 'link', force, client }), repoId: repo.repoId };
}

// Replaces the text and images of a pending or rejected item, which is then pending.
// -> { outcome: 'drafted'|'already-project'|'cap', itemId, projectId }
async function draftAgain(deps, { id, client: given, deadline }) {
  const itemRef = findItemRef(deps, id);
  const checkOpen = (item) => {
    if (!item) throw notFound();
    if (item.status === 'approved') throw reviewError('review-item-approved', 'That item is already approved.');
  };
  const item = (await itemRef.get()).data();
  checkOpen(item);
  // GitHub gives a freed name to someone else, so the ID has to match too.
  const { fullName } = item.repo;
  const { repo, client } = given ? { repo: await given.getRepo(fullName), client: given } : await lookUpRepo(deps, fullName, { allowPrivate: item.repo.private });
  if (!repo || repo.repoId !== item.repoId) {
    throw githubError('github-not-found', 'That repository cannot be read any more.');
  }
  const after = item.changeKey ? await readState(client, repo) : null;
  const unresolved = item.changeKey ? [] : await resolveSiteLinks(deps, { repo, client });
  const check = async (entry, current, tx) => {
    checkOpen(current);
    const site = await loadSite(tx, deps.db);
    const onSite = current.changeKey ? null : exactMatch({ projects: site.all, repo, entry });
    if (onSite) return { refused: result('already-project', { itemId: id, ...onSite }) };
    requireConfirmed(unresolved);
    return { site, entry };
  };
  const claim = await createLedger(deps).claim({ repoId: repo.repoId, itemRef, check });
  if (claim.refused) return claim.refused;
  if (claim.inProgress) throw busy('This repository is being drafted already.');
  const { site, entry } = claim;
  const { kind, targetProjectId, current, changeKey, relationship, workflowId, acceptFields } = claim.item;
  // The item stays what it is. A target without an ID is known only by its stored copy.
  const latest = targetProjectId && site.editable.find((p) => p.id === targetProjectId);
  const target = kind === 'update' ? latest || current : null;
  const before = (entry && entry.baseline) || (claim.item.change && claim.item.change.before) || after;
  const change = changeKey ? { before, after, names: entry ? entry.names : [] } : null;
  const drafted = await draftClaimed(deps, {
    claimId: claim.claimId, previous: claim.item, itemId: id, repo, client, site, target, change, changeKey,
    relationship, workflowId, acceptFields, deadline, isAgain: true,
  });
  return { ...drafted, itemId: id, outcome: drafted.outcome === 'created' ? 'drafted' : drafted.outcome };
}

const actions = {
  async draftFromLink(body, deps) {
    return { status: 200, body: await draftFromLink(deps, { url: body.url, force: body.force === true, allowPrivate: true }) };
  },
  async draftAgain(body, deps) {
    return { status: 200, body: await draftAgain(deps, { id: body.id }) };
  },
};

module.exports = {
  processRepo, proposeChange, processChange, draftFromLink, draftAgain, actions,
  // for review.js
  loadSite, exactMatch, requireConfirmed, findItemRef, notFound, reviewError, publicClient, deleteUnshown, mayBePublished,
};
