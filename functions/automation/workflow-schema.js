// What a GitHub workflow is: its steps, its checks and when it runs next.
// Pure: no Firebase, no network, no clock.

const RELATIONSHIPS = ['owner', 'collaborator', 'organization_member'];
const ACCOUNT = /^[a-z\d][a-z\d_-]{0,38}(~private)?$/i; // ID of an account, see accounts.js; the login as in github-client.js
const TOPIC = /^[a-z\d][a-z\d-]{0,49}$/i;
const MAX = { name: 80, steps: 20, errors: 20, shown: 40, list: 50 };

/* ---------- settings ---------- */
// Each setting: its default, how to clean a value (undefined means refused), and the
// rule in words, used in the error.

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isWhole = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

const yesNo = () => ({
  default: false,
  clean: (value) => (typeof value === 'boolean' ? value : undefined),
  rule: 'must be true or false',
});

// Without control characters and the ones that change the direction of text, which can
// make a text look like another. Line breaks stay where `multiline`.
const HIDDEN = /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const plainText = (value, multiline = false) => (multiline
  ? value.replace(/\r\n?/g, '\n').split('\n').map((line) => line.replace(HIDDEN, '')).join('\n')
  : value.replace(HIDDEN, '')).trim();

const text = (max, { multiline } = {}) => ({
  default: '',
  clean: (value) => {
    const cleaned = typeof value === 'string' ? plainText(value, multiline) : undefined;
    return cleaned !== undefined && cleaned.length <= max ? cleaned : undefined;
  },
  rule: `must be text of at most ${max} characters`,
});

// Lowercased, without repeats.
function cleanList(value, pattern) {
  if (!Array.isArray(value) || value.length > MAX.list) return undefined;
  const items = Array.from(value);
  if (!items.every((item) => typeof item === 'string' && pattern.test(item))) return undefined;
  return [...new Set(items.map((item) => item.toLowerCase()))];
}

const nonEmpty = (list) => (list && list.length ? list : undefined);

// `all` inside a list would read as an account of that name, so only a list of just that is taken.
function cleanAccounts(value) {
  if (value === 'all') return value;
  const list = nonEmpty(cleanList(value, ACCOUNT));
  if (!list || !list.includes('all')) return list;
  return list.length === 1 ? 'all' : undefined;
}

const FIND_REPOS = {
  accounts: {
    default: 'all',
    clean: cleanAccounts,
    rule: `must be "all" or a list of 1 to ${MAX.list} GitHub account names`,
  },
  relationship: {
    default: RELATIONSHIPS,
    clean: (value) => {
      const list = nonEmpty(cleanList(value, /^(owner|collaborator|organization_member)$/));
      return list && RELATIONSHIPS.filter((item) => list.includes(item));
    },
    rule: `must be a list with one or more of ${RELATIONSHIPS.join(', ')}`,
  },
  forks: yesNo(),
  archived: yesNo(),
  nameContains: text(100),
  topics: {
    default: [],
    clean: (value) => cleanList(value, TOPIC),
    rule: `must be a list of at most ${MAX.list} GitHub topics (letters, numbers and hyphens)`,
  },
  pushedWithinDays: {
    default: null, // any time
    clean: (value) => (value === null || isWhole(value, 1, 3650) ? value : undefined),
    rule: 'must be a whole number from 1 to 3650, or null for any time',
  },
};

const SETTINGS = {
  'github.findRepos': FIND_REPOS,
  'github.findProjectChanges': {},
  'filter.known': {},
  'images.collect': {
    maxCandidates: {
      default: 8,
      clean: (value) => (isWhole(value, 1, 8) ? value : undefined),
      rule: 'must be a whole number from 1 to 8',
    },
  },
  'ai.draftProject': { guidance: text(500, { multiline: true }) },
  'review.submit': {
    limit: {
      default: 25,
      clean: (value) => (isWhole(value, 1, 50) ? value : undefined),
      rule: 'must be a whole number from 1 to 50',
    },
  },
};

function deepFreeze(value) {
  if (typeof value === 'object' && value !== null) Object.values(Object.freeze(value)).forEach(deepFreeze);
  return value;
}

const defaultsOf = (settings) => Object.fromEntries(
  Object.entries(settings).map(([name, setting]) => [name, structuredClone(setting.default)]),
);

// { [type]: { defaults: { [setting]: value } } }, in the order the steps run
const STEP_TYPES = deepFreeze(Object.fromEntries(
  Object.entries(SETTINGS).map(([type, settings]) => [type, { defaults: defaultsOf(settings) }]),
));

/* ---------- validation ---------- */

// A step type or setting name as it may appear in an error.
const shown = (name) => `"${name.slice(0, MAX.shown).replace(/\p{C}/gu, ' ')}"`;
const isFind = (type) => typeof type === 'string' && type.startsWith('github.find');

function checkSchedule(input, errors) {
  if (!isObject(input)) {
    errors.push('The schedule is missing. Choose daily or weekly, and an hour.');
    return null;
  }
  const { kind, hour, weekday } = input;
  if (kind !== 'daily' && kind !== 'weekly') errors.push('The schedule must be daily or weekly.');
  if (!isWhole(hour, 0, 23)) errors.push('The schedule hour must be a whole number from 0 to 23.');
  if (kind === 'weekly' && !isWhole(weekday, 0, 6)) {
    errors.push('The schedule weekday must be a whole number from 0 (Sunday) to 6 (Saturday).');
  }
  // -0 passes the checks above.
  const plain = (number) => (number === 0 ? 0 : number);
  return { kind, hour: plain(hour), weekday: kind === 'weekly' ? plain(weekday) : null };
}

