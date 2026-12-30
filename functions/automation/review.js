// What happens when the owner edits, approves, rejects, restores or undoes a review item.
// This is the only automation code that writes content/draft, and only for approveItem and
// undoApproval. Nothing here writes content/published.
// No Firebase imports: everything arrives through `deps`.

const { isDeepStrictEqual } = require('node:util');
const { deepClone, firestoreSafeValue } = require('../agent/content-ops');
const { githubNamesIn } = require('./repo-identity');
const { repoLinks, mergeLinkEdits, slugify } = require('./drafter');
const { createLedger } = require('./ledger');
const { pickRoles } = require('./repo-images');
const { FIELDS, applyEdits, readAcceptFields, readRoleLine } = require('./proposal-fields');
const {
  draftAgain, loadSite, exactMatch, requireConfirmed, findItemRef, notFound, reviewError, publicClient,
  deleteUnshown, mayBePublished,
} = require('./pipeline');

const MAX_IDS = 100;
const REQUIRED = ['title', 'desc', 'image'];

const fail = (code, message, details) => Object.assign(reviewError(code, message), { details });
const alreadyProject = (projectId) => fail('already-project', 'This repository is already a project on the site.', { projectId });
const isBlank = (value) => typeof value !== 'string' || !value.trim();
// A missing value and null count as the same.
const isSame = (a, b) => isDeepStrictEqual(a ?? null, b ?? null);

function requireStatus(item, status) {
  if (!item) throw notFound();
  if (item.status !== status) throw reviewError(`review-item-${item.status}`, `That item is ${item.status}, not ${status}.`);
}

/* ---------- transactions ---------- */

// Runs `work({ tx, ref, item, entry, site })` on an item with this status. All documents
// are read here, because a transaction cannot read after its first write.
function decide(deps, { id, status }, work) {
  const ref = findItemRef(deps, id);
  return deps.db.runTransaction(async (tx) => {
    const item = (await tx.get(ref)).data();
    requireStatus(item, status);
    const { entry, inProgress } = await createLedger(deps).readForDecision(tx, item.repoId);
    if (inProgress) throw reviewError('review-busy', 'This repository is being drafted now. Try again when that is done.');
    const site = await loadSite(tx, deps.db);
    return work({ tx, ref, item, entry, site });
  });
}

function writeStatus(deps, { tx, ref, item, entry }, { status, ...changes }) {
  const decidedAt = status === 'pending' ? null : deps.now();
  tx.update(ref, { status, decidedAt, updatedAt: deps.now(), ...changes });
  createLedger(deps).writeDecision(tx, { entry, item, itemId: ref.id, status: status === 'pending' ? 'proposed' : status });
}

// Changes only the projects of the draft, which has to exist.
function writeProjects(deps, { tx }, projects) {
  tx.update(deps.db.doc('content/draft'), { 'content.projects': projects, updatedAt: deps.FieldValue.serverTimestamp() });
}

/* ---------- duplicates ---------- */

const without = (projects, projectId) => projects.filter((project) => projectId == null || project.id !== projectId);

// A transaction cannot ask GitHub, so links are followed before it.
// -> the link names whose repository is known now
async function confirmLinks(deps, { item, client, exceptId }) {
  const projects = without((await loadSite(deps.db, deps.db)).all, exceptId);
  const unresolved = await createLedger(deps).resolveLinks({ projects, client, repo: item.repo });
  return new Set(projects.flatMap(githubNamesIn).filter((name) => !unresolved.includes(name)));
}

// `confirmed` is from confirmLinks. A link added since then is not in it, so it counts as unknown.
function requireNotOnSite({ site, item, entry, confirmed, exceptId }) {
  const projects = without(site.all, exceptId);
  const found = exactMatch({ projects, repo: item.repo, entry });
  if (found) throw alreadyProject(found.projectId);
  // A project added from another repository can link to this one as well. The pipeline then
  // proposes an update of it, but here it means that the repository is on the site.
  const names = [item.repo.fullName.toLowerCase(), ...entry.names];
  const linked = projects.find((project) => githubNamesIn(project).some((name) => names.includes(name)));
  if (linked) throw alreadyProject(linked.id ?? null);
  requireConfirmed(projects.flatMap(githubNamesIn).filter((name) => !confirmed.has(name)));
}

