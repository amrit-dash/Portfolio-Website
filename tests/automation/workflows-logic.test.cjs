const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../../public/admin/workflows-logic');
const { TEMPLATES, validateWorkflow } = require('../../functions/automation/workflow-schema');

const MINUTE = 60e3;
const at = (iso) => Date.parse(iso);
const NOW = at('2026-12-26T12:00:00Z');
const template = (i = 0, over = {}) => ({ ...structuredClone(TEMPLATES[i]), nextRunAt: null, leaseUntil: null, leaseId: null, lastRun: null, ...over });
const settle = () => new Promise((resolve) => { setImmediate(resolve); });

/* ---------- sign-in with a code ---------- */

// `polls` are answers in order; a function is called to get one.
function signIn({ start = {}, polls = [] } = {}) {
  const calls = [];
  let clock = 1000e3;
  let timers = [];
  const answers = [...polls];
  const flow = L.createSignIn({
    call: async (action, payload) => {
      calls.push({ action, payload, at: clock });
      if (action === 'githubConnectStart') return typeof start === 'function' ? start() : { id: 'one', userCode: 'AB-12', verificationUri: 'https://github.com/login/device', interval: 5, ...start };
      const answer = answers.length ? answers.shift() : { state: 'pending' };
      return typeof answer === 'function' ? answer() : answer;
    },
    now: () => clock,
    later: (run, ms) => { const timer = { run, due: clock + ms }; timers.push(timer); return timer; },
    cancel: (timer) => { timers = timers.filter((one) => one !== timer); },
  });
  const pass = async (seconds) => {
    for (let i = 0; i < seconds; i += 1) {
      clock += 1000;
      for (const timer of timers.filter(({ due }) => due <= clock)) {
        timers = timers.filter((one) => one !== timer);
        timer.run();
      }
      await settle();
    }
  };
  return { flow, calls, pass, polls: () => calls.filter(({ action }) => action === 'githubConnectPoll'), timers: () => timers };
}

test('the code is shown and asked about at the interval the server gives', async () => {
  const { flow, pass, polls } = signIn();
  await flow.start();
  assert.equal(flow.state, 'waiting');
  assert.equal(flow.userCode, 'AB-12');
  await pass(4);
  assert.equal(polls().length, 0);
  await pass(1);
  assert.equal(polls().length, 1);
  assert.deepEqual(polls()[0].payload, { id: 'one' });
  await pass(10);
  assert.equal(polls().length, 3);
});

test('a slower interval is obeyed from then on, and a faster one is not', async () => {
  const { flow, pass, polls } = signIn({ polls: [{ state: 'slow-down', interval: 12 }, { state: 'slow-down', interval: 1 }] });
  await flow.start();
  await pass(5);
  await pass(11);
  assert.equal(polls().length, 1);
  await pass(1);
  assert.equal(polls().length, 2);
  await pass(11);
  assert.equal(polls().length, 2);
  await pass(1);
  assert.equal(polls().length, 3);
});

test('there is never a second poll while one is unanswered, also after asking for a new code', async () => {
  let answer;
  const { flow, pass, polls } = signIn({ polls: [() => new Promise((resolve) => { answer = resolve; })] });
  await flow.start();
  await pass(60);
  assert.equal(polls().length, 1);
  await flow.start();
  await pass(60);
  assert.equal(polls().length, 1);
  answer({ state: 'denied' }); // about the code that was replaced
  await settle();
  assert.equal(flow.state, 'waiting');
  await pass(5);
  assert.equal(polls().length, 2);
});

test('two clicks on sign in ask for one code', async () => {
  const { flow, calls } = signIn();
  await Promise.all([flow.start(), flow.start()]);
  assert.equal(calls.length, 1);
});

test('stopping ends it, also with an answer under way', async () => {
  let answer;
  const { flow, pass, polls, timers } = signIn({ polls: [() => new Promise((resolve) => { answer = resolve; })] });
  await flow.start();
  await pass(5);
  flow.stop();
  answer({ state: 'pending' });
  await pass(60);
  assert.equal(polls().length, 1);
  assert.equal(timers().length, 0);
});

test('stopping while the code is being fetched starts no polling', async () => {
  let give;
  const { flow, pass, polls } = signIn({ start: () => new Promise((resolve) => { give = resolve; }) });
  const started = flow.start();
  flow.stop();
  give({ id: 'one', userCode: 'AB-12', verificationUri: '', interval: 5 });
  await started;
  await pass(30);
  assert.equal(polls().length, 0);
});

test('done, denied and expired end the polling', async () => {
  const account = { login: 'octo' };
  for (const answer of [{ state: 'done', account }, { state: 'denied' }, { state: 'expired' }]) {
    const { flow, pass, polls } = signIn({ polls: [answer] });
    await flow.start();
    await pass(60);
    assert.equal(flow.state, answer.state);
    assert.equal(polls().length, 1);
  }
});

