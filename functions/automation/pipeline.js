// One repository in, one review item out. Nothing here changes site content.
// No Firebase or provider imports: everything arrives through `deps`.

const { createGithubClient, githubError } = require('./github-client');
const { matchRepo, parseRepoUrl } = require('./repo-identity');
const { collectImages, deleteImages, pickRoles } = require('./repo-images');
const { draftProject, mergeLinks } = require('./drafter');
const { createLedger } = require('./ledger');

const UPDATE_FIELDS = ['desc', 'tags', 'links'];

const result = (outcome, { itemId = null, projectId = null } = {}) => ({ outcome, itemId, projectId });
const reviewError = (code, message) => Object.assign(new Error(message), { code });
const busy = (message) => reviewError('review-busy', message);
const statusOf = (item) => (item ? item.status : null);
const publicClient = (deps) => createGithubClient({ fetchImpl: deps.fetchImpl });
const itemRefFor = (deps, id) => deps.db.collection('review_items').doc(id);

// `editable` is what an update can apply to: the draft, or the published site without one.
async function loadSite(db) {
  const [draft, published] = (await db.getAll(db.doc('content/draft'), db.doc('content/published')))
    .map((snap) => (snap.data() || {}).content);
  const projectsOf = (content) => (content && Array.isArray(content.projects) ? content.projects.filter(Boolean) : []);
  const editable = draft || published || {};
  return {
    all: [...projectsOf(draft), ...projectsOf(published)],
    editable: projectsOf(editable),
    examples: projectsOf(published).slice(0, 3),
    expertise: Array.isArray(editable.expertise) ? editable.expertise : [],
  };
}

async function matchSite(deps, { site, repo, client }) {
  const ledger = createLedger(deps);
  await ledger.resolveLinks({ projects: site.all, client, repo });
  const { names = [] } = await ledger.getEntry(repo.repoId) || {};
  const anywhere = matchRepo({ repo, projects: site.all, names });
  return anywhere.match === 'exact' ? anywhere : matchRepo({ repo, projects: site.editable, names });
}

// The result for a repository, or a change to it, that was dealt with before; null when
// it still has to be drafted. A pending item is never replaced here, not even by force.
function earlierResult({ entry, item, itemId, changeKey, force }) {
  if (item && item.status === 'pending') return result('known', { itemId });
  const settled = changeKey
    ? (item && item.status) || (entry && entry.decidedChangeKeys.includes(changeKey))
    : entry && entry.status;
  if (!settled || force) return null;
  return result(settled === 'rejected' ? 'rejected-before' : 'known', { itemId: item ? itemId : null });
}

