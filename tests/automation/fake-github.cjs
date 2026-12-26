// A stand-in for fetch. `routes` maps "METHOD host/path" (no query) to a
// response, an array used one per call, or a function of the recorded call.
function reply(body, { status = 200, headers = {} } = {}) {
  return { status, headers, body };
}

function fakeGithub(routes) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    const call = {
      method: init.method || 'GET',
      url,
      headers: new Headers(init.headers),
      form: init.body ? Object.fromEntries(new URLSearchParams(init.body)) : null,
    };
    calls.push(call);
    const key = `${call.method} ${url.host}${url.pathname}`;
    if (!Object.hasOwn(routes, key)) throw new Error(`unexpected request ${key}`);
    let route = routes[key];
    if (Array.isArray(route)) route = route.shift();
    if (typeof route === 'function') route = await route(call);
    const { status, headers, body } = route;
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  };
  return { fetchImpl, calls };
}

const rawRepo = (over = {}) => ({
  id: 42,
  full_name: 'octo/demo',
  name: 'demo',
  owner: { login: 'octo' },
  html_url: 'https://github.com/octo/demo',
  description: 'A demo',
  homepage: '',
  default_branch: 'main',
  fork: false,
  archived: false,
  private: false,
  topics: ['web'],
  pushed_at: '2026-12-01T00:00:00Z',
  created_at: '2026-01-01T00:00:00Z',
  language: 'JavaScript',
  ...over,
});

module.exports = { fakeGithub, reply, rawRepo };