test('the code ends by itself, after the time the server gives or 15 minutes', async () => {
  const short = signIn({ start: { expiresIn: 30 } });
  await short.flow.start();
  assert.equal(short.flow.msLeft(), 30e3);
  await short.pass(31);
  assert.equal(short.flow.state, 'expired');
  const count = short.polls().length;
  await short.pass(30);
  assert.equal(short.polls().length, count);
  const usual = signIn();
  await usual.flow.start();
  assert.equal(usual.flow.msLeft(), 15 * MINUTE);
  await short.flow.start(); // a new code in one step
  assert.equal(short.flow.state, 'waiting');
});

test('a lost connection keeps trying, and a refusal does not', async () => {
  const lost = signIn({ polls: [{ error: 'unreachable' }, { error: 'github-unavailable' }, { state: 'done', account: { login: 'octo' } }] });
  await lost.flow.start();
  await lost.pass(5);
  assert.equal(lost.flow.state, 'waiting');
  assert.equal(lost.flow.hasTrouble, true);
  await lost.pass(10);
  assert.equal(lost.flow.state, 'done');

  const refused = signIn({ polls: [{ error: 'github-auth', message: 'x' }] });
  await refused.flow.start();
  await refused.pass(60);
  assert.equal(refused.flow.state, 'failed');
  assert.equal(refused.polls().length, 1);
  assert.match(refused.flow.message, /public information/);
});

test('sign-in that is not set up is said plainly', async () => {
  const { flow, pass, polls } = signIn({ start: () => ({ error: 'github-not-configured' }) });
  await flow.start();
  await pass(30);
  assert.equal(flow.state, 'failed');
  assert.match(flow.message, /not set up/);
  assert.equal(polls().length, 0);
});

test('coming back to the page asks at once, but not before the interval is over', async () => {
  const { flow, pass, polls } = signIn();
  await flow.start();
  await pass(2);
  flow.poke();
  await settle();
  assert.equal(polls().length, 0);
  await pass(3);
  assert.equal(polls().length, 1);
});

test('the time left as minutes and seconds', () => {
  assert.deepEqual([15 * MINUTE, 61e3, 9.2e3, 0, -5].map(L.clock), ['15:00', '1:01', '0:10', '0:00', '0:00']);
});

test('a code used in the last seconds is still noticed, without asking sooner than the interval allows', async () => {
  const account = { login: 'octo' };
  const { flow, pass, polls } = signIn({ start: { expiresIn: 32 }, polls: [...Array(5).fill({ state: 'pending' }), { state: 'done', account }] });
  await flow.start();
  await pass(40);
  assert.equal(flow.state, 'done');
  const times = polls().map(({ at: asked }) => (asked - 1000e3) / 1000);
  assert.deepEqual(times, [5, 10, 15, 20, 25, 31]);
});

test('the last question also comes when the one before it was slow', async () => {
  let answer;
  const { flow, pass, polls } = signIn({ start: { expiresIn: 12 }, polls: [{ state: 'pending' }, () => new Promise((resolve) => { answer = resolve; })] });
  await flow.start();
  await pass(12);
  assert.equal(polls().length, 2);
  answer({ state: 'slow-down', interval: 8 });
  await settle();
  assert.equal(flow.state, 'expired', 'asked in the last second, so that was the last one');

  const early = signIn({ start: { expiresIn: 20, interval: 9 }, polls: [() => new Promise((resolve) => { answer = resolve; })] });
  await early.flow.start();
  await early.pass(21);
  assert.equal(early.flow.state, 'waiting');
  answer({ state: 'pending' });
  await settle();
  await early.pass(8);
  assert.equal(early.polls().length, 1);
  await early.pass(1);
  assert.deepEqual([early.polls().length, early.flow.state], [2, 'expired']);
});

test('a question that is never answered does not keep the code open', async () => {
  const { flow, pass, timers } = signIn({ start: { expiresIn: 30 }, polls: [() => new Promise(() => {})] });
  await flow.start();
  await pass(90);
  assert.equal(flow.state, 'expired');
  assert.equal(timers().length, 0);
});

test('an account connected although the answer was lost is found', () => {
  const one = (login, over = {}) => ({ id: login, login, kind: 'signed-in', status: 'ok', ...over });
  const found = (before, after) => L.connectedSince(before, after);
  assert.equal(found([], [one('octo')]), 'octo');
  assert.equal(found([one('bea'), one('octo', { status: 'reconnect' })], [one('bea'), one('octo')]), 'octo');
  assert.equal(found([one('octo', { kind: 'watched' })], [one('octo')]), 'octo');
  assert.equal(found([one('octo')], [one('octo'), one('bea', { kind: 'watched' })]), '');
  assert.equal(found([one('octo')], [one('octo', { status: 'reconnect' })]), '');
  for (const unknown of [undefined, null]) {
    assert.equal(found(unknown, [one('octo')]), '');
    assert.equal(found([], unknown), '');
  }
});