/* ---------- approve ---------- */

function withRoleLine(desc, roleLine) {
  const asSentence = (text) => (/[.!?…]$/.test(text) ? text : `${text}.`);
  const text = desc.trim();
  const role = (roleLine || '').trim();
  return !role || text.endsWith(asSentence(role)) ? text : `${asSentence(text)} ${asSentence(role)}`;
}

function freeId(wanted, projects) {
  const taken = new Set(projects.map((project) => project.id));
  let id = wanted;
  for (let n = 2; taken.has(id); n += 1) id = `${wanted}-${n}`;
  return id;
}

function requireFilled(project, fields) {
  const missing = fields.filter((field) => isBlank(project[field]));
  if (missing.length) throw fail('missing-fields', `Fill in first: ${missing.join(', ')}.`, { fields: missing });
}

// The name of a private repository, in a link or in the text, never gets onto the site.
function requireNoPrivateName(repo, values) {
  if (!repo.private) return;
  const name = repo.fullName.toLowerCase();
  const fields = Object.keys(values).filter((field) => JSON.stringify(values[field] ?? null).toLowerCase().includes(name));
  if (fields.length) throw fail('private-name', 'The name of the private repository is in this project.', { fields });
}

// Both return { projects, applied }: the new project list, and what undoApproval needs.
function addProject({ item, site }) {
  const { proposal, roleLine, repo, repoId } = item;
  requireFilled(proposal, REQUIRED);
  const project = firestoreSafeValue(deepClone({
    ...proposal,
    id: freeId(slugify(proposal.title, repo.private ? '' : repo.name), site.all),
    title: proposal.title.trim(),
    desc: withRoleLine(proposal.desc, roleLine),
    gallery: proposal.gallery || proposal.image,
    repoId,
  }));
  requireNoPrivateName(repo, project);
  return { projects: [project, ...site.editable], applied: { projectId: project.id, before: null, after: project } };
}

const editedLinks = ({ proposal, current }, target) => mergeLinkEdits({
  live: target.links, base: (current || {}).links, proposed: proposal.links,
});

const PICTURES = ['image', 'gallery'];

// What an item stores to be compared with its target as it is now. The proposed links are
// moved along: otherwise a link the target gained would look like one the owner removed.
// So are pictures that came from the target, or they would look like the owner's own.
function compareWith(item, target) {
  const { proposal, flags } = item;
  const next = { ...proposal, links: editedLinks(item, target) };
  for (const slot of PICTURES) {
    if (isSame(proposal[slot], (item.current || {})[slot])) next[slot] = target[slot] || '';
  }
  return { current: target, proposal: next, flags: withImageFlag(flags, next) };
}

// Returns { changed, target } instead when fields to accept were edited in the draft since
// the owner could last see them here.
function updateProject({ item, site }) {
  const { roleLine, targetProjectId, current } = item;
  const target = targetProjectId && site.editable.find((project) => project.id === targetProjectId);
  if (!target) throw fail('target-missing', 'The project this would update is not in the draft any more.');
  const fields = FIELDS.filter((field) => item.acceptFields.includes(field));
  if (!fields.length) throw fail('nothing-selected', 'Tick at least one field to update.');
  requireFilled(item.proposal, REQUIRED.filter((field) => fields.includes(field)));

  const pick = (project) => Object.fromEntries(fields.filter((field) => project[field] !== undefined).map((field) => [field, project[field]]));
  const after = firestoreSafeValue(deepClone(pick({ ...item.proposal, links: editedLinks(item, target) })));
  if (fields.includes('desc')) after.desc = withRoleLine(after.desc, roleLine);
  if (fields.includes('gallery') && !after.gallery) after.gallery = after.image || target.image || '';
  requireNoPrivateName(item.repo, after);

  const changed = fields.filter((field) => field !== 'links'
    && !isSame(target[field], (current || {})[field]) && !isSame(target[field], after[field]));
  if (changed.length) return { changed, target };
  return {
    projects: site.editable.map((project) => (project === target ? { ...project, ...after } : project)),
    applied: { projectId: target.id, before: pick(target), after },
  };
}

