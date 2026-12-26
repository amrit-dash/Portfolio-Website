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
  assert.match(outcome({ error: 'github-not-found' }).text, /no public repository/);
  assert.match(outcome({ error: 'unreachable' }).text, /Review/);
});

/* ---------- messages ---------- */

test('messages are plain, and those with an unknown code are not shown', () => {
  assert.match(L.explain({ error: 'http-500', message: '<html>' }), /did not finish/);
  assert.match(L.explain({ error: 'github-not-found' }, 'watch'), /user or organisation/);
  assert.match(L.explain({ error: 'github-rate-limit', resetAt: '2026-12-26T12:00:00Z' }), /17:30 India time/);
  const codes = ['already-running', 'workflow-not-found', 'workflow-limit', 'workflow-is-template', 'invalid-workflow', 'invalid-request',
    'github-not-configured', 'github-auth', 'github-unavailable', 'github-rate-limit', 'github-not-found', 'not-signed-in', 'forbidden',
    'unreachable', 'internal', 'draft-missing', 'review-busy', 'cap'];
  for (const context of [undefined, 'watch', 'link', 'run']) {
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
