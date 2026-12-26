// One repository in, one review item out. Nothing here changes site content.
// No Firebase or provider imports: everything arrives through `deps`.

const { createGithubClient, githubError } = require('./github-client');
const { matchRepo, parseRepoUrl } = require('./repo-identity');
const { collectImages, deleteImages } = require('./repo-images');
const { draftProject, mergeLinks } = require('./drafter');
const { createLedger } = require('./ledger');
const { createAccounts } = require('./accounts');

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

async function resolveSiteLinks(deps, { repo, client }) {
  const { all } = await loadSite(deps.db, deps.db);
  return createLedger(deps).resolveLinks({ projects: all, client, repo });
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

// The result for a repository, or a change to it, that was dealt with before; null when
// it still has to be drafted. Force never replaces a pending item, nor an approved one
// whose project is on the site.
function earlierResult({ entry, item, site, itemId, changeKey, force }) {
  if (item && item.status === 'pending') return result('known', { itemId });
  const settled = changeKey
    ? (item && item.status) || (entry && entry.decidedChangeKeys.includes(changeKey))
    : entry && entry.status;
  if (!settled || (force && !isStillApplied(item, site))) return null;
  return result(settled === 'rejected' ? 'rejected-before' : 'known', { itemId: item ? itemId : null });
}

// The project a draft would change keeps the pictures it has.
function keepPictures({ proposal, unsure }, target) {
  const kept = ['image', 'gallery'].filter((slot) => target[slot]);
  for (const slot of kept) proposal[slot] = target[slot];
  return unsure.filter((field) => !kept.includes(field));
}

// Drafts a claimed repository and saves the item. If that fails, or the repository became a
// project meanwhile, the claim is released and the images stored here are deleted.
// `previous` is the item being replaced, if any.
async function draftClaimed(deps, {
  claimId, previous, itemId, repo, client, site, target, changeKey, relationship, workflowId,
  guidance, maxImages, deadline, acceptFields,
}) {
  const { db, bucket } = deps;
  const ledger = createLedger(deps);
  const held = { repoId: repo.repoId, claimId };
  const itemRef = itemRefFor(deps, itemId);
  let images = [];
  let item;
  let onSite;
  try {
    if (!(await deps.checkCap()).ok) {
      await ledger.release(held);
      return result('cap');
    }
    const readme = await client.getReadme(repo.fullName);
    const languages = await client.getLanguages(repo.fullName);
    let candidates = [];
    // A change looks for images only when its project has no thumbnail.
    if (!changeKey || !target.image) {
      ({ images, candidates } = await collectImages({
        client, repo, readme, itemId, bucket, fetchImpl: deps.fetchImpl, max: maxImages, deadline,
      }));
    }
    const drafted = await draftProject({
      repo, readme, languages, guidance, candidates, expertise: site.expertise, examples: site.examples,
      existing: changeKey ? target : null, generateDraft: deps.generateDraft,
    });
    const { proposal, failed } = drafted;
    // For convertToNew: what fits the repository when it is not the project it would update.
    const chosen = target && !changeKey ? { chosen: { image: proposal.image, gallery: proposal.gallery } } : {};
    const unsure = target ? keepPictures(drafted, target) : drafted.unsure;
    // Accepting the links must not drop the ones the project already has.
    if (target && !changeKey) proposal.links = mergeLinks(target.links, proposal.links);

    const changed = (field) => JSON.stringify(proposal[field]) !== JSON.stringify(target[field]);
    const suggested = changeKey ? UPDATE_FIELDS.filter(changed) : ['links'];
    item = {
      kind: target ? 'update' : 'new',
      status: 'pending',
      repoId: repo.repoId,
      repo,
      relationship,
      proposal,
      ...chosen,
      targetProjectId: target ? target.id ?? null : null,
      current: target,
      acceptFields: target ? acceptFields || suggested : [],
      images,
      flags: [!proposal.image && 'needs-images', failed && 'draft-failed'].filter(Boolean),
      unsure,
      roleLine: (previous && previous.roleLine) || '',
      changeKey,
      workflowId,
      applied: null,
      createdAt: (previous && previous.createdAt) || deps.now(),
      updatedAt: deps.now(),
      decidedAt: null,
    };
    // The site may have changed while the model was working.
    const unresolved = changeKey ? [] : await resolveSiteLinks(deps, { repo, client });
    onSite = await db.runTransaction(async (tx) => {
      const entry = await ledger.readClaimed(tx, held);
      const stored = (await tx.get(itemRef)).data();
      const current = await loadSite(tx, db);
      if (!entry) throw busy('Another call took over this repository. Try again.');
      const found = changeKey ? null : exactMatch({ projects: current.all, repo, entry });
      if (found) return found;
      requireConfirmed(unresolved);
      if (statusOf(stored) !== statusOf(previous) || isStillApplied(stored, current)) {
        throw busy('This item was decided while it was being drafted.');
      }
      tx.set(itemRef, item);
      ledger.writeProposed(tx, { entry, repo, itemId, changeKey });
      return null;
    });
  } catch (error) {
    await undo(deps, { ledger, held, itemRef, images });
    throw error;
  }
  if (onSite) {
    await undo(deps, { ledger, held, itemRef, images });
    return result('already-project', onSite);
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

// -> { outcome: 'created'|'known'|'rejected-before'|'already-project'|'cap', itemId, projectId }
// `inProgress: true` is added to 'known' while another call is working on the repository.
// `change`: { projectId, changeKey } proposes an update to a project already on the site.
// `force` brings back what was rejected or is no longer on the site.
async function processRepo(deps, {
  repo, relationship = 'link', workflowId = null, guidance = '', maxImages, change = null, force = false,
  client = publicClient(deps), deadline,
}) {
  if (!repo || repo.private !== false) throw githubError('github-not-found', 'That repository is not public.');
  const changeKey = change ? change.changeKey : null;
  const itemId = `repo_${repo.repoId}${changeKey ? `_${changeKey}` : ''}`;
  const ledger = createLedger(deps);
  const itemRef = itemRefFor(deps, itemId);

  // -> { refused } when there is nothing to draft, else { site, target }
  const look = ({ entry, item, site }) => {
    const target = change && site.editable.find((p) => p.id === change.projectId);
    if (change && !target) return { refused: result('known') };
    const onSite = change ? null : exactMatch({ projects: site.all, repo, entry });
    if (onSite) return { refused: result('already-project', onSite) };
    return { refused: earlierResult({ entry, item, site, itemId, changeKey, force }), site, target };
  };

  // What was handled before needs no answer from GitHub about other projects' links.
  const handled = change || force ? null : await ledger.getEntry(repo.repoId);
  if (handled) {
    const { refused } = look({ entry: handled, item: (await itemRef.get()).data(), site: await loadSite(deps.db, deps.db) });
    if (refused) return refused;
  }

  const unresolved = change ? [] : await resolveSiteLinks(deps, { repo, client });
  const check = async (entry, item, tx) => {
    const found = look({ entry, item, site: await loadSite(tx, deps.db) });
    if (found.refused || change) return found;
    requireConfirmed(unresolved);
    return { ...found, target: probableMatch({ site: found.site, repo, entry }) };
  };
  const claim = await ledger.claim({ repoId: repo.repoId, itemRef, check });
  if (claim.refused) return claim.refused;
  if (claim.inProgress) return { ...result('known'), inProgress: true };
  return draftClaimed(deps, {
    claimId: claim.claimId, previous: claim.item, itemId, repo, client, site: claim.site, target: claim.target,
    changeKey, relationship, workflowId, guidance, maxImages, deadline,
  });
}

// Looks a repository up with a connected account, which GitHub allows far more requests
// than an unsigned caller. Without one whose sign-in works, the request goes unsigned.
// -> { repo|null, client }
async function lookUpRepo(deps, fullName) {
  const accounts = createAccounts(deps);
  const { docs } = await deps.db.collection('github_accounts').get();
  const isUsable = ({ kind, status }) => kind === 'signed-in' && status === 'ok';
  for (const { id } of docs.filter((doc) => isUsable(doc.data()))) {
    const client = await accounts.clientFor(id).catch(() => null);
    if (!client) continue;
    try {
      return { client, repo: await client.getRepo(fullName) };
    } catch (error) {
      if (error.code !== 'github-auth') throw error;
    }
  }
  const client = publicClient(deps);
  return { client, repo: await client.getRepo(fullName) };
}

// Drafts the repository behind a pasted GitHub link. Results as for processRepo.
async function draftFromLink(deps, { url, force = false }) {
  const fullName = parseRepoUrl(url);
  if (!fullName) throw githubError('github-not-found', 'That is not a link to a GitHub repository.');
  const { repo, client } = await lookUpRepo(deps, fullName);
  if (!repo) throw githubError('github-not-found', 'GitHub has no public repository at that link.');
  return processRepo(deps, { repo, relationship: 'link', force, client });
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
  const { repo, client } = given ? { repo: await given.getRepo(fullName), client: given } : await lookUpRepo(deps, fullName);
  if (!repo || repo.repoId !== item.repoId) {
    throw githubError('github-not-found', 'That repository is no longer public.');
  }
  const unresolved = item.changeKey ? [] : await resolveSiteLinks(deps, { repo, client });
  const check = async (entry, current, tx) => {
    checkOpen(current);
    const site = await loadSite(tx, deps.db);
    const onSite = current.changeKey ? null : exactMatch({ projects: site.all, repo, entry });
    if (onSite) return { refused: result('already-project', { itemId: id, ...onSite }) };
    requireConfirmed(unresolved);
    return { site };
  };
  const claim = await createLedger(deps).claim({ repoId: repo.repoId, itemRef, check });
  if (claim.refused) return claim.refused;
  if (claim.inProgress) throw busy('This repository is being drafted already.');
  const { site } = claim;
  const { kind, targetProjectId, current, changeKey, relationship, workflowId, acceptFields } = claim.item;
  // The item stays what it is. A target without an ID is known only by its stored copy.
  const latest = targetProjectId && site.editable.find((p) => p.id === targetProjectId);
  const target = kind === 'update' ? latest || current : null;
  const drafted = await draftClaimed(deps, {
    claimId: claim.claimId, previous: claim.item, itemId: id, repo, client, site, target, changeKey,
    relationship, workflowId, acceptFields, deadline,
  });
  return { ...drafted, itemId: id, outcome: drafted.outcome === 'created' ? 'drafted' : drafted.outcome };
}

const actions = {
  async draftFromLink(body, deps) {
    return { status: 200, body: await draftFromLink(deps, { url: body.url, force: body.force === true }) };
  },
  async draftAgain(body, deps) {
    return { status: 200, body: await draftAgain(deps, { id: body.id }) };
  },
};

module.exports = {
  processRepo, draftFromLink, draftAgain, actions,
  // for review.js
  loadSite, exactMatch, requireConfirmed, findItemRef, notFound, reviewError, publicClient, deleteUnshown, mayBePublished,
};
