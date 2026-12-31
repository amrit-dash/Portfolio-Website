/* What the Workflows page works out without React or Firebase.
   Plain script: the browser gets window.WORKFLOWS_LOGIC, tests use require().
   Dates are milliseconds here; store.jsx turns Firestore dates into them. */
'use strict';

(function () {
  const { isSame } = typeof module !== 'undefined' && module.exports ? require('./draft-merge') : window.DRAFT_MERGE;

  /* ---------- times, always those of India ---------- */

  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const pad = (number) => String(number).padStart(2, '0');
  const hourText = (hour) => `${pad(hour)}:00`;

  const INDIA = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const indiaParts = (ms) => Object.fromEntries(INDIA.formatToParts(new Date(ms)).map(({ type, value }) => [type, value]));
  function indiaTime(ms, now) {
    const { weekday, day, month, year, hour, minute } = indiaParts(ms);
    return `${weekday} ${day} ${month}${year === indiaParts(now).year ? '' : ` ${year}`}, ${hour}:${minute}`;
  }

  // Whole seconds, rounded up, so 0:00 means over.
  function clock(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
  }

  /* ---------- messages ---------- */

  const COMMON = {
    'github-unavailable': () => 'GitHub did not answer, so nothing was changed. Try again in a few minutes.',
    'github-rate-limit': ({ resetAt }) => {
      const ms = Date.parse(resetAt);
      const { hour, minute } = Number.isNaN(ms) ? {} : indiaParts(ms);
      return `GitHub does not take more requests for now. Try again ${hour ? `after ${hour}:${minute} India time` : 'in an hour'}.`;
    },
    'github-not-found': () => 'GitHub does not show this. It may be private, renamed or deleted.',
    'github-auth': () => 'GitHub did not accept the saved sign-in. Sign in again under GitHub accounts, then try again.',
    'github-not-configured': () => 'GitHub sign-in is not set up for this site yet. You can still watch an account by name.',
    'github-app-not-configured': () => 'Private access is not set up for this site yet. It needs its own read-only GitHub App, and its client ID in the settings of the server.',
    'not-signed-in': () => 'You are signed out of this console. Sign in again, then try again.',
    forbidden: () => 'Your sign-in to this console was not accepted. Sign out, sign in as the owner, then try again.',
    unreachable: () => 'The server did not answer. Check your connection, then try again.',
    'already-running': () => 'This workflow is running now. Try again when it is done.',
    'workflow-not-found': () => 'This workflow does not exist any more.',
    'workflow-limit': () => 'You have the most workflows there can be. Delete one first.',
    'workflow-is-template': () => 'This ready-made workflow cannot be deleted. Switch it off instead.',
    'invalid-workflow': () => 'Some settings are missing or not allowed. Correct them, then save.',
    'draft-missing': () => 'There is no saved draft of your site. Reload this page to save one, then try again.',
    'review-busy': () => 'This repository is being drafted or changed right now. Wait a minute, then try again.',
    cap: () => 'Today\'s limit for AI calls is reached, so nothing was drafted. Try again tomorrow.',
  };
  const SPECIAL = {
    watch: { 'github-not-found': () => 'No GitHub user or organisation has that name.' },
    connect: {
      // Also said when GitHub does not tell what the sign-in may do.
      'github-auth': () => 'This sign-in was not saved, because it may allow more than reading public information. Remove the app in your GitHub settings, then sign in again.',
    },
    connectPrivate: {
      'github-auth': () => 'This sign-in was not saved, because the app may do more than read. Give it only read permissions on GitHub, then sign in again.',
    },
    link: {
      'github-not-found': () => 'No repository can be read at that link. Check it. A private one has to be picked under "Private repositories" above first.',
      unreachable: () => 'The connection was lost. The project may still arrive in Review, so look there in a few minutes before you try again.',
    },
    run: { unreachable: () => 'The server did not answer. Look at the last runs before you start it again.' },
    save: { unsure: () => 'The server did not answer, so it is not sure whether this was saved. If it was, this page notices it by itself. Otherwise save again.' },
    create: { unsure: () => 'The server did not answer, so it is not sure whether this was created. Look for it in the list before you save again.' },
  };
  SPECIAL.save.unreachable = SPECIAL.save.unsure;
  SPECIAL.create.unreachable = SPECIAL.create.unsure;
  // One plain sentence for an error answer. A message that came with an unknown code can be
  // a raw answer of some server, so it is not shown.
  function explain(result, context) {
    const said = [SPECIAL[context] || {}, COMMON].find((sentences) => Object.hasOwn(sentences, result.error));
    return said ? said[result.error](result) : 'The server did not finish. Look at this page again in a minute, then try again.';
  }

  const isUrlName = (name) => /^[a-z\d][\w-]*(\/[\w.-]+)?$/i.test(name) && !/\/\.{1,2}$/.test(name);
  // The page of an account or an `owner/name` repository, or '' for anything else.
  const githubUrl = (name) => (typeof name === 'string' && isUrlName(name) ? `https://github.com/${name}` : '');

  // The ID of an account, as a workflow stores it, in words.
  const accountName = (id) => id.replace(/~private$/, ' (private repositories)');

  /* ---------- sign-in with a code ---------- */

  const CODE_SECONDS = 900; // what GitHub gives, for a server that does not say it
  const LAST_MS = 1000; // how long before the end of the code the last question is put
  const GIVE_UP_MS = 30e3; // how long after the end a question may stay unanswered
  const STOPS = ['github-not-configured', 'github-app-not-configured', 'github-auth', 'not-signed-in', 'forbidden'];

  /* Fetches a code and asks the server whether it was entered on GitHub. The next question
     is put one interval after the last answer, so two never overlap. The last one is put
     just before the code ends, or later when the interval does not allow that.
     state: 'idle'|'starting'|'waiting'|'done'|'denied'|'expired'|'failed' */
  function createSignIn({ call, onChange = () => {}, now = () => Date.now(), later = (run, ms) => setTimeout(run, ms), cancel = (id) => clearTimeout(id) }) {
    let shown = { state: 'idle' };
    let round = 0; // answers about an earlier code are dropped
    let id = null;
    let interval = 0;
    let nextAt = 0;
    let expiresAt = 0;
    let isAsking = false;
    let context = 'connect';
    let timers = [];

    const clear = () => { timers.forEach(cancel); timers = []; };
    const show = (next) => { shown = next; onChange(); };
    const end = (next) => { clear(); show(next); };

    function schedule() {
      nextAt = now() + interval;
      const lastAt = expiresAt - LAST_MS;
      const askAt = nextAt + interval > lastAt ? Math.max(nextAt, lastAt) : nextAt;
      clear();
      timers = [later(ask, askAt - now()), later(() => end({ state: 'expired' }), Math.max(0, expiresAt + GIVE_UP_MS - now()))];
    }

    async function ask() {
      if (isAsking) { schedule(); return; } // about an earlier code
      const mine = round;
      const isLast = now() >= expiresAt - LAST_MS;
      isAsking = true;
      const result = await call('githubConnectPoll', { id });
      isAsking = false;
      if (mine !== round || (shown.state !== 'waiting' && result.state !== 'done')) return;
      if (result.state === 'done') end({ state: 'done', account: result.account });
      else if (result.state === 'denied' || result.state === 'expired') end({ state: result.state });
      else if (STOPS.includes(result.error)) end({ state: 'failed', message: explain(result, context) });
      else if (isLast) end({ state: 'expired' });
      else {
        interval = Math.max(interval, (Number(result.interval) || 0) * 1000);
        schedule();
        show({ ...shown, hasTrouble: !!result.error });
      }
    }

    return {
      get state() { return shown.state; },
      get userCode() { return shown.userCode; },
      get verificationUri() { return shown.verificationUri; },
      get account() { return shown.account; },
      get message() { return shown.message; },
      get hasTrouble() { return !!shown.hasTrouble; },
      msLeft: () => Math.max(0, expiresAt - now()),
      // `access` 'private' asks for the private repositories picked on GitHub.
      async start(access) {
        if (shown.state === 'starting') return;
        round += 1;
        const mine = round;
        clear();
        show({ state: 'starting' });
        const asked = now();
        context = access === 'private' ? 'connectPrivate' : 'connect';
        const result = await (access ? call('githubConnectStart', { access }) : call('githubConnectStart'));
        if (mine !== round) return;
        if (result.error) { show({ state: 'failed', message: explain(result, context) }); return; }
        id = result.id;
        interval = (Number(result.interval) || 5) * 1000;
        expiresAt = asked + (Number(result.expiresIn) || CODE_SECONDS) * 1000;
        schedule();
        show({ state: 'waiting', userCode: result.userCode, verificationUri: result.verificationUri });
      },
      // Browsers slow timers down in a tab that is not looked at. Call this when it is again.
      poke() {
        if (shown.state === 'waiting' && !isAsking && now() >= nextAt) ask();
      },
      stop() {
        round += 1;
        clear();
        shown = { state: 'idle' };
      },
    };
  }

  // The account that got a sign-in between two states of the list, or ''. For when the code
  // was used but the answer that said so was lost.
  function connectedSince(before, after) {
    if (!before || !after) return '';
    const signedIn = (accounts) => accounts.filter(({ kind, status }) => ['signed-in', 'private'].includes(kind) && status === 'ok');
    const earlier = signedIn(before).map(({ id }) => id);
    const found = signedIn(after).find(({ id }) => !earlier.includes(id));
    return found ? found.login : '';
  }

  /* ---------- runs ---------- */

  // As long as the server holds a workflow for one run. An unfinished run that is younger can
  // only be under way: the page may hear of a run and of its workflow at different moments.
  const HELD_MS = 15 * 60e3;

  // -> 'running'|'crashed'|'ok'|'problem'
  function runState(run, workflow, now) {
    if (run.finishedAt !== null) return run.ok ? 'ok' : 'problem';
    const until = workflow.leaseId === run.id ? workflow.leaseUntil : run.startedAt + HELD_MS;
    return until > now ? 'running' : 'crashed';
  }

  // -> as above, or 'never'. A run that ended takes its hold away, so one left over crashed.
  function workflowState({ leaseId, leaseUntil, lastRun }, now) {
    if (leaseUntil > now) return 'running';
    if (leaseId) return 'crashed';
    if (!lastRun) return 'never';
    return lastRun.ok ? 'ok' : 'problem';
  }

  /* ---------- schedule and switch ---------- */

  function describeSchedule(schedule) {
    const { kind, hour, weekday } = schedule || {};
    if (!Number.isInteger(hour)) return 'No valid schedule';
    if (kind === 'daily') return `Every day at ${hourText(hour)}`;
    return kind === 'weekly' && WEEKDAYS[weekday] ? `Every ${WEEKDAYS[weekday]} at ${hourText(hour)}` : 'No valid schedule';
  }

  function describeNext({ enabled, nextRunAt }, now) {
    if (!enabled) return 'Switched off';
    if (!nextRunAt) return 'No next run planned';
    return nextRunAt <= now ? 'Due now. It starts within an hour.' : `Next run: ${indiaTime(nextRunAt, now)}`;
  }

  const stepsOf = ({ steps }) => (Array.isArray(steps) ? steps : []).map((step) => step || {});

  // Why the workflow cannot be switched on, or ''. `accounts` as from Store.listenGithubAccounts.
  function switchBlocker(workflow, accounts) {
    if (workflow.enabled || !stepsOf(workflow).some(({ type }) => type === 'github.findRepos')) return '';
    if (accounts === undefined) return 'Checking your GitHub accounts…';
    if (accounts === null) return 'Your GitHub accounts could not be loaded, so this cannot be switched on now.';
    return accounts.length ? '' : 'Connect a GitHub account first. Without one there is nothing to look at.';
  }

  /* ---------- the form of one workflow ---------- */

  // The limits are those of functions/automation/workflow-schema.js, which has the last word.
  const MAX = { name: 80, nameContains: 100, topics: 50, days: 3650, perRun: 50, images: 8, guidance: 500 };
  const RELATIONSHIPS = [
    { value: 'owner', label: 'Repositories you own' },
    { value: 'collaborator', label: 'Repositories you collaborate on' },
    { value: 'organization_member', label: 'Repositories of your organisations that have commits by you' },
  ];
  const STEPS = {
    'github.findRepos': { title: 'Find repositories on GitHub', text: 'Looks for repositories in your GitHub accounts: public ones, and the private ones you picked.' },
    'github.findProjectChanges': { title: 'Find changes to your projects', text: 'Checks the repositories of projects on your site for a new description, website or release.' },
    'filter.known': { title: 'Skip what is known', text: 'Leaves out what is on your site, or was in Review before.' },
    'images.collect': { title: 'Collect images', text: 'Takes pictures from the repository.' },
    'ai.draftProject': { title: 'Write the project text', text: 'The AI writes a first version from the repository.' },
    'review.submit': { title: 'Send to Review', text: 'Nothing gets on your site before you approve it.' },
  };
  const SETTING_LABELS = {
    accounts: 'GitHub accounts', relationship: 'Which repositories', forks: 'Include forks', archived: 'Include archived',
    nameContains: 'Name contains', topics: 'Topics', pushedWithinDays: 'Changed in the last (days)',
    maxCandidates: 'Most images per repository', guidance: 'Writing guidance', limit: 'Most per run',
  };

  // Settings as the form holds them. `out` gives the stored value, or undefined when `check`
  // (which gives a sentence or '') would complain.
  const splitTopics = (text) => [...new Set(text.split(',').map((topic) => topic.trim().toLowerCase()).filter(Boolean))];
  const asText = (value) => (typeof value === 'string' ? value : '');
  const same = (value) => value;
  const isWhole = (text, max) => /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= max;
  const atMost = (max) => (value) => (value.trim().length > max ? `Use at most ${max} characters.` : '');
  const SETTINGS = {
    accounts: { in: (value) => (Array.isArray(value) ? value : 'all'), out: same, check: (value) => (value.length ? '' : 'Choose at least one account.') },
    relationship: {
      in: (value) => (Array.isArray(value) ? value : RELATIONSHIPS.map((one) => one.value)),
      out: (value) => RELATIONSHIPS.map((one) => one.value).filter((one) => value.includes(one)),
      check: (value) => (value.length ? '' : 'Choose at least one.'),
    },
    forks: { in: (value) => value === true, out: same },
    archived: { in: (value) => value === true, out: same },
    nameContains: { in: asText, out: (value) => value.trim(), check: atMost(MAX.nameContains) },
    topics: {
      in: (value) => (Array.isArray(value) ? value.join(', ') : ''),
      out: splitTopics,
      check: (value) => {
        const topics = splitTopics(value);
        if (topics.length > MAX.topics) return `Use at most ${MAX.topics} topics.`;
        return topics.every((topic) => /^[a-z\d][a-z\d-]{0,49}$/.test(topic)) ? '' : 'Topics have only letters, numbers and hyphens. Put a comma between two.';
      },
    },
    pushedWithinDays: {
      in: (value) => (Number.isInteger(value) ? String(value) : ''),
      out: (value) => (value.trim() ? Number(value) : null),
      check: (value) => (!value.trim() || isWhole(value.trim(), MAX.days) ? '' : `Use a whole number from 1 to ${MAX.days}, or leave it empty.`),
    },
    maxCandidates: { in: (value) => String(Number.isInteger(value) ? value : MAX.images), out: Number },
    guidance: { in: asText, out: (value) => value.trim(), check: atMost(MAX.guidance) },
    limit: {
      in: (value) => String(Number.isInteger(value) ? value : 25),
      out: Number,
      check: (value) => (isWhole(value.trim(), MAX.perRun) ? '' : `Use a whole number from 1 to ${MAX.perRun}.`),
    },
  };
  const SETTINGS_OF = {
    'github.findRepos': ['accounts', 'relationship', 'forks', 'archived', 'nameContains', 'topics', 'pushedWithinDays'],
    'images.collect': ['maxCandidates'],
    'ai.draftProject': ['guidance'],
    'review.submit': ['limit'],
  };
  const settingsOf = (type) => (Object.hasOwn(SETTINGS_OF, type) ? SETTINGS_OF[type] : []);
  const mapSettings = ({ type, params }, change) => ({
    type, params: { ...params, ...Object.fromEntries(settingsOf(type).map((name) => [name, change(SETTINGS[name], (params || {})[name], name)])) },
  });

  // Steps and settings this page does not know go through unchanged.
  function formOf(workflow) {
    const { kind, hour, weekday } = workflow.schedule || {};
    return {
      name: asText(workflow.name),
      kind: kind === 'weekly' ? 'weekly' : 'daily',
      hour: Number.isInteger(hour) ? hour : 6,
      weekday: Number.isInteger(weekday) ? weekday : 1,
      steps: stepsOf(workflow).map((step) => mapSettings(step, (setting, value) => setting.in(value))),
    };
  }

  // -> { workflow, problems }: what to save, and a sentence per wrong field, by 'name' or
  // '<step index>.<setting>'. The switch is left out, so saving does not touch it.
  function workflowOf(form) {
    const problems = {};
    const name = form.name.trim();
    if (!name) problems.name = 'Give the workflow a name.';
    else if (name.length > MAX.name) problems.name = `Use at most ${MAX.name} characters.`;
    const steps = form.steps.map((step, i) => mapSettings(step, (setting, value, key) => {
      const problem = setting.check ? setting.check(value) : '';
      if (problem) problems[`${i}.${key}`] = problem;
      return setting.out(value);
    }));
    const { kind, hour, weekday } = form;
    return { workflow: { name, schedule: { kind, hour, weekday: kind === 'weekly' ? weekday : null }, steps }, problems };
  }

  const copyOf = ({ name, schedule, steps }) => ({ name: `Copy of ${name}`.slice(0, MAX.name).trim(), schedule, steps });

  const SAVE_MS = 30e3; // how long a save may keep the form closed

  /* Holds what the owner types into one workflow. `base` is the stored version the typing
     started from, `seen` the one the listener reported last. */
  function createWorkflowForm({ workflow, onChange = () => {}, later = (run, ms) => setTimeout(run, ms), cancel = (id) => clearTimeout(id) }) {
    let base = formOf(workflow);
    let typed = base;
    let seen = base;
    let isSaving = false;
    let sent = null; // the last save while its fate is open: { typed, version, heard }
    const isEdited = () => !isSame(typed, base);
    const take = (version) => { base = version; typed = version; };

    // An answer to `save`, maybe after the time limit.
    function settle(save, result) {
      const isTouched = isEdited() && !isSame(typed, save.typed);
      isSaving = false;
      if (result.error === 'unreachable') return; // the listener may still tell
      sent = null;
      if (result.error) return;
      base = formOf(result.workflow);
      // Our own version may still be on its way from the listener.
      if (!save.heard.some((version) => isSame(version, base))) seen = base;
      if (!isTouched) take(seen);
    }

    return {
      get values() { return typed; },
      get isEdited() { return isEdited(); },
      get isSaving() { return isSaving; },
      // Whether it is open if the last save arrived.
      get isUnsure() { return !!sent && !isSaving; },
      get isChangedElsewhere() { return !isSaving && !isSame(seen, base); },
      get problems() { return workflowOf(typed).problems; },
      edit(changes) { typed = { ...typed, ...changes }; onChange(); },
      editStep(at, changes) {
        this.edit({ steps: typed.steps.map((step, i) => (i === at ? { ...step, params: { ...step.params, ...changes } } : step)) });
      },
      // The workflow as the listener reports it. Typed edits are never replaced.
      receive(next) {
        seen = formOf(next);
        if (sent) sent.heard.push(seen);
        if (!isSaving) {
          const isOurs = !!sent && isSame(seen, sent.version);
          if (isOurs) sent = null;
          if (!isEdited() || isSame(typed, seen)) take(seen);
          else if (isOurs) base = seen;
        }
        onChange();
      },
      dropEdits() { take(seen); onChange(); },
      // `send(workflow)` saves it. -> { ok: true, ...answer } or { ok: false, ...answer }, with
      // the error 'unsure' at the time limit. `onAnswer(answer, isLate)` hears every answer
      // that still matters, also one after the limit.
      save(send, onAnswer = () => {}) {
        const { workflow: ready, problems } = workflowOf(typed);
        if (isSaving || Object.keys(problems).length) return Promise.resolve({ ok: false, problems });
        const save = { typed, version: formOf(ready), heard: [] };
        sent = save;
        isSaving = true;
        onChange();
        return new Promise((resolve) => {
          let isLate = false;
          const tell = (result) => {
            const answer = { ...result, ok: !result.error };
            onAnswer(answer, isLate);
            onChange();
            resolve(answer);
          };
          const limit = later(() => { isSaving = false; tell({ error: 'unsure' }); isLate = true; }, SAVE_MS);
          send(ready).then((result) => {
            cancel(limit);
            // Late, and saved again or recognised from the listener since.
            if (sent !== save) return;
            settle(save, result);
            tell(result);
          });
        });
      },
    };
  }

  /* ---------- the open workflow ---------- */

  /* Which workflow is open, and what happens to its edits. As long as there are any, they
     stay in reach and nothing else happens before the owner was asked, whatever becomes of
     the list. `onCreated(id)`: a copy was stored. */
  function createWorkflowDesk({ onChange = () => {}, onCreated = () => {}, ...timers }) {
    let list; // undefined while loading, null when it cannot be read
    let count = 0;
    // The open one: { id, workflow, form, isNew, isAwaited, outcome }. `workflow` is as stored
    // last, or the copy. `isAwaited`: created, but not in the list yet. `outcome`: of the last save.
    let opened = null;
    let asking = null; // { then, key }: waits for the owner's word on the edits
    const isEdited = () => !!opened && opened.form.isEdited;
    const listed = (id) => (list || []).find((one) => one.id === id);
    const isGone = () => !!opened && !opened.isNew && !opened.isAwaited && !!list && !listed(opened.id);

    function tidy() {
      if (isGone() && !isEdited() && !opened.form.isSaving) opened = null;
      if (!isEdited()) asking = null;
      if (opened && opened.outcome) {
        const { ok, error } = opened.outcome;
        const wasOpen = error === 'unsure' || error === 'unreachable';
        if (wasOpen && !opened.outcome.isCreating && !opened.form.isUnsure) opened.outcome = { ok: true };
        if ((ok || opened.outcome.ok) && isEdited()) opened.outcome = null;
      }
      onChange();
    }

    function show(id, workflow, isNew) {
      const mine = { id, workflow, isNew, isAwaited: false, outcome: null };
      mine.form = createWorkflowForm({ workflow, onChange: () => { if (opened === mine) tidy(); }, ...timers });
      opened = mine;
    }

    // Does `then` now, or asks first. -> whether the owner is asked
    function leave(then) {
      if (!isEdited()) { then(); return false; }
      count += 1;
      asking = { then, key: count };
      onChange();
      return true;
    }

    return {
      get workflows() { return list; },
      get isEdited() { return isEdited(); },
      get asking() { return asking; },
      get current() {
        if (!opened) return null;
        const { id, workflow, form, isNew, outcome } = opened;
        return { id, workflow, form, isNew, outcome, isGone: isGone(), isListed: !isNew && !!listed(id) };
      },
      // The list as the listener reports it.
      receive(workflows) {
        list = workflows;
        const stored = opened && !opened.isNew && listed(opened.id);
        if (stored) {
          Object.assign(opened, { workflow: stored, isAwaited: false });
          opened.form.receive(stored);
        } else tidy();
      },
      leave,
      open(id) {
        return leave(() => {
          const workflow = listed(id);
          if (workflow) show(id, workflow, false); else opened = null;
          tidy();
        });
      },
      startCopy(source) {
        return leave(() => {
          count += 1;
          show('new-' + count, copyOf(source), true);
          tidy();
        });
      },
      // Without asking, for a workflow that is deleted.
      close(id) {
        if (opened && opened.id === id) opened = null;
        tidy();
      },
      keepEditing() { asking = null; onChange(); },
      dropAndLeave() {
        if (!asking) return;
        const { then } = asking;
        asking = null;
        opened.form.dropEdits();
        then();
      },
      // `send(workflow, id)` saves it, under a new ID when `id` is null. When the owner wanted
      // to leave, that happens after a save that worked.
      async save(send) {
        const mine = opened;
        const isCreating = mine.isNew || isGone();
        mine.outcome = null;
        await mine.form.save((workflow) => send(workflow, isCreating ? null : mine.id), (answer, isLate) => {
          if (opened !== mine) return;
          // What was said at the time limit stays true.
          if (!(isLate && answer.error === 'unreachable')) mine.outcome = { ...answer, isCreating };
          if (!answer.ok) return;
          if (isCreating) {
            Object.assign(mine, { id: answer.id, workflow: { ...answer.workflow, id: answer.id }, isNew: false, isAwaited: !listed(answer.id) });
            onCreated(answer.id);
          }
          if (!asking || mine.form.isEdited) return;
          const { then } = asking;
          asking = null;
          if (!isLate) then();
        });
      },
      // The page is not shown any more.
      stop() { asking = null; opened = null; },
    };
  }

  // The reasons the server gives for refusing a workflow, with the names used in the form.
  function errorLines({ errors }) {
    return (Array.isArray(errors) ? errors : []).map((line) => {
      const [, type, setting, rest] = /^Step \d+ \(([\w.]+)\): "?(\w+)"? (.*)$/.exec(line) || [];
      if (Object.hasOwn(STEPS, type) && Object.hasOwn(SETTING_LABELS, setting)) return `${STEPS[type].title}: ${SETTING_LABELS[setting]} ${rest}`;
      return Object.keys(STEPS).reduce((text, one) => text.replaceAll(one, `"${STEPS[one].title}"`), String(line));
    });
  }

  /* ---------- a pasted link ---------- */

  // "owner/name" in lower case, or ''.
  const repoNameIn = (url) => {
    const [, name = ''] = /github\.com\/([^/\s]+\/[^/\s?#]+)/i.exec(url || '') || [];
    return name.replace(/\.git$/i, '').toLowerCase();
  };

  // What to do with the answer of draftFromLink:
  //   { open, isNew, note? }: that item of Review, where `note` has to be read first; { ask }: whether to draft it all the same;
  //   { text, projectId? }: a sentence, with the project in the draft it is about.
  // `item` is what the answer names, `itemStatus` its status, `url` the pasted link. `isForced`: it was asked before.
  function linkOutcome(result, { itemStatus, item, url, isForced = false, draftProjects = [] } = {}) {
    const { outcome, itemId, projectId, repoId, inProgress } = result;
    if (result.error) return { text: explain(result, 'link') };
    if (outcome === 'created') return { open: itemId, isNew: true };
    if (outcome === 'cap') return { text: explain({ error: 'cap' }) };
    if (outcome === 'already-project') {
      const project = draftProjects.find((one) => one && one.id === projectId);
      return project
        ? { text: `This repository is on your site already, as "${project.title || projectId}".`, projectId }
        : { text: 'The project of this repository is out of your draft but still on your live site. Publish your draft first, then paste the link again.' };
    }
    if (inProgress) return { text: 'This repository is being drafted already. Look in Review in a minute.' };
    if (outcome === 'known' && itemStatus === 'pending') {
      // A repository keeps its ID when it is renamed.
      const isOther = item && (repoId && item.repoId ? repoId !== item.repoId : repoNameIn(url) !== item.repo.fullName.toLowerCase());
      const title = isOther && item.kind === 'update' && (item.current || item.proposal).title;
      return {
        open: itemId, isNew: false,
        ...(title ? { note: `Nothing was drafted. This repository probably belongs to "${title}", and an update of that project waits in Review. Decide on that one, then paste the link again.` } : {}),
      };
    }
    // An item that could not be read may be any of these.
    const isUnclear = outcome === 'known' && itemId && !itemStatus;
    if (isForced || isUnclear) return { text: 'Nothing was drafted, because this repository is in Review or on your site already.' };
    if (outcome === 'rejected-before') return { ask: 'You rejected this repository before.' };
    if (outcome === 'known') return { ask: 'This repository was on your site or approved before, and is not on it any more.' };
    return { text: explain({}, 'link') };
  }

  const api = {
    WEEKDAYS, RELATIONSHIPS, STEPS, SETTING_LABELS, MAX, hourText, indiaTime, clock, explain, errorLines, githubUrl, accountName,
    createSignIn, connectedSince, runState, workflowState, describeSchedule, describeNext, switchBlocker,
    formOf, workflowOf, copyOf, createWorkflowForm, createWorkflowDesk, linkOutcome,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.WORKFLOWS_LOGIC = api;
})();