/* ---------- runs ---------- */

const run = (over = {}) => ({ id: 'r1', startedAt: NOW - MINUTE, finishedAt: null, ok: null, ...over });

test('a run is running, stopped early or finished', () => {
  const held = { leaseId: 'r1', leaseUntil: NOW + MINUTE };
  assert.equal(L.runState(run(), held, NOW), 'running');
  assert.equal(L.runState(run(), { leaseId: 'r1', leaseUntil: NOW }, NOW), 'crashed');
  assert.equal(L.runState(run({ finishedAt: NOW, ok: true }), held, NOW), 'ok');
  assert.equal(L.runState(run({ finishedAt: NOW, ok: false }), held, NOW), 'problem');
});

test('a run whose workflow has not caught up is not called crashed, an old one is', () => {
  const free = { leaseId: null, leaseUntil: null };
  assert.equal(L.runState(run(), free, NOW), 'running');
  assert.equal(L.runState(run({ startedAt: NOW - 16 * MINUTE }), free, NOW), 'crashed');
  assert.equal(L.runState(run({ startedAt: NOW - 16 * MINUTE }), { leaseId: 'r2', leaseUntil: NOW + 1 }, NOW), 'crashed');
});

test('what a workflow is doing', () => {
  const lastRun = { runId: 'r0', at: NOW, ok: true, summary: 'Nothing new.' };
  assert.equal(L.workflowState(template(), NOW), 'never');
  assert.equal(L.workflowState(template(0, { lastRun }), NOW), 'ok');
  assert.equal(L.workflowState(template(0, { lastRun: { ...lastRun, ok: false } }), NOW), 'problem');
  assert.equal(L.workflowState(template(0, { lastRun, leaseId: 'r1', leaseUntil: NOW + 1 }), NOW), 'running');
  assert.equal(L.workflowState(template(0, { lastRun, leaseId: 'r1', leaseUntil: NOW }), NOW), 'crashed');
});

/* ---------- schedule ---------- */

test('the schedule in words', () => {
  assert.equal(L.describeSchedule({ kind: 'daily', hour: 6, weekday: null }), 'Every day at 06:00');
  assert.equal(L.describeSchedule({ kind: 'weekly', hour: 18, weekday: 0 }), 'Every Sunday at 18:00');
  assert.equal(L.describeSchedule(undefined), 'No valid schedule');
});

test('times are those of India, whatever the browser uses', () => {
  const before = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    assert.equal(L.indiaTime(at('2026-12-27T00:30:00Z'), NOW), 'Sun 27 Dec, 06:00');
    assert.equal(L.indiaTime(at('2026-12-26T18:30:00Z'), NOW), 'Sun 27 Dec, 00:00');
    assert.equal(L.indiaTime(at('2027-01-01T00:30:00Z'), NOW), 'Fri 1 Jan 2027, 06:00');
  } finally {
    if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
  }
});

test('the next run in words', () => {
  assert.equal(L.describeNext(template(), NOW), 'Switched off');
  assert.equal(L.describeNext(template(0, { enabled: true, nextRunAt: at('2026-12-27T00:30:00Z') }), NOW), 'Next run: Sun 27 Dec, 06:00');
  assert.equal(L.describeNext(template(0, { enabled: true, nextRunAt: NOW - 1 }), NOW), 'Due now. It starts within an hour.');
});

test('switching on needs an account where the workflow looks at accounts', () => {
  assert.match(L.switchBlocker(template(0), []), /Connect a GitHub account/);
  assert.match(L.switchBlocker(template(0), undefined), /Checking/);
  assert.match(L.switchBlocker(template(0), null), /could not be loaded/);
  assert.equal(L.switchBlocker(template(0), [{ login: 'octo' }]), '');
  assert.equal(L.switchBlocker(template(1), []), '');
  assert.equal(L.switchBlocker(template(0, { enabled: true }), []), '', 'switching off always works');
});

/* ---------- the form ---------- */

const definition = ({ name, schedule, steps }) => ({ name, schedule, steps });

test('both templates survive the form unchanged', () => {
  for (const one of TEMPLATES) {
    const { workflow, problems } = L.workflowOf(L.formOf(one));
    assert.deepEqual(problems, {});
    assert.deepEqual(workflow, definition(one));
  }
});

