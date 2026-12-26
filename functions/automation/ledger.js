// The memory of every repository seen, github_repos/{repoId}, and the claims that keep two
// calls from working on one repository. No Firebase imports.
//
// A claim is `claim: { id, until }` on the same document. A document without a `status`
// holds only a claim: that repository counts as never seen.
// A project link that leads nowhere is remembered as github_repos/missing_<owner>~<name>
// with status 'missing' and no repoId, so it is not looked up on every run.
// `baseline` is the state (see project-changes.js) the repository's project was last brought
// in line with, and `baselineItemId` the item whose approval did that, if one did.
// `decidedChangeKeys` are the changes that were rejected: those stay silent. An approved one
// can come back, once the repository has been in another state.

const crypto = require('node:crypto');
const { githubNamesIn } = require('./repo-identity');
const { keysOf } = require('./project-changes');

const CLAIM_MS = 10 * 60 * 1000; // longer than a function call can last
const RECHECK_MS = 7 * 24 * 3600 * 1000; // a missing repository may become public again
const QUERY_MAX = 30; // values one array-contains-any query accepts

const lower = (name) => name.toLowerCase();
// Refusals such as 403 or 451 stay; a timeout, a server error or no answer may pass.
const isPermanent = ({ status }) => status >= 400 && status < 500 && status !== 408;
const union = (...lists) => [...new Set(lists.flat().filter(Boolean))];