// Drafts a claimed repository and saves the item. On any failure the claim is released and
// the images stored here are deleted. `previous` is the item being replaced, if any.
async function draftClaimed(deps, {
  claimId, previous, itemId, repo, client, site, target, changeKey, relationship, workflowId,
  guidance, maxImages, deadline, acceptFields,
}) {
  const { db, bucket } = deps;
  const ledger = createLedger(deps);
  const held = { repoId: repo.repoId, claimId };
  const itemRef = itemRefFor(deps, itemId);
  let images = [];
  try {
    if (!(await deps.checkCap()).ok) {
      await ledger.release(held);
      return result('cap');
    }
    const readme = await client.getReadme(repo.fullName);
    const languages = await client.getLanguages(repo.fullName);
    // A change keeps the images its project has.
    if (!changeKey) {
      images = await collectImages({
        client, repo, readme, itemId, bucket, fetchImpl: deps.fetchImpl, max: maxImages, deadline,
      });
    }
    const { proposal, unsure, failed } = await draftProject({
      repo, readme, languages, guidance, expertise: site.expertise, examples: site.examples,
      existing: changeKey ? target : null, generateDraft: deps.generateDraft,
    });
    if (!changeKey) Object.assign(proposal, pickRoles(images));
    // Accepting the links must not drop the ones the project already has.
    if (target && !changeKey) proposal.links = mergeLinks(target.links, proposal.links);

    const changed = (field) => JSON.stringify(proposal[field]) !== JSON.stringify(target[field]);
    const suggested = changeKey ? UPDATE_FIELDS.filter(changed) : ['links'];
    const item = {
      kind: target ? 'update' : 'new',
      status: 'pending',
      repoId: repo.repoId,
      repo,
      relationship,
      proposal,
      targetProjectId: target ? target.id : null,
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
    await db.runTransaction(async (tx) => {
      const entry = await ledger.readClaimed(tx, held);
      const stored = (await tx.get(itemRef)).data();
      if (!entry) throw busy('Another call took over this repository. Try again.');
      if (statusOf(stored) !== statusOf(previous)) {
        throw busy('This item was decided while it was being drafted.');
      }
      tx.set(itemRef, item);
      ledger.writeProposed(tx, { entry, repo, itemId, changeKey });
    });
  } catch (error) {
    await undo(deps, { ledger, held, itemRef, images });
    throw error;
  }
  // Images of an approved project stay: earlier versions of the site can still show them.
  if (previous && previous.status !== 'approved') {
    const inUse = [...images, ...site.all.flatMap((p) => [{ url: p.image }, { url: p.gallery }])];
    await deleteImages({ bucket, images: previous.images, keepUrls: inUse.map(({ url }) => url) });
  }
  return result('created', { itemId, projectId: target ? target.id : null });
}

// Failures here are logged, so the caller sees the first error. An unreleased claim expires.
async function undo(deps, { ledger, held, itemRef, images }) {
  try {
    await ledger.release(held);
    // The save may have gone through although its answer was lost, so images in use stay.
    const { images: stored = [] } = (await itemRef.get()).data() || {};
    await deleteImages({ bucket: deps.bucket, images, keepUrls: stored.map(({ url }) => url) });
  } catch {
    deps.alog('WARNING', 'automation', { ok: false, summary: `cleaning up after repository ${held.repoId} failed` });
  }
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
  const site = await loadSite(deps.db);

  let projectId = change && change.projectId;
  if (!change) {
    const found = await matchSite(deps, { site, repo, client });
    if (found.match === 'exact') return result('already-project', found);
    projectId = found.projectId;
  }
  const target = projectId == null ? null : site.editable.find((p) => p.id === projectId) || null;
  if (change && !target) return result('known');

  const refuse = (entry, item) => earlierResult({ entry, item, itemId, changeKey, force });
  const claim = await createLedger(deps).claim({ repoId: repo.repoId, itemRef: itemRefFor(deps, itemId), refuse });
  if (claim.refused) return claim.refused;
  if (claim.inProgress) return { ...result('known'), inProgress: true };
  return draftClaimed(deps, {
    claimId: claim.claimId, previous: claim.item, itemId, repo, client, site, target, changeKey,
    relationship, workflowId, guidance, maxImages, deadline,
  });
}

// Drafts the repository behind a pasted GitHub link. Results as for processRepo.
async function draftFromLink(deps, { url, force = false }) {
  const fullName = parseRepoUrl(url);
  if (!fullName) throw githubError('github-not-found', 'That is not a link to a GitHub repository.');
  const client = publicClient(deps);
  const repo = await client.getRepo(fullName);
  if (!repo) throw githubError('github-not-found', 'GitHub has no public repository at that link.');
  return processRepo(deps, { repo, relationship: 'link', force, client });
}

// Replaces the text and images of a pending or rejected item, which is then pending.
// -> { outcome: 'drafted'|'already-project'|'cap', itemId, projectId }
async function draftAgain(deps, { id, client = publicClient(deps), deadline }) {
  const missing = () => reviewError('review-item-not-found', 'That review item does not exist.');
  if (typeof id !== 'string' || !/^repo_[\w-]+$/.test(id)) throw missing();
  const itemRef = itemRefFor(deps, id);
  const checkOpen = (item) => {
    if (!item) throw missing();
    if (item.status === 'approved') throw reviewError('review-item-approved', 'That item is already approved.');
  };
  const item = (await itemRef.get()).data();
  checkOpen(item);
  // GitHub gives a freed name to someone else, so the ID has to match too.
  const repo = await client.getRepo(item.repo.fullName);
  if (!repo || repo.repoId !== item.repoId) {
    throw githubError('github-not-found', 'That repository is no longer public.');
  }
  const site = await loadSite(deps.db);
  if (!item.changeKey) {
    const found = await matchSite(deps, { site, repo, client });
    if (found.match === 'exact') return result('already-project', { itemId: id, projectId: found.projectId });
  }
  const claim = await createLedger(deps).claim({
    repoId: repo.repoId, itemRef, refuse: (entry, current) => checkOpen(current),
  });
  if (claim.inProgress) throw busy('This repository is being drafted already.');
  const { targetProjectId, changeKey, relationship, workflowId, acceptFields } = claim.item;
  const target = targetProjectId === null ? null
    : site.editable.find((p) => p.id === targetProjectId) || claim.item.current;
  const drafted = await draftClaimed(deps, {
    claimId: claim.claimId, previous: claim.item, itemId: id, repo, client, site, target, changeKey,
    relationship, workflowId, acceptFields, deadline,
  });
  return drafted.outcome === 'created' ? { ...drafted, outcome: 'drafted' } : drafted;
}

const actions = {
  async draftFromLink(body, deps) {
    return { status: 200, body: await draftFromLink(deps, { url: body.url, force: body.force === true }) };
  },
  async draftAgain(body, deps) {
    return { status: 200, body: await draftAgain(deps, { id: body.id }) };
  },
};

module.exports = { processRepo, draftFromLink, draftAgain, actions };
