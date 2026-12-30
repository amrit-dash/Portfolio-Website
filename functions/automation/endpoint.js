// Action dispatch for POST /automation. No Firebase imports: everything arrives
// through `deps`, so tests can require this without credentials.

const { labelOf } = require('./error-label');

// name -> async (body, deps) => ({ status, body })
const ACTIONS = {
  ...require('./accounts').actions,
  ...require('./link-check').actions,
  ...require('./logos').actions,
  ...require('./pipeline').actions,
  ...require('./review').actions,
  ...require('./runner').actions,
};

// Expected failures, told apart by `error.code`. Never 401 or 403: those would
// read as a problem with the owner's own admin sign-in.
const ERROR_STATUS = {
  'github-not-configured': 400,
  'github-app-not-configured': 400,
  'github-not-found': 404,
  'github-rate-limit': 429,
  'github-auth': 502,
  'github-unavailable': 502,
  'review-item-not-found': 404,
  'review-item-pending': 409,
  'review-item-approved': 409,
  'review-item-rejected': 409,
  'review-busy': 409,
  'invalid-request': 400,
  'logo-unusable': 422,
  'invalid-fields': 400,
  'missing-fields': 400,
  'private-name': 409,
  'nothing-selected': 400,
  'already-project': 409,
  'target-missing': 409,
  'draft-missing': 409,
  'changed-since': 409,
  'edited-since': 409,
  'workflow-not-found': 404,
  'invalid-workflow': 400,
  'workflow-limit': 409,
  'workflow-is-template': 409,
  'already-running': 409,
};

// Token shapes that could be quoted inside a thrown error message. Group 1, where
// present, is the label that stays readable.
const SECRET_PATTERNS = [
  /\b(authorization\\*["']?\s*[:=]\s*\\*["']?(?:(?:bearer|token|basic)\s+)?)[^\s"'\\,}]+/gi,
  /\b(bearer\s+)[\w.~+/=-]{8,}/gi,
  // Outside a header, "token" and "basic" are ordinary words: only a long value with a digit counts.
  /\b((?:token|basic)\s+)(?=\S*\d)[\w.~+/=-]{16,}/gi,
  /\b()(?:gh[a-z]_|github_pat_|sk-|AIza)[\w-]+/g,
  // name=value, name: 'value' and "name":"value", including JSON escaped inside JSON.
  // Names match in snake_case and camelCase.
  /((?:access_?token|refresh_?token|device_?code|client_?secret|api[_-]?key)\\*["']?\s*[:=]\s*)(?:\\*"[^"]*"?|\\*'[^']*'?|[^&\s"',}]+)/gi,
  /\b(key=)[^&\s"']+/gi,
];

function redact(text) {
  return SECRET_PATTERNS
    .reduce((out, re) => out.replace(re, '$1[redacted]'), String(text))
    .slice(0, 300);
}

function createAutomationHandler(deps) {
  return async (body) => {
    const action = body && body.action;
    if (typeof action !== 'string' || !Object.hasOwn(ACTIONS, action)) {
      return { status: 400, body: { error: 'unknown-action' } };
    }
    try {
      return await ACTIONS[action](body, deps);
    } catch (e) {
      if (e && Object.hasOwn(ERROR_STATUS, e.code)) {
        const message = redact(e.message);
        deps.alog('WARNING', 'automation', { ok: false, action, summary: `${action} failed: ${message}` });
        const resetAt = e.resetAt ? { resetAt: e.resetAt.toISOString() } : {};
        // `details` holds field names, a project ID or a list of errors, for the page to act on.
        return { status: ERROR_STATUS[e.code], body: { ...e.details, error: e.code, message, ...resetAt } };
      }
      deps.alog('ERROR', 'automation', { ok: false, action, summary: `${action} failed: ${labelOf(e)}` });
      return { status: 500, body: { error: 'internal', message: 'Something went wrong. Try again.' } };
    }
  };
}

module.exports = { createAutomationHandler, ACTIONS };