test('typed settings become ones the server takes', () => {
  const form = L.formOf(template());
  form.name = '  Work repos ';
  Object.assign(form, { kind: 'weekly', weekday: 3, hour: 21 });
  Object.assign(form.steps[0].params, {
    accounts: ['octo', 'bea'], relationship: ['collaborator'], forks: true, nameContains: ' api ', topics: 'Web, web,  cli ,', pushedWithinDays: ' 30 ',
  });
  form.steps[2].params.maxCandidates = '3';
  form.steps[3].params.guidance = 'Short.\nPlain.';
  const { workflow, problems } = L.workflowOf(form);
  assert.deepEqual(problems, {});
  const checked = validateWorkflow(workflow);
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  assert.deepEqual(checked.workflow.schedule, { kind: 'weekly', hour: 21, weekday: 3 });
  assert.deepEqual(checked.workflow.steps[0].params, {
    accounts: ['octo', 'bea'], relationship: ['collaborator'], forks: true, archived: false, nameContains: 'api', topics: ['web', 'cli'], pushedWithinDays: 30,
  });
  assert.equal(checked.workflow.steps[2].params.maxCandidates, 3);
  assert.equal(checked.workflow.steps[3].params.guidance, 'Short.\nPlain.');
});

test('the switch is not part of a save', () => {
  assert.equal('enabled' in L.workflowOf(L.formOf(template(0, { enabled: true }))).workflow, false);
});

test('each wrong field gets its own sentence', () => {
  const wrong = (change) => { const form = L.formOf(template()); change(form); return Object.keys(L.workflowOf(form).problems); };
  const find = (over) => wrong((form) => Object.assign(form.steps[0].params, over));
  assert.deepEqual(wrong((form) => { form.name = ' '; }), ['name']);
  assert.deepEqual(wrong((form) => { form.name = 'x'.repeat(81); }), ['name']);
  assert.deepEqual(find({ accounts: [] }), ['0.accounts']);
  assert.deepEqual(find({ relationship: [] }), ['0.relationship']);
  assert.deepEqual(find({ nameContains: 'x'.repeat(101) }), ['0.nameContains']);
  assert.deepEqual(find({ topics: 'two words' }), ['0.topics']);
  for (const days of ['0', '3651', '1.5', 'x', '-1', '1e2']) assert.deepEqual(find({ pushedWithinDays: days }), ['0.pushedWithinDays'], days);
  assert.deepEqual(wrong((form) => { form.steps[3].params.guidance = 'x'.repeat(501); }), ['3.guidance']);
  for (const limit of ['0', '51', '', '2.5']) assert.deepEqual(wrong((form) => { form.steps[4].params.limit = limit; }), ['4.limit'], limit);
});

test('the limit of one run is typed, and a workflow saved without one gets 25', () => {
  const form = L.formOf(template());
  form.steps[4].params.limit = '50';
  assert.equal(validateWorkflow(L.workflowOf(form).workflow).workflow.steps[4].params.limit, 50);
  const old = template();
  old.steps[4].params = {};
  assert.equal(validateWorkflow(old).workflow.steps[4].params.limit, 25);
});

test('steps and settings this page does not know are kept', () => {
  const later = { ...template(), steps: [{ type: 'github.findRepos', params: { ...TEMPLATES[0].steps[0].params, stars: 5 } }, { type: 'new.step', params: { a: 1 } }] };
  assert.deepEqual(L.workflowOf(L.formOf(later)).workflow.steps, later.steps);
});

test('a stored workflow with missing parts still opens', () => {
  assert.doesNotThrow(() => L.workflowOf(L.formOf({})));
  assert.doesNotThrow(() => L.workflowOf(L.formOf({ name: 3, schedule: 'x', steps: [{ type: 'github.findRepos' }, null] })));
});

test('a change made elsewhere is taken over while nothing is typed', () => {
  const form = L.createWorkflowForm({ workflow: template() });
  form.receive(template(0, { name: 'Renamed' }));
  assert.equal(form.values.name, 'Renamed');
  assert.equal(form.isEdited, false);
  assert.equal(form.isChangedElsewhere, false);
});

test('typed edits stay, and the owner is told that the stored one changed', () => {
  const form = L.createWorkflowForm({ workflow: template() });
  form.edit({ name: 'Mine' });
  form.receive(template(0, { leaseUntil: NOW, lastRun: { runId: 'x' }, enabled: true }));
  assert.equal(form.isChangedElsewhere, false, 'a run or the switch is not a change to the settings');
  form.receive(template(0, { name: 'Theirs' }));
  assert.equal(form.values.name, 'Mine');
  assert.equal(form.isChangedElsewhere, true);
  form.dropEdits();
  assert.equal(form.values.name, 'Theirs');
  assert.equal(form.isEdited, false);
  assert.equal(form.isChangedElsewhere, false);
});

test('one step is edited without touching the others', () => {
  const form = L.createWorkflowForm({ workflow: template() });
  form.editStep(3, { guidance: 'Short' });
  assert.equal(form.values.steps[3].params.guidance, 'Short');
  assert.equal(form.isEdited, true);
  form.editStep(3, { guidance: '' });
  assert.equal(form.isEdited, false);
});

