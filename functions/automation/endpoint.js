// Action dispatch for POST /automation. No Firebase imports: everything arrives
// through `deps`, so tests can require this without credentials.

// name -> async (body, deps) => ({ status, body })
const ACTIONS = {};

// Token shapes that could be quoted inside a thrown error message. Group 1, where
// present, is the label that stays readable.
const SECRET_PATTERNS = [
  /\b(authorization\\*["']?\s*[:=]\s*\\*["']?(?:(?:bearer|token|basic)\s+)?)[^\s"'\\,}]+/gi,
  /\b(bearer\s+)[\w.~+/=-]{8,}/gi,
  // Outside a header, "token" and "basic" are ordinary words: only a long value with a digit counts.
  /\b((?:token|basic)\s+)(?=\S*\d)[\w.~+/=-]{16,}/gi,
  /\b()(?:gh[a-z]_|github_pat_|sk-|AIza)[\w-]+/g,
  // name=value, name: 'value' and "name":"value", including JSON escaped inside JSON.
  /((?:access_token|refresh_token|device_code|client_secret|api[_-]?key)\\*["']?\s*[:=]\s*)(?:\\*"[^"]*"?|\\*'[^']*'?|[^&\s"',}]+)/gi,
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
      const message = redact((e && e.message) || 'internal error');
      deps.alog('ERROR', 'automation', { ok: false, action, summary: `${action} failed: ${message}` });
      return { status: 500, body: { error: 'internal', message } };
    }
  };
}

module.exports = { createAutomationHandler, ACTIONS };