function createLedger({ db, now }) {
  const entries = db.collection('github_repos');
  const entryRef = (repoId) => entries.doc(String(repoId));
  const missingRef = (name) => entries.doc(`missing_${name.replace('/', '~')}`);
  const blank = (repoId, status) => ({
    repoId, names: [], status, itemId: null, baseline: null, decidedChangeKeys: [],
  });

  // -> the entry, or null when the repository was never seen
  async function getEntry(repoId) {
    const data = (await entryRef(repoId).get()).data();
    return data && data.status ? data : null;
  }

  async function namesOnRecord(names) {
    const found = new Set();
    for (let i = 0; i < names.length; i += QUERY_MAX) {
      const { docs } = await entries.where('names', 'array-contains-any', names.slice(i, i + QUERY_MAX)).get();
      for (const data of docs.map((doc) => doc.data())) {
        const isStale = data.status === 'missing' && now().getTime() - data.updatedAt.toMillis() >= RECHECK_MS;
        if (!isStale) data.names.forEach((name) => found.add(name));
      }
    }
    return found;
  }

  function saveLink(name, repo) {
    return db.runTransaction(async (tx) => {
      const ref = entryRef(repo.repoId);
      const data = (await tx.get(ref)).data() || {};
      const entry = data.status ? data : { ...blank(repo.repoId, 'linked'), ...data };
      tx.set(ref, { ...entry, names: union(entry.names, name, lower(repo.fullName)), updatedAt: now() });
      tx.delete(missingRef(name));
    });
  }

  // Notes the first state seen of a repository that belongs to a project.
  function startBaseline({ repo, names, baseline }) {
    return db.runTransaction(async (tx) => {
      const ref = entryRef(repo.repoId);
      const data = (await tx.get(ref)).data() || {};
      if (data.baseline) return;
      const entry = data.status ? data : { ...blank(repo.repoId, 'linked'), ...data };
      tx.set(ref, { ...entry, names: union(entry.names, names, lower(repo.fullName)), baseline, updatedAt: now() });
    });
  }

  // Finds out which repository every GitHub link in `projects` leads to, once per link.
  // `repo` is one whose name is already known. A rate limit or a refused sign-in is thrown.
  // -> the names GitHub could not answer for just now; they may lead to any repository
  async function resolveLinks({ projects, client, repo }) {
    const names = union(projects.flatMap(githubNamesIn));
    const known = await namesOnRecord(names);
    const unresolved = [];
    for (const name of names.filter((n) => !known.has(n))) {
      let found;
      try {
        found = name === lower(repo.fullName) ? repo : await client.getRepo(name);
      } catch (error) {
        if (error.code === 'github-unavailable' && !isPermanent(error)) {
          unresolved.push(name);
          continue;
        }
        if (!['github-not-found', 'github-unavailable'].includes(error.code)) throw error;
      }
      if (found) await saveLink(name, found);
      else await missingRef(name).set({ ...blank(null, 'missing'), names: [name], updatedAt: now() });
    }
    return unresolved;
  }

  const isLive = (held) => !!held && held.until.toMillis() > now().getTime();

  // `itemRef` is left out when `check` has to find out which item it is about.
  // `check(entry, item, tx)` may read more. It returns { refused } when no work is needed;
  // otherwise the repository is claimed and what it returned is passed on.
  // -> { refused } | { inProgress: true } | { claimId, item, ...checked }
  function claim({ repoId, itemRef, check }) {
    const claimId = crypto.randomUUID();
    return db.runTransaction(async (tx) => {
      const [entrySnap, itemSnap] = await tx.getAll(entryRef(repoId), ...(itemRef ? [itemRef] : []));
      const data = entrySnap.data() || { repoId };
      const item = (itemSnap && itemSnap.data()) || null;
      const checked = await check(data.status ? data : null, item, tx);
      if (checked.refused) return checked;
      if (isLive(data.claim)) return { inProgress: true };
      tx.set(entryRef(repoId), { ...data, claim: { id: claimId, until: new Date(now().getTime() + CLAIM_MS) } });
      return { ...checked, claimId, item };
    });
  }

  // Leaves the entry as it was before the claim, which may be no entry at all.
  function release({ repoId, claimId }) {
    return db.runTransaction(async (tx) => {
      const data = (await tx.get(entryRef(repoId))).data();
      if (!data || !data.claim || data.claim.id !== claimId) return;
      const { claim: _, ...entry } = data;
      if (entry.status) tx.set(entryRef(repoId), entry);
      else tx.delete(entryRef(repoId));
    });
  }

  // Inside a transaction: -> the entry without its claim, or null if the claim is no longer held.
  async function readClaimed(tx, { repoId, claimId }) {
    const { claim: held, ...entry } = (await tx.get(entryRef(repoId))).data() || {};
    if (!held || held.id !== claimId) return null;
    return entry.status ? entry : blank(repoId, null);
  }

  // Inside a transaction: records that an item now waits in Review. Ends the claim.
  // `previous` is the item it replaces, if any.
  function writeProposed(tx, { entry, repo, itemId, item, previous, names = [] }) {
    const isChange = !!item.changeKey;
    const open = [...keysOf(item), ...keysOf(previous || {})];
    tx.set(entryRef(repo.repoId), {
      ...entry,
      names: union(entry.names, names, lower(repo.fullName)),
      // A change is about a project on the site, so what is known of the repository stays.
      status: isChange ? entry.status || 'linked' : 'proposed',
      itemId: isChange ? entry.itemId : itemId,
      decidedChangeKeys: entry.decidedChangeKeys.filter((key) => !open.includes(key)),
      updatedAt: now(),
    });
  }

  // Inside a transaction: records that the project needs no edit for this state. Ends the claim.
  function writeHandled(tx, { entry, repo, names, baseline }) {
    tx.set(entryRef(repo.repoId), {
      ...entry, status: entry.status || 'linked', names: union(entry.names, names, lower(repo.fullName)), baseline, baselineItemId: null, updatedAt: now(),
    });
  }

  // Inside a transaction: -> { entry, inProgress }. The entry may still hold an old claim,
  // and `inProgress` says that a call is drafting this repository now.
  async function readForDecision(tx, repoId) {
    const data = (await tx.get(entryRef(repoId))).data() || {};
    return { entry: { ...blank(repoId, null), ...data }, inProgress: isLive(data.claim) };
  }

  // Inside a transaction: records the new status of an item, 'proposed' when it waits again.
  // `entry` is from readForDecision; a claim on it stays.
  function writeDecision(tx, { entry, item, itemId, status }) {
    const { changeKey, change, repo } = item;
    const keys = keysOf(item);
    const others = entry.decidedChangeKeys.filter((key) => !keys.includes(key));
    const silent = { approved: others, rejected: [...others, ...keys], proposed: entry.decidedChangeKeys }[status];
    // A change is about a project on the site, so what is known of the repository stays.
    const decided = changeKey
      ? { status: entry.status || 'linked', decidedChangeKeys: silent }
      : { status, itemId };
    if (change && status === 'approved') Object.assign(decided, { baseline: change.after, baselineItemId: itemId });
    // Undone. A baseline that something else moved since then stays.
    if (change && status === 'proposed' && entry.baselineItemId === itemId) {
      const { baseline, baselineItemId } = item.applied;
      Object.assign(decided, { baseline, baselineItemId });
    }
    tx.set(entryRef(item.repoId), {
      ...entry, ...decided, names: union(entry.names, lower(repo.fullName)), updatedAt: now(),
    });
  }

  return {
    getEntry, startBaseline, resolveLinks, claim, release, readClaimed, writeProposed, writeHandled, readForDecision, writeDecision,
  };
}

module.exports = { createLedger, isPermanent };
