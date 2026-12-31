const { test } = require('node:test');
const assert = require('node:assert/strict');
const { STEP_TYPES, TEMPLATES, validateWorkflow, nextRunAt } = require('../../functions/automation/workflow-schema');

const RELATIONSHIPS = ['owner', 'collaborator', 'organization_member'];
const REPO_DEFAULTS = {
  accounts: 'all', relationship: RELATIONSHIPS, forks: false, archived: false, nameContains: '', topics: [], pushedWithinDays: null,
};

const steps = ({ find = {}, images = {}, draft = {} } = {}) => [
  { type: 'github.findRepos', params: find },
  { type: 'filter.known' },
  { type: 'images.collect', params: images },
  { type: 'ai.draftProject', params: draft },
  { type: 'review.submit' },
];
const input = (over = {}) => ({ name: 'Mine', schedule: { kind: 'daily', hour: 6 }, steps: steps(), ...over });
const ofTypes = (...types) => input({ steps: types.map((type) => ({ type })) });

function valid(value) {
  const result = validateWorkflow(value);
  assert.deepEqual(result.errors, undefined);
  assert.equal(result.ok, true);
  return result.workflow;
}
function errorsOf(value) {
  const result = validateWorkflow(value);
  assert.equal(result.ok, false);
  assert.equal(result.workflow, undefined);
  assert.ok(result.errors.length > 0 && result.errors.every((e) => typeof e === 'string'));
  return result.errors;
}
const findParams = (find) => valid(input({ steps: steps({ find }) })).steps[0].params;
const findErrors = (find) => errorsOf(input({ steps: steps({ find }) }));

/* ---------- next run ---------- */

const next = (schedule, after) => nextRunAt(schedule, new Date(after)).toISOString();

test('daily: later today, or tomorrow once the hour has come', () => {
  // 06:00 IST is 00:30 UTC
  assert.equal(next({ kind: 'daily', hour: 6 }, '2026-12-26T00:29:00Z'), '2026-12-26T00:30:00.000Z');
  assert.equal(next({ kind: 'daily', hour: 6 }, '2026-12-26T00:30:00Z'), '2026-12-27T00:30:00.000Z');
});

test('daily: hours whose UTC date differs from the date in India', () => {
  // 00:00 IST is 18:30 UTC the day before; 23:00 IST is 17:30 UTC
  assert.equal(next({ kind: 'daily', hour: 0 }, '2026-12-31T18:29:59.999Z'), '2026-12-31T18:30:00.000Z');
  assert.equal(next({ kind: 'daily', hour: 0 }, '2026-12-31T18:30:00Z'), '2027-01-01T18:30:00.000Z');
  assert.equal(next({ kind: 'daily', hour: 23 }, '2026-12-31T20:00:00Z'), '2027-01-01T17:30:00.000Z');
});

test('weekly: the weekday is the one in India', () => {
  // Monday 06:00 IST, asked on Saturday
  assert.equal(next({ kind: 'weekly', hour: 6, weekday: 1 }, '2026-12-26T12:00:00Z'), '2026-12-28T00:30:00.000Z');
  assert.equal(next({ kind: 'weekly', hour: 6, weekday: 1 }, '2026-12-28T00:30:00Z'), '2027-01-04T00:30:00.000Z');
  // Monday 02:00 IST is still Sunday in UTC
  assert.equal(next({ kind: 'weekly', hour: 2, weekday: 1 }, '2026-12-27T20:00:00Z'), '2026-12-27T20:30:00.000Z');
  // Sunday, asked later on Sunday
  assert.equal(next({ kind: 'weekly', hour: 6, weekday: 0 }, '2026-12-27T01:00:00Z'), '2027-01-03T00:30:00.000Z');
});