for (const echo of ['before', 'after']) {
  test(`saving is no change made elsewhere (stored version arrives ${echo} the answer)`, async () => {
    const form = L.createWorkflowForm({ workflow: template() });
    form.edit({ name: ' Mine ' });
    const saved = template(0, { name: 'Mine' });
    const result = await form.save(async (workflow) => {
      assert.equal(workflow.name, 'Mine');
      if (echo === 'before') form.receive(saved);
      return { id: 'x', workflow: definition(saved) };
    });
    assert.equal(result.ok, true);
    if (echo === 'after') { assert.equal(form.isChangedElsewhere, false); form.receive(saved); }
    assert.deepEqual([form.values.name, form.isEdited, form.isChangedElsewhere], ['Mine', false, false]);
  });
}

test('a failed save keeps the edits, and wrong fields are not sent', async () => {
  const form = L.createWorkflowForm({ workflow: template() });
  form.edit({ name: '' });
  let sent = 0;
  const wrong = await form.save(async () => { sent += 1; });
  assert.deepEqual([wrong.ok, sent], [false, 0]);
  form.edit({ name: 'Mine' });
  const failed = await form.save(async () => ({ error: 'unreachable' }));
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'unreachable');
  assert.deepEqual([form.values.name, form.isEdited], ['Mine', true]);
});

test('a save whose answer was lost is recognised when the stored version arrives', async () => {
  const form = L.createWorkflowForm({ workflow: template() });
  form.edit({ name: 'Mine' });
  await form.save(async () => ({ error: 'unreachable' }));
  form.receive(template(0, { name: 'Mine' }));
  assert.deepEqual([form.isEdited, form.isChangedElsewhere], [false, false]);
});

/* ---------- the open workflow and leaving it ---------- */

// A desk with the timers and the answers to saves in the hands of the test.
function deskOf(list = [template(0), template(1)]) {
  const sent = [];
  const created = [];
  const went = [];
  let timers = [];
  const desk = L.createWorkflowDesk({
    onCreated: (id) => created.push(id),
    later: (run, ms) => { const timer = { run, ms }; timers.push(timer); return timer; },
    cancel: (timer) => { timers = timers.filter((one) => one !== timer); },
  });
  if (list) desk.receive(list);
  return {
    desk, sent, created, went,
    to: (place) => () => went.push(place),
    save: () => desk.save((workflow, id) => new Promise((resolve) => { sent.push({ workflow, id, answer: async (result) => { resolve(result); await settle(); } }); })),
    runOut: async () => { const now = timers; timers = []; now.forEach(({ run: fire }) => fire()); await settle(); },
    timers: () => timers,
  };
}
const FIRST = TEMPLATES[0].id;
const saved = (name, over = {}) => ({ id: FIRST, workflow: definition(template(0, { name })), ...over });
const opened = (list) => { const all = deskOf(list); all.desk.open(FIRST); return all; };

test('nothing is asked without edits', () => {
  const { desk, went, to } = opened();
  assert.equal(desk.leave(to('overview')), false);
  assert.deepEqual([went, desk.asking], [['overview'], null]);
  desk.open(TEMPLATES[1].id);
  assert.equal(desk.current.id, TEMPLATES[1].id);
});

test('with edits the owner is asked, and each answer does what it says', () => {
  const { desk, went, to } = opened();
  desk.current.form.edit({ name: 'Mine' });
  assert.equal(desk.leave(to('a')), true);
  assert.ok(desk.asking);
  desk.keepEditing();
  assert.deepEqual([went, desk.asking, desk.current.form.values.name], [[], null, 'Mine']);
  desk.open(TEMPLATES[1].id);
  assert.equal(desk.current.id, FIRST);
  desk.dropAndLeave();
  assert.deepEqual([desk.current.id, desk.asking, desk.isEdited], [TEMPLATES[1].id, null, false]);
});

for (const failed of [null, undefined]) {
  test(`edits stay in reach while the list is ${failed === null ? 'not readable' : 'being loaded again'}`, () => {
    const { desk, went, to } = opened();
    desk.current.form.edit({ name: 'Mine' });
    desk.receive(failed);
    const { form, isGone, isListed, workflow } = desk.current;
    assert.deepEqual([form.values.name, isGone, isListed, workflow.name], ['Mine', false, false, template(0).name]);
    assert.equal(desk.leave(to('overview')), true);
    assert.ok(desk.asking);
    desk.dropAndLeave();
    assert.deepEqual(went, ['overview']);
  });
}

test('the list failing, being asked for again and coming back changes nothing in the form', () => {
  const { desk } = opened();
  desk.current.form.edit({ name: 'Mine' });
  for (const list of [null, undefined, [template(0), template(1)]]) desk.receive(list);
  assert.deepEqual([desk.current.isListed, desk.current.form.values.name, desk.current.form.isChangedElsewhere], [true, 'Mine', false]);
});

test('an unedited workflow stays open while the list cannot be read', () => {
  const { desk } = opened();
  desk.receive(null);
  assert.equal(desk.current.id, FIRST);
  assert.equal(desk.leave(() => {}), false);
});

