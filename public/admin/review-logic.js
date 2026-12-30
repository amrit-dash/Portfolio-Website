/* What the Review page works out without React or Firebase.
   Plain script: the browser gets window.REVIEW_LOGIC, tests use require(). */
'use strict';

(function () {
  const { isSame } = typeof module !== 'undefined' && module.exports ? require('./draft-merge') : window.DRAFT_MERGE;

  const LABELS = {
    title: 'title', cat: 'category', type: 'type', image: 'thumbnail', gallery: 'gallery image', desc: 'description', result: 'result',
    tags: 'tags', skills: 'skills', links: 'links', layout: 'window layout', roleLine: 'your role', acceptFields: 'the ticked fields',
  };
  const FIELDS = ['title', 'cat', 'type', 'image', 'gallery', 'desc', 'result', 'tags', 'skills', 'links', 'layout'];
  const REQUIRED = ['title', 'desc', 'image'];

  const list = (fields) => fields.map((field) => LABELS[field] || field).join(', ');
  const isBlank = (value) => value == null || (Array.isArray(value) ? !value.length : !String(value).trim());
  const isSameShown = (a, b) => (isBlank(a) && isBlank(b)) || isSame(a, b);
  const isHttpLink = (href) => /^https?:\/\//i.test(String(href || '').trim());

  /* ---------- the form of one item ---------- */

  const valuesOf = ({ proposal, roleLine, acceptFields }) => ({
    ...Object.fromEntries(FIELDS.map((field) => [field, proposal[field]])),
    roleLine: roleLine || '',
    acceptFields: acceptFields || [],
  });

  // A link row that is still empty is not an edit yet.
  const isEmptyRow = ({ label, href }) => !label && !href;
  const clean = (field, value) => (field === 'links' && Array.isArray(value)
    ? value.filter((row) => !isEmptyRow(row)).map((row) => ({ ...row, label: String(row.label || '').trim(), href: String(row.href || '').trim() }))
    : value);

  function isGoodLink({ label, href }) {
    if (!String(label || '').trim() || !isHttpLink(href)) return false;
    try { return !!new URL(href.trim()).host; } catch (e) { return false; }
  }
  const badLinks = (links) => (links || []).flatMap((row, i) => (isEmptyRow(row) || isGoodLink(row) ? [] : [i]));

  /* Holds what the owner types into one item and saves it. `send(payload)` calls saveItem.
     `base` is what the server has, so only what differs from it is sent. An answer never
     replaces what was typed after the request. */
  function createItemForm({ item, send, onChange = () => {}, delay = 800, later = (run, ms) => setTimeout(run, ms), cancel = (id) => clearTimeout(id) }) {
    let base = valuesOf(item);
    let typed = base;
    let refused = {}; // values the server did not accept, by field
    let running = null;
    let timer = null;
    let error = '';
    let isStopped = false;
    let isWarned = false;
    let leaving = null; // the answer that is being worked out
    let unsure = new Set(); // sent, but nobody knows yet whether it is stored
    let earlier = []; // what our saves stored; the listener can report them late

    const isEqual = (field, a, b) => isSame(clean(field, a), clean(field, b));
    const isEdited = (field) => unsure.has(field) || !isEqual(field, typed[field], base[field]);
    const isBad = (field) => (field === 'links' && badLinks(typed.links).length > 0)
      || (field === 'type' && isBlank(typed.type))
      || (Object.hasOwn(refused, field) && isSame(refused[field], typed[field]));
    const edited = () => Object.keys(typed).filter(isEdited);
    const bad = () => edited().filter(isBad);

    // Takes over what the server has, except for fields with an edit it does not know.
    // `sent` are the values it was just sent.
    function rebase(server, sent = {}) {
      const next = { ...typed };
      for (const field of Object.keys(server)) {
        // A value put back since it was sent equals the old `base`, but is an edit all the same.
        const isKnown = Object.hasOwn(sent, field) ? isEqual(field, typed[field], sent[field]) : !isEdited(field);
        if (isKnown && !isEqual(field, typed[field], server[field])) next[field] = server[field];
      }
      base = { ...base, ...server };
      typed = next;
    }

    async function save(sent) {
      const { roleLine, acceptFields, ...proposal } = Object.fromEntries(Object.entries(sent).map(([field, value]) => [field, clean(field, value)]));
      const settle = () => Object.keys(sent).forEach((field) => unsure.delete(field));
      Object.keys(sent).forEach((field) => unsure.add(field));
      const result = await send({
        ...(Object.keys(proposal).length ? { proposal } : {}),
        ...(roleLine === undefined ? {} : { roleLine }),
        ...(acceptFields === undefined ? {} : { acceptFields }),
      });
      if (!result.error) {
        error = '';
        const { proposal: stored } = result;
        settle();
        rebase({ ...sent, ...(stored ? valuesOf({ ...base, ...sent, proposal: stored }) : {}) }, sent);
        earlier = [...earlier, base].slice(-10);
        return { ok: true };
      }
      const wrong = (result.error === 'invalid-fields' && result.fields || []).filter((field) => Object.hasOwn(sent, field));
      if (wrong.length) { // the server saved nothing, so the others are sent again without these
        settle();
        wrong.forEach((field) => { refused[field] = sent[field]; });
        return { ok: true };
      }
      error = explain(result);
      return { ok: false, message: error };
    }

    async function flush() {
      if (timer) { cancel(timer); timer = null; }
      for (;;) {
        if (running) { await running; continue; }
        const ready = edited().filter((field) => !isBad(field));
        if (isStopped || !ready.length) break;
        running = save(Object.fromEntries(ready.map((field) => [field, typed[field]])));
        onChange();
        const result = await running;
        running = null;
        onChange();
        if (!result.ok) return result;
      }
      return bad().length && !isStopped ? { ok: false, message: `Not saved yet: ${list(bad())}. Correct it first.` } : { ok: true };
    }

    async function warnOnce() {
      const saved = await flush();
      if (saved.ok || isWarned) return '';
      isWarned = true;
      return `${error ? 'Your edits are not saved. ' : ''}${saved.message} Close this item again to drop what is not saved.`;
    }

    return {
      get values() { return typed; },
      get badFields() { return bad(); },
      get error() { return error; },
      get status() { return running ? 'saving' : error ? 'failed' : bad().length ? 'bad' : edited().length ? 'waiting' : 'saved'; },
      // Whether closing the tab now would lose something.
      get isUnsaved() { return !isStopped && (!!running || edited().length > 0); },
      edit(changes) {
        typed = { ...typed, ...changes };
        isWarned = false;
        if (timer) cancel(timer);
        timer = later(() => { timer = null; flush(); }, delay);
        onChange();
      },
      // Saves everything now. -> { ok, message }
      flush,
      // Asked before the item is closed. -> '' when it may close, or what would be lost.
      // Asked again without another edit, it may close.
      // Asked while it is still being answered, it gives the same answer: nobody has read
      // the warning yet.
      leave() {
        leaving ||= warnOnce().finally(() => { leaving = null; });
        return leaving;
      },
      // The item as the listener reports it.
      receive(next) {
        const values = valuesOf(next);
        if (isSame(values, base) || earlier.some((saved) => isSame(saved, values))) return;
        rebase(values);
        onChange();
      },
      // After the server changed the item: its version counts, whole.
      replace(next) {
        if (timer) { cancel(timer); timer = null; }
        base = valuesOf(next);
        typed = base;
        refused = {};
        unsure = new Set();
        error = '';
        earlier = [];
        onChange();
      },
      // The item is decided, so there is nothing left to save.
      stop() {
        if (timer) { cancel(timer); timer = null; }
        isStopped = true;
      },
    };
  }

  /* ---------- what is shown ---------- */

  // An update with a `changeKey` is about a project whose repository changed on GitHub.
  // One without is a repository that probably matches a project.
  function badgeOf({ kind, changeKey }) {
    if (changeKey) return 'Repository changed';
    return kind === 'update' ? 'UPDATE EXISTING?' : 'NEW';
  }

  // The page of a release on GitHub, or ''.
  function releaseAddress(repo, tag) {
    const address = String((repo && repo.url) || '');
    if (!tag || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/i.test(address)) return '';
    try { return `${address}/releases/tag/${encodeURIComponent(tag)}`; } catch (e) { return ''; }
  }

  const CHANGES = [['description', 'Description'], ['homepage', 'Website'], ['releaseTag', 'Latest release']];

  // What changed on GitHub: [{ field, label, before, after }], with both as { text, href }.
  // `href` is '' for what is not a link.
  function changeLines({ change, repo }) {
    const { fields, before, after } = change || {};
    const read = (state, field) => {
      const value = state && state[field];
      return typeof value === 'string' ? value.trim() : '';
    };
    const show = (text, href) => ({ text: text || 'none', href });
    return CHANGES.filter(([field]) => Array.isArray(fields) && fields.includes(field)).map(([field, label]) => {
      const [old, next] = [read(before, field), read(after, field)];
      const hrefOf = (text) => (field === 'homepage' && isHttpLink(text) ? text : '');
      return { field, label, before: show(old, hrefOf(old)), after: show(next, field === 'releaseTag' ? releaseAddress(repo, next) : hrefOf(next)) };
    });
  }

  // What to say when the AI gave no usable draft, or ''.
  function draftFailedText({ flags, changeKey }) {
    if (!(flags || []).includes('draft-failed')) return '';
    return changeKey
      ? 'The AI could not suggest new text, so the text of your project is unchanged. Edit it here, or choose Draft again.'
      : 'The AI could not draft this one. The text comes from GitHub. Edit it here, or choose Draft again.';
  }

  // The fields to check, or ''. With a change, a field can be named although it is as before:
  // then the AI's text for it could not be used, or the AI left it and was not sure.
  function unsureText({ unsure, changeKey, current, proposal }) {
    const fields = unsure || [];
    if (!fields.length) return '';
    if (!changeKey) return `Unsure: ${list(fields)}`;
    const isKept = (field) => !!current && isSameShown(proposal[field], current[field]);
    return `Check: ${fields.map((field) => list([field]) + (isKept(field) ? ' (not changed)' : '')).join(', ')}`;
  }

  // What "Draft again" does, before the owner confirms it. A change is drafted from the
  // project as it is in the draft, without pictures from the repository.
  function draftAgainText({ changeKey, relationship }) {
    const what = changeKey
      ? `This suggests a description, tags and links again. Your edits above are lost${relationship === 'owner' ? '' : ', except your role'}.`
      : 'This replaces the text, tags, links and images above, with your edits.';
    return `${what} It uses one AI call and can take a few minutes.`;
  }

  // What to say after "Draft again". `item` is undefined when it could not be read.
  function draftedText(item) {
    if (!item) return { message: 'Drafted again. Check this item.', tone: 'ok' };
    const { changeKey, acceptFields } = item;
    if (draftFailedText(item)) {
      return { message: changeKey ? 'The AI could not suggest new text this time.' : 'The AI could not draft this one again. Check the text and images.', tone: 'warn' };
    }
    if (!changeKey) return { message: 'Drafted again. Check the new text and images.', tone: 'ok' };
    return { message: `Drafted again. ${(acceptFields || []).length ? 'Check the suggested changes.' : 'The AI suggests no changes.'}`, tone: 'ok' };
  }

  // The fields an update would change. `hasMoved`: edited on the site since it was drafted.
  function updateRows({ values, live, current }) {
    return FIELDS
      .filter((field) => !isSameShown(live[field], clean(field, values[field])))
      .map((field) => ({
        field, label: LABELS[field], old: live[field], next: clean(field, values[field]), hasMoved: !!current && !isSameShown(live[field], current[field]),
      }));
  }

  // An edited field is ticked by itself, and one that is as on the site again is not.
  // -> the edit, with the ticks it leads to
  function withTicks(changes, { ticked, live }) {
    const fields = Object.keys(changes).filter((field) => FIELDS.includes(field));
    const differs = (field) => !isSameShown(live[field], clean(field, changes[field]));
    return { ...changes, acceptFields: [...ticked.filter((field) => !fields.includes(field)), ...fields.filter(differs)] };
  }

  // Why the item cannot be approved as it stands, or ''.
  function approveBlocker({ item, values, live }) {
    const missing = (fields) => {
      const empty = fields.filter((field) => isBlank(values[field]));
      return empty.length ? `Add this first: ${list(empty)}.` : '';
    };
    if (item.kind !== 'update') return missing(REQUIRED);
    if (!live) return 'The project this would update is not in your draft.';
    const ticked = updateRows({ values, live }).map(({ field }) => field).filter((field) => values.acceptFields.includes(field));
    return ticked.length ? missing(REQUIRED.filter((field) => ticked.includes(field))) : 'Tick at least one change.';
  }

  // The same for an item of the list. `values`: what an open form holds instead.
  function blockerOf(item, content, values = valuesOf(item)) {
    const live = item.kind === 'update' ? projectsOf(content).find(({ id }) => id === item.targetProjectId) : null;
    return approveBlocker({ item, values, live });
  }

  // Answers that the next item would get too, or that leave open what happened.
  const STOPS = ['unreachable', 'not-signed-in', 'forbidden', 'draft-missing', 'github-unavailable', 'github-rate-limit', 'github-auth'];

  // Approves items one after the other. `approve(item)` gives the server's answer. An item
  // that is refused does not stop the others. -> { approved: ids, failed: [{ id, ...answer }], left: ids }
  async function approveEach(items, approve) {
    const [approved, failed] = [[], []];
    for (const [i, item] of items.entries()) {
      const result = await approve(item, i);
      if (!result.error) { approved.push(item.id); continue; }
      failed.push({ ...result, id: item.id, changeKey: item.changeKey });
      // An answer without a sentence of ours can be any failure of the server.
      if (STOPS.includes(result.error) || !Object.hasOwn(SENTENCES, result.error)) {
        return { approved, failed, left: items.slice(i + 1).map(({ id }) => id) };
      }
    }
    return { approved, failed, left: [] };
  }

  const projectsOf = (content) => ((content && content.projects) || []).filter(Boolean);

  // Changed sections and projects that publishing would send besides this project.
  // Both contents have to be in the same shape: see contentForCompare in store.jsx.
  function countOtherChanges({ draft, published, projectId }) {
    const [mine, live] = [draft || {}, published || {}];
    const sections = [...new Set([...Object.keys(mine), ...Object.keys(live)])]
      .filter((key) => key !== 'projects' && !isSame(mine[key], live[key]));
    const byId = (content) => new Map(projectsOf(content).filter(({ id }) => id !== projectId).map((project) => [project.id, project]));
    const [here, there] = [byId(mine), byId(live)];
    const projects = [...new Set([...here.keys(), ...there.keys()])].filter((id) => !isSame(here.get(id), there.get(id)));
    const order = (one, other) => [...one.keys()].filter((id) => other.has(id));
    const isReordered = !isSame(order(here, there), order(there, here));
    return sections.length + projects.length + (isReordered ? 1 : 0);
  }

  /* ---------- messages ---------- */

  const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const SENTENCES = {
    'changed-since': ({ fields = [] }) => `The project was edited after this was proposed: ${list(fields)}. What you see under "Now" is up to date again. Check it, then approve.`,
    'target-missing': ({ changeKey }) => `The project this would update is not in your draft any more. ${changeKey ? 'Reject this item.' : 'Make this a new project, or reject it.'}`,
    'already-project': () => 'This repository is on the site already. Edit it under Projects, or reject this item.',
    'draft-missing': () => 'There is no saved draft of your site. Reload this page to save one, then try again.',
    'github-unavailable': () => 'GitHub did not answer, so nothing was changed. Try again in a few minutes.',
    'github-rate-limit': ({ resetAt }) => `GitHub does not take more requests for now. Try again ${resetAt ? `after ${time(resetAt)}` : 'in an hour'}.`,
    'github-not-found': () => 'GitHub does not show this repository any more. It may be private, renamed or deleted.',
    'missing-fields': ({ fields = [] }) => `Add this first: ${list(fields)}.`,
    'private-name': ({ fields = [] }) => `The name of the private repository is in: ${list(fields)}. Take it out, then approve again.`,
    'invalid-fields': ({ fields = [] }) => `This cannot be saved as it is: ${list(fields)}.`,
    'review-item-not-found': () => 'This item does not exist any more.',
    'review-item-pending': () => 'This item is in Pending already.',
    'review-item-approved': () => 'This item was approved already.',
    'review-item-rejected': () => 'This item was rejected already.',
    'edited-since': ({ fields = [] }) => `This project was edited after it was approved: ${list(fields)}. Choose Undo approval again to go on.`,
    'review-busy': () => 'This item is being drafted or changed right now. Wait a minute, then try again.',
    'github-auth': () => 'GitHub did not accept the saved sign-in, so nothing was changed. Connect your GitHub account again, then try again.',
    'github-not-configured': () => 'GitHub sign-in is not set up for this site yet. Set it up, then try again.',
    'not-signed-in': () => 'You are signed out. Sign in again, then try again.',
    forbidden: () => 'Your sign-in was not accepted. Sign out, sign in as the owner, then try again.',
    'nothing-selected': () => 'Tick at least one change, then approve.',
    unreachable: () => 'The server did not answer. Check your connection and this list, then try again.',
    cap: () => 'Today\'s limit for AI calls is reached, so nothing was drafted. Try again tomorrow.',
  };
  // One plain sentence for an error answer, or for an outcome that did nothing. A message
  // that came with an unknown code can be a raw answer of some server, so it is not shown.
  // One without a code was written for this page.
  function explain({ message, ...result }) {
    const code = result.error || result.outcome;
    if (Object.hasOwn(SENTENCES, code)) return SENTENCES[code](result);
    return !code && message ? message : 'The server did not finish. Check this list in a minute, then try again.';
  }

  // What an undo did, for the owner to read.
  function describeUndo({ removed, restored, kept, published }, title) {
    const isNew = removed;
    return [
      isNew ? `"${title}" is out of your draft and back in Pending.` : `The changes to "${title}" are undone, and the item is back in Pending.`,
      !isNew && !restored.length && !kept.length ? 'Its project was not in your draft any more.' : '',
      kept.length ? `Not undone, because it was changed again after this approval: ${list(kept)}.` : '',
      published && isNew ? 'Visitors still see it until you publish. You cannot approve it again before that.' : '',
      published && !isNew ? 'Visitors still see the changes until you publish.' : '',
    ].filter(Boolean).join(' ');
  }

  const api = {
    LABELS, FIELDS, list, isBlank, isHttpLink, badLinks, createItemForm, badgeOf, changeLines, releaseAddress, draftFailedText, unsureText, draftAgainText, draftedText, updateRows, withTicks, approveBlocker, blockerOf, approveEach, countOtherChanges, explain, describeUndo,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.REVIEW_LOGIC = api;
})();