test('the next run is always later, at most one period away, and leaves the given date alone', () => {
  const after = new Date('2026-02-27T03:17:11Z');
  for (let hour = 0; hour < 24; hour += 1) {
    for (let weekday = 0; weekday < 7; weekday += 1) {
      const at = nextRunAt({ kind: 'weekly', hour, weekday }, after);
      const wait = at - after;
      assert.ok(wait > 0 && wait <= 7 * 864e5);
      const india = new Date(at.getTime() + 5.5 * 3600e3);
      assert.deepEqual([india.getUTCDay(), india.getUTCHours(), india.getUTCMinutes()], [weekday, hour, 0]);
    }
    assert.ok(nextRunAt({ kind: 'daily', hour, weekday: null }, after) - after <= 864e5);
  }
  assert.equal(after.toISOString(), '2026-02-27T03:17:11.000Z');
});

test('a bad schedule or date throws instead of giving an invalid date', () => {
  const now = new Date('2026-12-26T00:00:00Z');
  for (const schedule of [null, undefined, {}, { kind: 'hourly', hour: 1 }, { kind: 'daily', hour: 24 }, { kind: 'weekly', hour: 1 }]) {
    assert.throws(() => nextRunAt(schedule, now), RangeError);
  }
  assert.throws(() => nextRunAt({ kind: 'daily', hour: 1 }, new Date('nonsense')), RangeError);
  assert.throws(() => nextRunAt({ kind: 'daily', hour: 1 }), RangeError);
});

/* ---------- a valid workflow ---------- */

test('defaults are filled in', () => {
  assert.deepEqual(valid(input()), {
    name: 'Mine',
    enabled: false,
    schedule: { kind: 'daily', hour: 6, weekday: null },
    steps: [
      { type: 'github.findRepos', params: REPO_DEFAULTS },
      { type: 'filter.known', params: {} },
      { type: 'images.collect', params: { maxCandidates: 8 } },
      { type: 'ai.draftProject', params: { guidance: '' } },
      { type: 'review.submit', params: { limit: 25 } },
    ],
  });
});

test('given settings are kept, and checking the result again changes nothing', () => {
  const workflow = valid(input({
    name: '  Tools  ',
    enabled: true,
    schedule: { kind: 'weekly', hour: 23, weekday: 0 },
    steps: steps({
      find: {
        accounts: ['Amrit-Dash', 'some_org', 'amrit-dash'], relationship: ['collaborator', 'owner', 'owner'],
        forks: true, archived: true, nameContains: ' tool ', topics: ['Portfolio', 'portfolio', 'web-app'], pushedWithinDays: 30,
      },
      images: { maxCandidates: 1 },
      draft: { guidance: ' Keep it short. ' },
    }),
  }));
  assert.equal(workflow.name, 'Tools');
  assert.equal(workflow.enabled, true);
  assert.deepEqual(workflow.schedule, { kind: 'weekly', hour: 23, weekday: 0 });
  assert.deepEqual(workflow.steps[0].params, {
    accounts: ['amrit-dash', 'some_org'], relationship: ['owner', 'collaborator'],
    forks: true, archived: true, nameContains: 'tool', topics: ['portfolio', 'web-app'], pushedWithinDays: 30,
  });
  assert.deepEqual(workflow.steps[2].params, { maxCandidates: 1 });
  assert.deepEqual(workflow.steps[3].params, { guidance: 'Keep it short.' });
  assert.deepEqual(valid(workflow), workflow);
});

test('stored fields and unknown fields are left out, and the input is not changed', () => {
  const given = input({
    id: 'x', createdBy: 'system', nextRunAt: 'soon', leaseUntil: 1, lastRun: {}, extra: 1,
    schedule: { kind: 'daily', hour: 6, weekday: 99, extra: 1 },
  });
  const copy = structuredClone(given);
  const workflow = valid(given);
  assert.deepEqual(Object.keys(workflow), ['name', 'enabled', 'schedule', 'steps']);
  assert.deepEqual(workflow.schedule, { kind: 'daily', hour: 6, weekday: null });
  assert.deepEqual(given, copy);
});

test('results do not share defaults', () => {
  const first = valid(input());
  first.steps[0].params.relationship.push('x');
  first.steps[0].params.topics.push('x');
  first.steps[1].params.x = 1;
  assert.deepEqual(valid(input()).steps[0].params, REPO_DEFAULTS);
  assert.deepEqual(valid(input()).steps[1].params, {});
});

/* ---------- name, switch, schedule ---------- */