// Puts the stored proposal in the draft. -> { outcome: 'approved', itemId, projectId }
async function approveItem(deps, { id, client = publicClient(deps) }) {
  const item = (await findItemRef(deps, id).get()).data();
  requireStatus(item, 'pending');
  // A change is about a project that has this repository already, so it adds no duplicate.
  const exceptId = item.targetProjectId;
  const confirmed = item.changeKey ? null : await confirmLinks(deps, { item, client, exceptId });

  const result = await decide(deps, { id, status: 'pending' }, (found) => {
    // A draft made here would lack the bot keys, and publishing it would save them empty.
    if (!found.site.draft) throw fail('draft-missing', 'There is no draft of the site to put this in.');
    // Turned into a new project meanwhile: then its former target counts as well.
    if (found.item.targetProjectId !== exceptId) throw reviewError('review-busy', 'This item has just been changed. Try again.');
    if (!item.changeKey) requireNotOnSite({ ...found, confirmed, exceptId });
    const { baseline, baselineItemId = null } = found.entry;
    const { projects, applied, changed, target } = found.item.kind === 'update' ? updateProject(found) : addProject(found);
    if (changed) {
      found.tx.update(found.ref, { ...compareWith(found.item, target), updatedAt: deps.now() });
      return { changed };
    }
    writeProjects(deps, found, projects);
    // The images that were not chosen stay, because undoing brings the item back.
    // Approving a change moves the baseline of its repository; undoing needs the old one.
    writeStatus(deps, found, { status: 'approved', applied: found.item.change ? { ...applied, baseline, baselineItemId } : applied });
    return { outcome: 'approved', itemId: id, projectId: applied.projectId };
  });
  // Thrown out here, because inside it would cancel the refreshed item.
  if (result.changed) {
    throw fail('changed-since', 'The project was edited after this was proposed. Check the new values, then approve again.', { fields: result.changed });
  }
  return result;
}

/* ---------- undo ---------- */

function removeProject({ applied, project, confirm }) {
  const { after } = applied;
  const edited = [...new Set([...Object.keys(after), ...Object.keys(project)])]
    .filter((field) => !isSame(project[field], after[field])).sort();
  if (edited.length && confirm !== true) {
    throw fail('edited-since', 'This project was edited after it was approved. Undoing removes those edits too.', { fields: edited });
  }
}

const put = (target, field, source) => {
  if (Object.hasOwn(source, field)) target[field] = source[field];
  else delete target[field];
};

// The updates of the same project that were approved after this one, the oldest first.
async function laterUpdates(deps, { tx, item, ref }) {
  const { docs } = await tx.get(deps.db.collection('review_items').where('applied.projectId', '==', item.applied.projectId));
  const decided = (one) => one.decidedAt.toMillis();
  return docs.map((doc) => ({ ref: doc.ref, item: doc.data() }))
    .filter((one) => one.ref.id !== ref.id && one.item.applied.before && decided(one.item) > decided(item))
    .sort((a, b) => decided(a.item) - decided(b.item));
}

// A field that a later approval changed again holds that one's value, so it stays. When
// that approval started from this one's value, undoing it now has to go back further:
// `relinked` are the approvals whose `before` changes, as [{ ref, before }], and `passedOn`
// the fields this is about.
function restoreFields({ applied: { before, after }, project, later }) {
  const next = { ...project };
  const [restored, kept, passedOn] = [[], [], []];
  const relinked = new Map();
  for (const field of Object.keys(after).sort()) {
    const follower = later.find(({ item }) => Object.hasOwn(item.applied.after, field));
    if (follower) {
      kept.push(field);
      const { ref, item: { applied } } = follower;
      if (!isSame(applied.before[field], after[field])) continue;
      passedOn.push(field);
      if (!relinked.has(ref.id)) relinked.set(ref.id, { ref, before: { ...applied.before } });
      put(relinked.get(ref.id).before, field, before);
    } else if (isSame(project[field], after[field])) {
      restored.push(field);
      put(next, field, before);
    } else {
      kept.push(field);
    }
  }
  return { next, restored, kept, passedOn, relinked: [...relinked.values()] };
}

