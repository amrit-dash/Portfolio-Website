// Action dispatch for POST /automation. No Firebase imports: everything arrives
// through `deps`, so tests can require this without credentials.

// name -> async (body, deps) => ({ status, body })
const ACTIONS = {};

// Token shapes that could be quoted inside a thrown error message.
const SECRET_PATTERNS = [
  /\b(Bearer|token|Basic)\s+[\w.~+/=-]{8,}/gi,
  /\b(?:gh[a-z]_|github_pat_|sk-|AIza)[\w-]+/g,
  /\b((?:access_token|refresh_token|device_code|client_secret|key)=)[^&\s"']+/gi,
];

function redact(text) {
  return SECRET_PATTERNS
    .reduce((out, re) => out.replace(re, (match, prefix) => (typeof prefix === 'string' ? `${prefix} ` : '') + '[redacted]'), String(text))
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
      const message = redact((e && e.message) || 'internal error');
      deps.alog('ERROR', 'automation', { ok: false, action, summary: `${action} failed: ${message}` });
      return { status: 500, body: { error: 'internal', message } };
    }
  };
}

module.exports = { createAutomationHandler, ACTIONS };
