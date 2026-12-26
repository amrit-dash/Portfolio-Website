// Workflows and the log of their runs in Firestore: saving, switching on and off, deleting,
// and the lease that keeps two runs of one workflow apart. No Firebase imports.
//
// workflows/{id}: { name, enabled, schedule, steps, createdBy, nextRunAt|null,
//   leaseUntil|null, leaseId|null, lastRun: { runId, at, ok, summary }|null }
// `leaseId` is the ID of the run that holds the lease.
// workflow_runs/{runId}: see runner.js. `finishedAt` and `ok` are null until the run ends.

const { STEP_TYPES, TEMPLATES, validateWorkflow, nextRunAt } = require('./workflow-schema');

const DAY = 24 * 3600e3;
const LEASE_MS = 15 * 60e3; // longer than a function call can last
const KEEP_RUNS_MS = 90 * DAY;
const MAX_WORKFLOWS = 20; // the ready-made ones included
const DELETE_BATCH = 400;
const ALREADY_EXISTS = 6; // gRPC status
const CUT_OFF = 'This run was cut off before it was done.';
const NEVER_RUN = { nextRunAt: null, leaseUntil: null, leaseId: null, lastRun: null };

const fail = (code, message, details) => Object.assign(new Error(message), { code, details });
const notFound = () => fail('workflow-not-found', 'That workflow does not exist.');
const alreadyRunning = () => fail('already-running', 'This workflow is running now. Try again when it is done.');

const workflows = (deps) => deps.db.collection('workflows');
const runs = (deps) => deps.db.collection('workflow_runs');

function findRef(deps, id) {
  if (typeof id !== 'string' || !/^[a-z\d][\w-]{0,99}$/i.test(id)) throw notFound();
  return workflows(deps).doc(id);
}

// A stored value may be anything, so a date that is none counts as 0.
const millis = (value) => (value && typeof value.toMillis === 'function' ? value.toMillis() : 0);
const isRunning = (deps, stored) => millis(stored.leaseUntil) > deps.now().getTime();
const isDue = (deps, stored) => stored.enabled === true && millis(stored.nextRunAt) <= deps.now().getTime();

function requireValid(input) {
  const checked = validateWorkflow(input);
  if (!checked.ok) throw fail('invalid-workflow', 'This workflow has settings that are missing or not allowed.', { errors: checked.errors });
  return checked.workflow;
}

/* ---------- saving ---------- */

// Makes the ready-made workflows that do not exist. Existing ones are never changed.
async function ensureTemplates(deps) {
  const found = await deps.db.getAll(...TEMPLATES.map(({ id }) => workflows(deps).doc(id)));
  await Promise.all(found.filter((snap) => !snap.exists).map(async ({ ref }) => {
    const { id: _, ...template } = structuredClone(TEMPLATES.find(({ id }) => id === ref.id));
    try {
      await ref.create({ ...template, ...NEVER_RUN });
    } catch (error) {
      if (error.code !== ALREADY_EXISTS) throw error; // made by another call meanwhile
    }
  }));
}

