/* What the agent chat works out without React or Firebase.
   Plain script: the browser gets window.AGENT_LOGIC, tests use require(). */
'use strict';

(function () {
  // Errors that did not come from the agent itself. Its turn may have run, or still be running.
  const UNCERTAIN = ['connection-lost', 'unreachable', 'still-working', 'not-signed-in', 'bad-response'];
  const isUncertain = (code) => !code || UNCERTAIN.includes(code) || /^http-\d+$/.test(code);

  // The server runs a message once per ID. The same ID gets the answer of the first turn; a new
  // one runs the message again, which is right only after the server said that it failed.
  const requestIdForRetry = (lastId, errorCode, makeId) => (lastId && isUncertain(errorCode) ? lastId : makeId());

  const api = { requestIdForRetry };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.AGENT_LOGIC = api;
})();
