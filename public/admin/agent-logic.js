/* What the agent chat works out without React or Firebase.
   Plain script: the browser gets window.AGENT_LOGIC, tests use require(). */
'use strict';

(function () {
  // The server runs a message once per ID. The same ID gets the answer of the first turn; a new
  // one runs the message again, which is right only once that turn is over. The server says so
  // with `isFinal`. Any other error is about the request, and the turn may still be running.
  const requestIdForRetry = (lastId, isFinal, makeId) => (lastId && !isFinal ? lastId : makeId());

  const api = { requestIdForRetry };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.AGENT_LOGIC = api;
})();