// Takes an approval back out of the draft; the item is pending again.
// -> { outcome: 'undone', itemId, projectId, removed, restored: [], kept: [], published }
// `published`: visitors still see what was undone until the owner publishes.
function undoApproval(deps, { id, confirm }) {
  return decide(deps, { id, status: 'approved' }, async (found) => {
    const { item, site, tx } = found;
    const { applied } = item;
    const { projectId, before, after } = applied;
    const drafted = site.draft ? site.editable : [];
    const project = drafted.find((one) => one.id === projectId);
    const live = ((site.published || {}).projects || []).find((one) => one && one.id === projectId);
    const isNew = before === null;
    const result = { outcome: 'undone', itemId: id, projectId, removed: false, restored: [], kept: [], published: !!live };
    const changes = { applied: null, wasApproved: true };
    // The approval that followed this one now follows the one before it.
    const followers = item.change
      ? (await tx.get(deps.db.collection('review_items').where('applied.baselineItemId', '==', id))).docs : [];
    const later = isNew ? [] : await laterUpdates(deps, found);

    if (project && isNew) {
      removeProject({ applied, project, confirm });
      writeProjects(deps, found, drafted.filter((one) => one !== project));
      result.removed = true;
    } else if (project) {
      const { next, restored, kept, passedOn, relinked } = restoreFields({ applied, project, later });
      if (restored.length) writeProjects(deps, found, drafted.map((one) => (one === project ? next : one)));
      Object.assign(result, { restored, kept });
      // Links of this approval that a later one took along go when that one is undone. The
      // item is compared with links without them, so that approving it adds them again.
      const links = passedOn.includes('links')
        ? mergeLinkEdits({ live: next.links, base: after.links, proposed: before.links }) : next.links;
      Object.assign(changes, compareWith(item, links === next.links ? next : { ...next, links }));
      for (const { ref, before: earlier } of relinked) tx.update(ref, { 'applied.before': earlier });
    }
    if (live && !isNew) result.published = result.restored.some((field) => !isSame(before[field], after[field]) && isSame(live[field], after[field]));
    writeStatus(deps, found, { status: 'pending', ...changes });
    for (const { ref } of followers) {
      tx.update(ref, { 'applied.baseline': applied.baseline, 'applied.baselineItemId': applied.baselineItemId });
    }
    return result;
  });
}

/* ---------- reject and restore ---------- */

// Each item is decided on its own, so one that fails does not stop the others.
// -> { outcome: 'rejected', rejected: ids, failed: [{ id, error, message }] }
async function rejectItems(deps, { ids }) {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_IDS) {
    throw fail('invalid-request', `Choose between 1 and ${MAX_IDS} items.`);
  }
  const rejected = [];
  const failed = [];
  const images = [];
  for (const id of new Set(ids)) {
    try {
      const item = await decide(deps, { id, status: 'pending' }, (found) => {
        writeStatus(deps, found, { status: 'rejected' });
        return found.item;
      });
      rejected.push(id);
      if (!mayBePublished(item)) images.push(...item.images);
    } catch (error) {
      const isExpected = /^review-/.test(error.code);
      if (!isExpected) deps.alog('ERROR', 'automation', { ok: false, summary: 'rejecting an item failed unexpectedly' });
      failed.push({
        id: typeof id === 'string' ? id : null,
        error: isExpected ? error.code : 'internal',
        message: isExpected ? error.message : 'Something went wrong with this item. Try again.',
      });
    }
  }
  if (images.length) await deleteUnshown(deps, { images });
  return { outcome: 'rejected', rejected, failed };
}

// A rejected item has lost its images, so it is drafted again. Results as for draftAgain.
async function restoreItem(deps, { id, client, deadline }) {
  requireStatus((await findItemRef(deps, id).get()).data(), 'rejected');
  return draftAgain(deps, { id, client, deadline });
}