test('the name is required and at most 80 characters after trimming', () => {
  assert.equal(valid(input({ name: ` ${'a'.repeat(80)} ` })).name.length, 80);
  for (const name of [undefined, null, '', '   ', 7, {}, 'a'.repeat(81)]) {
    assert.match(errorsOf(input({ name })).join(), /name/i);
  }
});

test('enabled must be true or false', () => {
  for (const enabled of [null, 'true', 1, 0]) assert.match(errorsOf(input({ enabled })).join(), /on or off/);
});

test('schedule limits', () => {
  for (const hour of [0, 23]) valid(input({ schedule: { kind: 'daily', hour } }));
  for (const weekday of [0, 6]) valid(input({ schedule: { kind: 'weekly', hour: 1, weekday } }));
  for (const hour of [undefined, null, -1, 24, 1.5, '6', NaN]) {
    assert.match(errorsOf(input({ schedule: { kind: 'daily', hour } })).join(), /hour/);
  }
  for (const weekday of [undefined, null, -1, 7, 1.5, '1']) {
    assert.match(errorsOf(input({ schedule: { kind: 'weekly', hour: 1, weekday } })).join(), /weekday/);
  }
  for (const schedule of [undefined, null, 'daily', [], {}, { kind: 'hourly', hour: 1 }]) {
    assert.match(errorsOf(input({ schedule })).join(), /schedule/i);
  }
});

/* ---------- steps ---------- */

test('order: one find step, filter.known, optional images, a draft, review.submit', () => {
  valid(ofTypes('github.findRepos', 'filter.known', 'ai.draftProject', 'review.submit'));
  valid(ofTypes('github.findProjectChanges', 'filter.known', 'images.collect', 'ai.draftProject', 'review.submit'));

  const cases = [
    [['filter.known', 'ai.draftProject', 'review.submit'], /first step/],
    [['github.findRepos', 'ai.draftProject', 'review.submit'], /second step/],
    [['github.findRepos', 'filter.known', 'ai.draftProject'], /last step/],
    [['github.findRepos', 'filter.known', 'review.submit', 'ai.draftProject'], /last step/],
    [['github.findRepos', 'filter.known', 'review.submit'], /ai\.draftProject/],
    [['github.findRepos', 'filter.known', 'github.findProjectChanges', 'ai.draftProject', 'review.submit'], /one find step/],
    [['github.findRepos', 'filter.known', 'ai.draftProject', 'images.collect', 'review.submit'], /before/],
    ...['filter.known', 'images.collect', 'ai.draftProject', 'review.submit'].map((type) => [
      ['github.findRepos', 'filter.known', 'images.collect', 'ai.draftProject', type, 'review.submit'], /only once/,
    ]),
  ];
  for (const [types, message] of cases) assert.match(errorsOf(ofTypes(...types)).join('\n'), message);
});

test('steps must be a list of a sensible length', () => {
  for (const list of [undefined, null, {}, 'x', []]) assert.match(errorsOf(input({ steps: list })).join(), /steps/);
  assert.equal(errorsOf(input({ steps: new Array(4e9) })).length, 1);
  for (const step of [null, 'filter.known', [], {}, { type: 7 }]) {
    assert.match(errorsOf(input({ steps: [step, ...steps()] })).join(), /Step 1/);
  }
});

test('unknown steps are errors, including names every object has', () => {
  for (const type of ['content.publish', 'constructor', '__proto__', 'toString']) {
    const list = steps();
    list.splice(3, 0, { type });
    assert.ok(errorsOf(input({ steps: list })).some((e) => e.startsWith('Step 4') && e.includes(type)));
  }
});

test('unknown settings are errors, in params or beside them', () => {
  assert.match(findErrors({ private: true }).join(), /Step 1 \(github\.findRepos\).*private/);
  assert.match(findErrors(JSON.parse('{"__proto__": 1}')).join(), /__proto__/);
  assert.match(findErrors({ constructor: 1 }).join(), /constructor/);
  const list = steps();
  list[1].params = { force: true };
  list[2] = { type: 'images.collect', maxCandidates: 3 };
  const errors = errorsOf(input({ steps: list }));
  assert.match(errors[0], /Step 2 \(filter\.known\).*force/);
  assert.match(errors[1], /Step 3 \(images\.collect\).*maxCandidates/);
  for (const params of [null, [], 'x', 1]) assert.match(findErrors(params).join(), /Step 1 .*settings/);
});