test('a workflow deleted elsewhere closes, or stays with its edits until they end', async () => {
  const clean = opened();
  clean.desk.receive([template(1)]);
  assert.equal(clean.desk.current, null);

  const { desk } = opened();
  desk.current.form.edit({ name: 'Mine' });
  desk.receive([template(1)]);
  assert.deepEqual([desk.current.isGone, desk.current.form.values.name], [true, 'Mine']);
  desk.leave(() => {});
  desk.current.form.edit({ name: template(0).name });
  assert.deepEqual([desk.current, desk.asking], [null, null]);

  const again = opened();
  again.desk.current.form.edit({ name: 'Mine' });
  again.desk.receive([template(1)]);
  again.save();
  assert.equal(again.sent[0].id, null, 'saved as a new workflow');
  await again.sent[0].answer(saved('Mine', { id: 'fresh' }));
  assert.deepEqual([again.created, again.desk.current.id, again.desk.current.isGone], [['fresh'], 'fresh', false]);
});

test('a question about edits goes when the edits do, and does not come back', () => {
  const ways = [
    (desk) => desk.current.form.edit({ name: template(0).name }),
    (desk) => desk.current.form.dropEdits(),
    (desk) => desk.receive([template(0, { name: 'Mine' }), template(1)]), // the same was saved elsewhere
    (desk) => desk.close(FIRST),
  ];
  for (const end of ways) {
    const { desk, went, to } = opened();
    desk.current.form.edit({ name: 'Mine' });
    desk.leave(to('sign-out'));
    end(desk);
    assert.equal(desk.asking, null);
    if (desk.current) desk.current.form.edit({ name: 'Other' });
    assert.equal(desk.asking, null);
    desk.dropAndLeave();
    assert.deepEqual(went, []);
  }
});

test('leaving during a save that succeeds goes on afterwards', async () => {
  const { desk, went, to, save, sent } = opened();
  desk.current.form.edit({ name: 'Mine' });
  save();
  assert.equal(sent[0].id, FIRST);
  assert.equal(desk.leave(to('overview')), true);
  assert.ok(desk.asking);
  assert.deepEqual(went, []);
  await sent[0].answer(saved('Mine'));
  assert.deepEqual([went, desk.asking, desk.isEdited], [['overview'], null, false]);
});

test('keep editing during a save cancels the leaving, not the save', async () => {
  const { desk, went, to, save, sent } = opened();
  desk.current.form.edit({ name: 'Mine' });
  save();
  desk.leave(to('overview'));
  desk.keepEditing();
  await sent[0].answer(saved('Mine'));
  assert.deepEqual([went, desk.current.form.values.name, desk.current.outcome.ok], [[], 'Mine', true]);
});

test('leaving during a save that fails keeps the question and the edits', async () => {
  const { desk, went, to, save, sent } = opened();
  desk.current.form.edit({ name: 'Mine' });
  save();
  desk.leave(to('overview'));
  await sent[0].answer({ error: 'invalid-workflow' });
  assert.deepEqual([went, !!desk.asking, desk.isEdited, desk.current.outcome.error], [[], true, true, 'invalid-workflow']);
  save(); // from the question
  await sent[1].answer(saved('Mine'));
  assert.deepEqual(went, ['overview']);
});

test('edits typed during a save are kept, and nobody is taken away from them', async () => {
  const { desk, went, to, save, sent } = opened();
  desk.current.form.edit({ name: 'Mine' });
  save();
  desk.leave(to('overview'));
  desk.current.form.edit({ name: 'Mine and more' });
  await sent[0].answer(saved('Mine'));
  assert.deepEqual([went, !!desk.asking, desk.isEdited, desk.current.form.values.name, desk.current.form.isChangedElsewhere], [[], true, true, 'Mine and more', false]);
});

test('a save without an answer frees the form and follows the stored workflow', async () => {
  const { desk, went, to, save, sent, runOut, timers } = opened();
  desk.current.form.edit({ name: 'Mine' });
  save();
  desk.leave(to('overview'));
  assert.equal(timers().length, 1);
  await runOut();
  assert.deepEqual([desk.current.form.isSaving, desk.isEdited, desk.current.outcome.error, !!desk.asking], [false, true, 'unsure', true]);
  desk.current.form.edit({ name: 'Mine and more' });
  desk.receive([template(0, { name: 'Mine' }), template(1)]);
  assert.equal(desk.current.form.isChangedElsewhere, false, 'it is what was sent from here');
  desk.current.form.edit({ name: 'Mine' });
  assert.deepEqual([desk.isEdited, desk.asking, desk.current.outcome, went], [false, null, null, []]);
  await sent[0].answer(saved('Mine'));
  assert.deepEqual([went, desk.isEdited], [[], false]);
});