/* ---------- edit ---------- */

const withImageFlag = (flags, proposal) => [...flags.filter((flag) => flag !== 'needs-images'), ...(proposal.image ? [] : ['needs-images'])];

// Stores the owner's edits; what is left out stays. -> { outcome: 'saved', itemId, proposal }
function saveItem(deps, { id, proposal: edits, acceptFields, roleLine }) {
  return decide(deps, { id, status: 'pending' }, ({ tx, ref, item, site }) => {
    const changes = {};
    const invalid = [];
    if (edits !== undefined) {
      if (edits && typeof edits === 'object' && !Array.isArray(edits)) {
        const skills = site.expertise.map((entry) => entry && entry.icon).filter(Boolean);
        const read = applyEdits({ item, edits, bucketName: deps.bucket.name, skills });
        invalid.push(...read.invalid);
        changes.proposal = read.proposal;
        changes.flags = withImageFlag(item.flags, read.proposal);
      } else {
        invalid.push('proposal');
      }
    }
    if (acceptFields !== undefined) changes.acceptFields = readAcceptFields(acceptFields, item);
    if (roleLine !== undefined) changes.roleLine = readRoleLine(roleLine);
    invalid.push(...Object.keys(changes).filter((key) => changes[key] === undefined));
    if (invalid.length) throw fail('invalid-fields', 'Some fields hold a value that cannot be saved.', { fields: invalid });
    tx.update(ref, { ...changes, updatedAt: deps.now() });
    return { outcome: 'saved', itemId: id, proposal: changes.proposal || item.proposal };
  });
}

// The proposal of an update shows the pictures of its target. A new project gets those
// chosen from its own repository instead. A picture that is not the target's was put there
// by the owner, or came from this repository, and stays.
function ownPictures({ proposal, current, images, chosen = pickRoles(images) }) {
  const isOwn = (slot) => proposal[slot] && (images.some(({ url }) => url === proposal[slot])
    || !isSame(proposal[slot], (current || {})[slot]));
  return Object.fromEntries(PICTURES.map((slot) => [slot, isOwn(slot) ? proposal[slot] : chosen[slot]]));
}

// "Not the same, make it a new project." -> { outcome: 'converted', itemId }
async function convertToNew(deps, { id, client = publicClient(deps) }) {
  const item = (await findItemRef(deps, id).get()).data();
  requireStatus(item, 'pending');
  const result = { outcome: 'converted', itemId: id };
  if (item.kind === 'new') return result;
  if (item.changeKey) throw alreadyProject(item.targetProjectId);
  const confirmed = await confirmLinks(deps, { item, client });

  return decide(deps, { id, status: 'pending' }, (found) => {
    const { tx, ref, item: latest } = found;
    if (latest.kind === 'new') return result; // converted by another call meanwhile
    requireNotOnSite({ ...found, confirmed });
    // The links were joined with those of the project it is not.
    const proposal = { ...latest.proposal, ...ownPictures(latest), links: repoLinks(latest.repo) };
    tx.update(ref, {
      kind: 'new',
      targetProjectId: null,
      current: null,
      acceptFields: [],
      proposal,
      flags: withImageFlag(latest.flags, proposal),
      updatedAt: deps.now(),
    });
    return result;
  });
}

/* ---------- endpoint ---------- */

// Only the named inputs are passed on, so a request cannot bring its own client.
const action = (run, inputs) => async (body, deps) => ({
  status: 200,
  body: await run(deps, Object.fromEntries(inputs.map((name) => [name, body[name]]))),
});

const actions = {
  saveItem: action(saveItem, ['id', 'proposal', 'acceptFields', 'roleLine']),
  approveItem: action(approveItem, ['id']),
  rejectItems: action(rejectItems, ['ids']),
  restoreItem: action(restoreItem, ['id']),
  undoApproval: action(undoApproval, ['id', 'confirm']),
  convertToNew: action(convertToNew, ['id']),
};

module.exports = { saveItem, approveItem, rejectItems, restoreItem, undoApproval, convertToNew, actions };