/* ---------- settings ---------- */

test('images.collect takes 1 to 8 images', () => {
  for (const maxCandidates of [1, 8]) valid(input({ steps: steps({ images: { maxCandidates } }) }));
  for (const maxCandidates of [0, 9, 12, 2.5, '3', null]) {
    assert.match(errorsOf(input({ steps: steps({ images: { maxCandidates } }) })).join(), /Step 3 \(images\.collect\): maxCandidates.*1 to 8/);
  }
});

test('writing guidance is at most 500 characters', () => {
  valid(input({ steps: steps({ draft: { guidance: 'a'.repeat(500) } }) }));
  for (const guidance of ['a'.repeat(501), 5, null]) {
    assert.match(errorsOf(input({ steps: steps({ draft: { guidance } }) })).join(), /Step 4 \(ai\.draftProject\): guidance.*500/);
  }
});

test('accounts are "all" or a list of GitHub names', () => {
  assert.equal(findParams({ accounts: 'all' }).accounts, 'all');
  for (const accounts of ['ALL', 'octocat', [], [''], ['a b'], ['-a'], ['a/b'], ['a'.repeat(40)], [7], null, {}, new Array(4e9)]) {
    assert.match(findErrors({ accounts }).join(), /accounts/);
  }
});

test('a list of just "all" means every account, and "all" cannot be mixed with names', () => {
  for (const accounts of [['all'], ['ALL'], ['All', 'all']]) assert.equal(findParams({ accounts }).accounts, 'all');
  for (const accounts of [['all', 'octocat'], ['octocat', 'ALL']]) {
    const errors = findErrors({ accounts });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /accounts must be "all" or a list/);
  }
});

test('other find settings are checked', () => {
  const bad = {
    relationship: [[], ['member'], 'owner', null, ['owner', 'x']],
    forks: ['yes', null, 0],
    archived: ['no', 1],
    nameContains: [3, null, 'a'.repeat(101)],
    topics: ['web', null, ['has space'], [1], ['a'.repeat(51)], new Array(4e9)],
    pushedWithinDays: [0, -1, 1.5, '7', 3651],
  };
  for (const [setting, values] of Object.entries(bad)) {
    for (const value of values) {
      const errors = findErrors({ [setting]: value });
      assert.equal(errors.length, 1);
      assert.ok(errors[0].startsWith(`Step 1 (github.findRepos): ${setting} must`), errors[0]);
    }
  }
  assert.equal(findParams({ pushedWithinDays: null }).pushedWithinDays, null);
});

test('control and text-direction characters are removed, and only guidance keeps line breaks', () => {
  const hidden = '\u0000\u0007\u001b\u007f\u0085\u061c\u200e\u200f\u202a\u202e\u2066\u2069';
  const workflow = valid(input({
    name: `${hidden}My\n tools${hidden}`,
    steps: steps({ find: { nameContains: `to${hidden}\r\nol` }, draft: { guidance: `${hidden}\nOne.${hidden}\r\nTwo.\rThree.\n\nFour. ` } }),
  }));
  assert.equal(workflow.name, 'My tools');
  assert.equal(workflow.steps[0].params.nameContains, 'tool');
  assert.equal(workflow.steps[3].params.guidance, 'One.\nTwo.\nThree.\n\nFour.');
  assert.deepEqual(valid(workflow), workflow);
  // Lengths count what is left, and other scripts and emoji stay whole.
  assert.equal(valid(input({ name: `${hidden}${'a'.repeat(80)}` })).name.length, 80);
  assert.equal(valid(input({ name: 'नमस्ते 👩‍💻 שלום' })).name, 'नमस्ते 👩‍💻 שלום');
  assert.match(errorsOf(input({ name: hidden })).join(), /needs a name/);
});