test('an answer after the time limit still counts, unless something was saved since', async () => {
  const late = opened();
  late.desk.current.form.edit({ name: 'Mine' });
  late.save();
  await late.runOut();
  await late.sent[0].answer({ error: 'invalid-workflow' });
  assert.equal(late.desk.current.outcome.error, 'invalid-workflow');

  const twice = opened();
  twice.desk.current.form.edit({ name: 'One' });
  twice.save();
  await twice.runOut();
  twice.desk.current.form.edit({ name: 'Two' });
  twice.save();
  await twice.sent[0].answer(saved('One'));
  assert.deepEqual([twice.desk.current.form.isSaving, twice.desk.current.form.values.name], [true, 'Two']);
  await twice.sent[1].answer(saved('Two'));
  assert.deepEqual([twice.desk.isEdited, twice.desk.current.form.values.name], [false, 'Two']);
});

test('an answered save leaves no time limit behind', async () => {
  const { desk, save, sent, timers } = opened();
  desk.current.form.edit({ name: 'Mine' });
  save();
  await sent[0].answer(saved('Mine'));
  assert.equal(timers().length, 0);
});

test('a copy becomes the stored workflow, whichever of answer and list comes first', async () => {
  for (const isListFirst of [true, false]) {
    const { desk, save, sent, created } = deskOf();
    desk.startCopy(template(0));
    assert.deepEqual([desk.current.isNew, desk.current.isGone], [true, false]);
    save();
    const list = [template(0), template(1), template(0, { id: 'fresh', name: 'Copy of New GitHub projects' })];
    if (isListFirst) desk.receive(list);
    await sent[0].answer({ id: 'fresh', workflow: definition(list[2]) });
    assert.deepEqual([created, desk.current.id, desk.current.isNew, desk.current.isGone, desk.current.isListed], [['fresh'], 'fresh', false, false, isListFirst]);
    desk.receive(list);
    assert.deepEqual([desk.current.isListed, desk.isEdited], [true, false]);
  }
});

test('an unsure creation says so until its answer comes', async () => {
  const { desk, save, sent, created, runOut } = deskOf();
  desk.startCopy(template(0));
  save();
  await runOut();
  assert.deepEqual([desk.current.isNew, desk.current.outcome.error], [true, 'unsure']);
  await sent[0].answer(saved('Copy of New GitHub projects', { id: 'fresh' }));
  assert.deepEqual([created, desk.current.id], [['fresh'], 'fresh']);
});

test('an answer for a workflow that is not open any more opens nothing', async () => {
  const { desk, save, sent } = deskOf();
  desk.startCopy(template(0));
  save();
  desk.open(null);
  await sent[0].answer(saved('x', { id: 'fresh' }));
  assert.equal(desk.current, null);
});

test('a page that is gone takes nobody anywhere', async () => {
  const { desk, save, sent, went, to } = opened();
  desk.current.form.edit({ name: 'Mine' });
  save();
  desk.leave(to('overview'));
  desk.stop();
  await sent[0].answer(saved('Mine'));
  assert.deepEqual(went, []);
});

test('a copy takes the steps and the schedule, and is not a saved workflow', () => {
  const copy = L.copyOf(template(0, { enabled: true, lastRun: { runId: 'x' } }));
  assert.deepEqual(Object.keys(copy).sort(), ['name', 'schedule', 'steps']);
  assert.equal(copy.name, 'Copy of New GitHub projects');
  assert.deepEqual(copy.steps, TEMPLATES[0].steps);
  assert.ok(L.copyOf({ ...template(), name: 'x'.repeat(80) }).name.length <= 80);
});

/* ---------- a pasted link ---------- */

test('where the answer to a pasted link leads', () => {
  const outcome = (result, facts) => L.linkOutcome(result, facts);
  assert.deepEqual(outcome({ outcome: 'created', itemId: 'i' }), { open: 'i', isNew: true });
  assert.deepEqual(outcome({ outcome: 'known', itemId: 'i' }, { itemStatus: 'pending' }), { open: 'i', isNew: false });
  assert.match(outcome({ outcome: 'known', itemId: 'i', inProgress: true }).text, /being drafted already/);
  assert.match(outcome({ outcome: 'rejected-before', itemId: 'i' }).ask, /rejected this repository/);
  for (const facts of [{ itemStatus: 'approved' }, {}]) {
    assert.match(outcome({ outcome: 'known', itemId: facts.itemStatus ? 'i' : null }, facts).ask, /not on it any more/);
  }
  assert.match(outcome({ outcome: 'known', itemId: 'i' }, { itemStatus: 'approved', isForced: true }).text, /Nothing was drafted/);
  assert.match(outcome({ outcome: 'known', itemId: 'i' }).text, /Nothing was drafted/, 'the item could not be read');
  const there = outcome({ outcome: 'already-project', projectId: 'p' }, { draftProjects: [{ id: 'p', title: 'Demo' }] });
  assert.match(there.text, /"Demo"/);
  assert.equal(there.projectId, 'p');
  const live = outcome({ outcome: 'already-project', projectId: 'p' }, { draftProjects: [] });
  assert.match(live.text, /still on your live site/);
  assert.equal(live.projectId, undefined);
  assert.match(outcome({ outcome: 'cap' }).text, /limit for AI calls/);
  assert.match(outcome({ error: 'github-not-found' }).text, /No repository can be read at that link/);
  assert.match(outcome({ error: 'unreachable' }).text, /Review/);
});