// Makes a workflow, or changes the one with this ID. `createdBy` counts for new ones only.
// -> { id, workflow: { name, enabled, schedule, steps }, nextRunAt: Date|null }
async function saveWorkflow(deps, { id = null, workflow: input, createdBy = 'owner' }) {
  const workflow = requireValid(input);
  if (!['owner', 'agent'].includes(createdBy)) throw fail('invalid-request', 'A workflow is made by the owner or the agent.');
  const ref = id === null ? workflows(deps).doc() : findRef(deps, id);
  await ensureTemplates(deps);
  return deps.db.runTransaction(async (tx) => {
    const stored = id === null ? null : (await tx.get(ref)).data();
    if (id !== null && !stored) throw notFound();
    if (!stored && (await tx.get(workflows(deps))).size >= MAX_WORKFLOWS) {
      throw fail('workflow-limit', `There can be at most ${MAX_WORKFLOWS} workflows. Delete one first.`);
    }
    // An edit that does not mention the switch must not turn the workflow off.
    const enabled = stored && input.enabled === undefined ? stored.enabled === true : workflow.enabled;
    const next = enabled ? nextRunAt(workflow.schedule, deps.now()) : null;
    const changes = { ...workflow, enabled };
    if (stored) tx.update(ref, { ...changes, nextRunAt: next });
    else tx.create(ref, { ...changes, createdBy, ...NEVER_RUN, nextRunAt: next });
    return { id: ref.id, workflow: changes, nextRunAt: next };
  });
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isFind = (type) => String(type).startsWith('github.find');

// Puts `changes`, a list of { type, params }, into `steps`. Settings that are not mentioned
// stay, a find step takes the place of the other one, and a missing step goes where it
// belongs. Anything else is passed on as it is, for validateWorkflow to refuse.
function mergeSteps(steps, changes) {
  if (changes === undefined) return steps;
  if (!Array.isArray(changes)) return changes;
  const order = Object.keys(STEP_TYPES);
  const merged = [...(Array.isArray(steps) ? steps : TEMPLATES[0].steps)];
  for (const change of changes) {
    const { type, params } = change || {};
    const at = merged.findIndex((step) => step && (step.type === type || (isFind(type) && isFind(step.type))));
    if (at < 0) {
      const next = merged.findIndex((step) => step && order.indexOf(step.type) > order.indexOf(type));
      merged.splice(next < 0 ? merged.length : next, 0, change);
    } else {
      const isSameStep = merged[at].type === type && (params === undefined || isObject(params));
      merged[at] = isSameStep ? { ...change, params: { ...merged[at].params, ...params } } : change;
    }
  }
  return merged;
}

// For the agent: changes only what is given of { name, schedule, steps }, and always switches
// the workflow off. Merged inside the transaction, so an edit made meanwhile is kept.
// The lease is left alone, so a run in progress finishes.
// -> { id, workflow, wasEnabled, isRunning }
async function editWorkflow(deps, { id, name, schedule, steps }) {
  const ref = findRef(deps, id);
  await ensureTemplates(deps);
  return deps.db.runTransaction(async (tx) => {
    const stored = (await tx.get(ref)).data();
    if (!stored) throw notFound();
    const workflow = requireValid({
      name: name === undefined ? stored.name : name,
      schedule: isObject(schedule) ? { ...stored.schedule, ...schedule } : schedule === undefined ? stored.schedule : schedule,
      steps: mergeSteps(stored.steps, steps),
      enabled: false,
    });
    tx.update(ref, { ...workflow, nextRunAt: null });
    return { id, workflow, wasEnabled: stored.enabled === true, isRunning: isRunning(deps, stored) };
  });
}

// -> { id, enabled, nextRunAt: Date|null }
async function setWorkflowEnabled(deps, { id, enabled }) {
  const ref = findRef(deps, id);
  if (typeof enabled !== 'boolean') throw fail('invalid-request', 'Say whether the workflow should be on or off.');
  return deps.db.runTransaction(async (tx) => {
    const stored = (await tx.get(ref)).data();
    if (!stored) throw notFound();
    // Switching off always works, even when the settings are broken.
    const next = enabled ? nextRunAt(requireValid(stored).schedule, deps.now()) : null;
    tx.update(ref, { enabled, nextRunAt: next });
    return { id, enabled, nextRunAt: next };
  });
}

// Its past runs stay until they are 90 days old.
async function deleteWorkflow(deps, { id }) {
  const ref = findRef(deps, id);
  if (TEMPLATES.some((template) => template.id === id)) {
    throw fail('workflow-is-template', 'This ready-made workflow cannot be deleted. Switch it off instead.');
  }
  await deps.db.runTransaction(async (tx) => {
    const stored = (await tx.get(ref)).data();
    if (!stored) throw notFound();
    if (isRunning(deps, stored)) throw alreadyRunning();
    tx.delete(ref);
  });
}

/* ---------- running ---------- */

// The time after this run. Set before it starts, so one that crashes, or whose schedule
// is broken, does not come back every hour.
function followingRun(deps, { enabled, schedule }) {
  if (enabled !== true) return null;
  try {
    return nextRunAt(schedule, deps.now());
  } catch {
    return new Date(deps.now().getTime() + DAY);
  }
}

// Takes the lease and opens the entry in the log. A run that still held the lease after it
// had ended was cut off. Its entry is closed as failed, and the workflow shows that until
// this run is done.
// -> { runId, workflow } where workflow is null when the stored one is not valid;
//    or null when a scheduled run is not needed any more
function startRun(deps, { id, trigger, blank }) {
  const ref = findRef(deps, id);
  const runRef = runs(deps).doc();
  return deps.db.runTransaction(async (tx) => {
    const stored = (await tx.get(ref)).data();
    if (trigger === 'schedule' && !(stored && isDue(deps, stored) && !isRunning(deps, stored))) return null;
    if (!stored) throw notFound();
    if (isRunning(deps, stored)) throw alreadyRunning();
    const oldRef = stored.leaseId ? runs(deps).doc(stored.leaseId) : null;
    const old = oldRef && (await tx.get(oldRef)).data();
    const isCutOff = !!old && old.finishedAt === null;
    const at = deps.now();
    if (isCutOff) tx.update(oldRef, { finishedAt: at, ok: false, summary: CUT_OFF });
    tx.update(ref, {
      ...(isCutOff ? { lastRun: { runId: oldRef.id, at, ok: false, summary: CUT_OFF } } : {}),
      leaseId: runRef.id,
      leaseUntil: new Date(deps.now().getTime() + LEASE_MS),
      nextRunAt: followingRun(deps, stored),
    });
    tx.create(runRef, blank);
    return { runId: runRef.id, workflow: validateWorkflow(stored).workflow || null };
  });
}

// Stores the result. The workflow is left alone when a newer run has taken the lease.
function finishRun(deps, { runId, run }) {
  const ref = findRef(deps, run.workflowId);
  return deps.db.runTransaction(async (tx) => {
    const stored = (await tx.get(ref)).data();
    tx.set(runs(deps).doc(runId), run);
    if (!stored || stored.leaseId !== runId) return;
    const { finishedAt: at, ok, summary } = run;
    tx.update(ref, { leaseId: null, leaseUntil: null, lastRun: { runId, at, ok, summary } });
  });
}

// -> IDs, the longest overdue first. There are few workflows, so all are read; a query by
// date would miss one whose date is broken.
async function dueWorkflows(deps) {
  const { docs } = await workflows(deps).get();
  return docs.map((doc) => ({ id: doc.id, stored: doc.data() }))
    .filter(({ stored }) => isDue(deps, stored))
    .sort((a, b) => millis(a.stored.nextRunAt) - millis(b.stored.nextRunAt))
    .map(({ id }) => id);
}

async function deleteOldRuns(deps) {
  const old = runs(deps).where('startedAt', '<', new Date(deps.now().getTime() - KEEP_RUNS_MS)).limit(DELETE_BATCH);
  let size;
  do {
    const snap = await old.get();
    ({ size } = snap);
    const batch = deps.db.batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
  } while (size === DELETE_BATCH);
}

module.exports = {
  ensureTemplates, saveWorkflow, mergeSteps, editWorkflow, setWorkflowEnabled, deleteWorkflow, startRun, finishRun, dueWorkflows, deleteOldRuns,
};