test('minus zero becomes zero', () => {
  const { schedule } = valid(input({ schedule: { kind: 'weekly', hour: -0, weekday: -0 } }));
  assert.ok(Object.is(schedule.hour, 0) && Object.is(schedule.weekday, 0));
});

/* ---------- hostile input ---------- */

test('it never throws', () => {
  const trap = new Proxy({}, { get() { throw new Error('secret'); }, ownKeys() { throw new Error('secret'); } });
  const loop = {}; loop.steps = loop;
  const revoked = Proxy.revocable([], {}); revoked.revoke();
  const values = [
    undefined, null, 0, 'x', true, [], () => {}, Symbol('x'), 10n, Object.create(null), trap, loop, revoked.proxy,
    input({ steps: revoked.proxy }), input({ steps: [trap] }), input({ schedule: trap }), input({ name: Symbol('x') }),
    input({ schedule: { kind: Symbol('x'), hour: 10n } }), ofTypes(Symbol('x')), input({ steps: steps({ find: trap }) }),
    input({ steps: steps({ find: { accounts: [Symbol('x')], topics: [trap], relationship: [trap] } }) }),
  ];
  for (const value of values) assert.ok(!errorsOf(value).join().includes('secret'));
});

test('errors do not echo input, and shorten names to 40 characters', () => {
  const secret = 'SECRETVALUE';
  const errors = errorsOf({
    name: secret.repeat(10), enabled: secret, schedule: { kind: secret, hour: secret },
    steps: [
      { type: 'github.findRepos', params: { accounts: [`${secret} x`], topics: [`${secret} x`], relationship: [secret], nameContains: secret.repeat(20) } },
      { type: 'y'.repeat(300) },
      { type: 'images.collect', params: { ['z'.repeat(300)]: 1, 'a\n\u0007b': 1 } },
    ],
  });
  const text = errors.join('|');
  assert.ok(!text.includes(secret));
  assert.ok(text.includes('y'.repeat(40)) && !text.includes('y'.repeat(41)));
  assert.ok(text.includes('z'.repeat(40)) && !text.includes('z'.repeat(41)));
  assert.ok(!/[\u0000-\u001f]/.test(text));
});

test('the list of errors stays short', () => {
  const params = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, 1]));
  assert.ok(findErrors(params).length <= 20);
});

/* ---------- templates ---------- */

test('templates are off, made by the system, and already in checked form', () => {
  assert.deepEqual(TEMPLATES.map((t) => [t.id, t.name, t.schedule, t.steps[0].type]), [
    ['new-github-projects', 'New GitHub projects', { kind: 'daily', hour: 6, weekday: null }, 'github.findRepos'],
    ['keep-projects-current', 'Keep projects current', { kind: 'weekly', hour: 6, weekday: 1 }, 'github.findProjectChanges'],
  ]);
  for (const { id, createdBy, ...rest } of TEMPLATES) {
    assert.equal(createdBy, 'system');
    assert.equal(rest.enabled, false);
    assert.deepEqual(valid({ id, createdBy, ...rest }), rest);
  }
  assert.deepEqual(TEMPLATES[0].steps[0].params, REPO_DEFAULTS);
});

test('shared constants cannot be changed', () => {
  'use strict';
  assert.throws(() => { TEMPLATES[0].enabled = true; }, TypeError);
  assert.throws(() => { TEMPLATES[0].schedule.hour = 1; }, TypeError);
  assert.throws(() => { TEMPLATES[0].steps[0].params.relationship.push('x'); }, TypeError);
  assert.throws(() => { TEMPLATES.pop(); }, TypeError);
  assert.throws(() => { STEP_TYPES['content.publish'] = {}; }, TypeError);
  assert.throws(() => { STEP_TYPES['images.collect'].defaults.maxCandidates = 99; }, TypeError);
});

test('STEP_TYPES lists the six steps with their default settings', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(STEP_TYPES).map(([type, step]) => [type, step.defaults])), {
    'github.findRepos': REPO_DEFAULTS,
    'github.findProjectChanges': {},
    'filter.known': {},
    'images.collect': { maxCandidates: 8 },
    'ai.draftProject': { guidance: '' },
    'review.submit': { limit: 25 },
  });
});