// -> { type, params }; type is null when the step is not a known one
function checkStep(step, number, errors) {
  const type = isObject(step) ? step.type : null;
  if (typeof type !== 'string') {
    errors.push(`Step ${number} has no step type.`);
    return { type: null };
  }
  if (!Object.hasOwn(SETTINGS, type)) {
    errors.push(`Step ${number}: ${shown(type)} is not a known step.`);
    return { type: null };
  }
  const settings = SETTINGS[type];
  const label = `Step ${number} (${type})`;
  const refuse = (name) => errors.push(`${label}: ${shown(name)} is not a known setting.`);
  // A setting written beside `params` would otherwise be dropped without a word.
  Object.keys(step).filter((key) => key !== 'type' && key !== 'params').forEach(refuse);

  const { params: given = {} } = step;
  if (!isObject(given)) {
    errors.push(`${label}: the settings must be an object.`);
    return { type };
  }
  Object.keys(given).filter((name) => !Object.hasOwn(settings, name)).forEach(refuse);

  const params = defaultsOf(settings);
  for (const [name, setting] of Object.entries(settings)) {
    const value = given[name];
    if (value === undefined) continue;
    params[name] = setting.clean(value);
    if (params[name] === undefined) errors.push(`${label}: ${name} ${setting.rule}.`);
  }
  return { type, params };
}

function checkOrder(types, errors) {
  if (!isFind(types[0])) errors.push('The first step must be github.findRepos or github.findProjectChanges.');
  if (types[1] !== 'filter.known') errors.push('The second step must be filter.known.');
  if (types.at(-1) !== 'review.submit') errors.push('The last step must be review.submit.');
  if (!types.includes('ai.draftProject')) errors.push('The workflow needs an ai.draftProject step.');
  if (types.filter(isFind).length > 1) errors.push('A workflow can have only one find step.');
  for (const type of Object.keys(SETTINGS).filter((t) => !isFind(t))) {
    if (types.indexOf(type) !== types.lastIndexOf(type)) errors.push(`The ${type} step can be used only once.`);
  }
  // The draft chooses the thumbnail from the collected images.
  if (types.includes('ai.draftProject') && types.indexOf('images.collect') > types.indexOf('ai.draftProject')) {
    errors.push('The images.collect step must come before ai.draftProject.');
  }
}

function checkSteps(input, errors) {
  if (!Array.isArray(input) || !input.length || input.length > MAX.steps) {
    errors.push(`The workflow needs a list of steps, at most ${MAX.steps}.`);
    return [];
  }
  const steps = Array.from(input, (step, i) => checkStep(step, i + 1, errors));
  checkOrder(steps.map((step) => step.type), errors);
  return steps;
}

function check(input) {
  if (!isObject(input)) return { ok: false, errors: ['The workflow must be an object.'] };
  const errors = [];
  const { name: givenName, enabled = false, schedule: givenSchedule, steps: givenSteps } = input;

  const name = typeof givenName === 'string' ? plainText(givenName) : '';
  if (!name) errors.push('The workflow needs a name.');
  if (name.length > MAX.name) errors.push(`The name must be at most ${MAX.name} characters.`);
  if (typeof enabled !== 'boolean') errors.push('The workflow must be on or off (enabled: true or false).');
  const schedule = checkSchedule(givenSchedule, errors);
  const steps = checkSteps(givenSteps, errors);

  return errors.length
    ? { ok: false, errors: errors.slice(0, MAX.errors) }
    : { ok: true, workflow: { name, enabled, schedule, steps } };
}

// Takes anything and never throws. The workflow is a clean copy with defaults filled in;
// ids, createdBy and run times are the caller's business and are left out.
function validateWorkflow(input) {
  try {
    return check(input);
  } catch {
    return { ok: false, errors: ['The workflow could not be read.'] };
  }
}

/* ---------- schedule ---------- */

const DAY = 24 * 3600e3;
const INDIA = 5.5 * 3600e3; // Asia/Kolkata has no daylight saving time

// The first run strictly after `after`. Throws RangeError for an invalid schedule or date.
function nextRunAt(schedule, after) {
  const errors = [];
  checkSchedule(schedule, errors);
  if (errors.length) throw new RangeError(errors[0]);
  if (!(after instanceof Date) || Number.isNaN(after.getTime())) throw new RangeError('A valid date is needed.');

  // Shifted so that the UTC fields read as the time in India.
  const now = after.getTime() + INDIA;
  let run = Math.floor(now / DAY) * DAY + schedule.hour * 3600e3;
  if (schedule.kind === 'weekly') run += ((schedule.weekday - new Date(run).getUTCDay() + 7) % 7) * DAY;
  if (run <= now) run += schedule.kind === 'weekly' ? 7 * DAY : DAY;
  return new Date(run - INDIA);
}

/* ---------- ready-made workflows ---------- */

const template = (id, name, schedule, findType) => {
  const types = [findType, 'filter.known', 'images.collect', 'ai.draftProject', 'review.submit'];
  const { workflow } = check({ name, schedule, steps: types.map((type) => ({ type })) });
  return { id, ...workflow, createdBy: 'system' };
};

// Frozen: copy with structuredClone before changing one.
const TEMPLATES = deepFreeze([
  template('new-github-projects', 'New GitHub projects', { kind: 'daily', hour: 6 }, 'github.findRepos'),
  template('keep-projects-current', 'Keep projects current', { kind: 'weekly', hour: 6, weekday: 1 }, 'github.findProjectChanges'),
]);

module.exports = { STEP_TYPES, TEMPLATES, validateWorkflow, nextRunAt };