test('a pasted link can lead to an update that came from another repository', () => {
  const waiting = { kind: 'update', status: 'pending', repo: { fullName: 'octo/Quiz' }, current: { title: 'Quiz Maker' }, proposal: { title: 'Edited' } };
  const outcome = (url, item = waiting) => L.linkOutcome({ outcome: 'known', itemId: 'repo_1_0123456789ab_2' }, { itemStatus: item.status, item, url });
  assert.deepEqual(outcome('https://github.com/octo/quiz-app'), {
    open: 'repo_1_0123456789ab_2', isNew: false,
    note: 'Nothing was drafted. This repository probably belongs to "Quiz Maker", and an update of that project waits in Review. Decide on that one, then paste the link again.',
  });
  for (const url of ['https://github.com/octo/quiz', 'github.com/Octo/Quiz.git', 'https://www.github.com/octo/quiz/tree/main?x#y', 'http://github.com/octo/quiz/']) {
    assert.equal(outcome(url).note, undefined, url);
  }
  assert.equal(outcome('https://github.com/octo/renamed', { ...waiting, kind: 'new' }).note, undefined, 'its own item, under an earlier name');
  // The ID decides when both sides have it: a name can change, or go to another repository.
  const byId = (repoId, url, item) => L.linkOutcome({ outcome: 'known', itemId: 'i', repoId }, { itemStatus: 'pending', url, item });
  assert.equal(byId(1, 'https://github.com/octo/renamed', { ...waiting, repoId: 1 }).note, undefined, 'renamed');
  assert.match(byId(2, 'https://github.com/octo/quiz', { ...waiting, repoId: 1 }).note, /"Quiz Maker"/, 'the old name of another one');
});

/* ---------- messages ---------- */

test('messages are plain, and those with an unknown code are not shown', () => {
  assert.match(L.explain({ error: 'http-500', message: '<html>' }), /did not finish/);
  assert.match(L.explain({ error: 'github-not-found' }, 'watch'), /user or organisation/);
  assert.match(L.explain({ error: 'github-rate-limit', resetAt: '2026-12-26T12:00:00Z' }), /17:30 India time/);
  const codes = ['already-running', 'workflow-not-found', 'workflow-limit', 'workflow-is-template', 'invalid-workflow', 'invalid-request',
    'github-not-configured', 'github-auth', 'github-unavailable', 'github-rate-limit', 'github-not-found', 'not-signed-in', 'forbidden',
    'unreachable', 'unsure', 'internal', 'draft-missing', 'review-busy', 'cap'];
  for (const context of [undefined, 'watch', 'link', 'run', 'save', 'create']) {
    for (const error of codes) {
      const text = L.explain({ error }, context);
      assert.match(text, /^[A-Z].*\.$/, error);
      assert.doesNotMatch(text, /[a-z]-[a-z]+-|lease|ledger|payload|undefined/, error);
    }
  }
});

test('reasons of the server name the fields as the form does', () => {
  const { errors } = validateWorkflow({ name: 'x', schedule: { kind: 'daily', hour: 6 }, steps: [{ type: 'github.findRepos', params: { nameContains: 4 } }, ...TEMPLATES[0].steps.slice(1)] });
  assert.deepEqual(L.errorLines({ errors }), ['Find repositories on GitHub: Name contains must be text of at most 100 characters.']);
  assert.deepEqual(L.errorLines({}), []);
});

test('only names of repositories and accounts become GitHub links', () => {
  assert.equal(L.githubUrl('octo/demo.js'), 'https://github.com/octo/demo.js');
  assert.equal(L.githubUrl('octo'), 'https://github.com/octo');
  for (const bad of ['', null, 'javascript:alert(1)', 'a/b/c', '../x', 'a b', '//evil.example']) assert.equal(L.githubUrl(bad), '', String(bad));
});

test('a sign-in for private repositories says so to the server, and has messages of its own', async () => {
  const asked = [];
  const flow = L.createSignIn({ call: async (...args) => { asked.push(args); return { error: 'github-app-not-configured' }; } });
  await flow.start('private');
  assert.deepEqual(asked, [['githubConnectStart', { access: 'private' }]]);
  assert.match(flow.message, /Private access is not set up/);
  assert.match(L.explain({ error: 'github-auth' }, 'connectPrivate'), /only read permissions/);
  assert.equal(L.accountName('octo~private'), 'octo (private repositories)');
  assert.equal(L.accountName('octo'), 'octo');
});
