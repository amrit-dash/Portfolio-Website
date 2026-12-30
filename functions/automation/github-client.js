// GitHub API calls and device sign-in. No Firebase imports.
// Errors never carry a response body, token or device code: only a `code` and
// a fixed message written here.
//
// Two kinds of sign-in: an OAuth App without any scope, which sees public repositories, and
// a GitHub App, which only reads the private ones its owner picked on GitHub (`isPrivate`).

const API = 'https://api.github.com';
const DEVICE_URL = 'https://github.com/login/device/code';
const TOKEN_URL = 'https://github.com/login/oauth/access_token';
const USER_AGENT = 'portfolio-automation';
const TIMEOUT_MS = 15000;
const AFFILIATIONS = ['owner', 'collaborator', 'organization_member'];

function githubError(code, message, extra) {
  return Object.assign(new Error(message), { code }, extra);
}

/* ---------- names ---------- */

// Underscores appear in enterprise-managed accounts.
const LOGIN = /^[a-z\d][a-z\d_-]{0,38}$/i;
const REPO_NAME = /^[\w.-]{1,100}$/;

function assertLogin(login) {
  if (typeof login !== 'string' || !LOGIN.test(login)) {
    throw githubError('github-not-found', 'That is not a valid GitHub account name.');
  }
  return login;
}

function repoPath(fullName) {
  const [owner, name, ...rest] = typeof fullName === 'string' ? fullName.split('/') : [];
  if (rest.length || !LOGIN.test(owner || '') || !REPO_NAME.test(name || '') || name === '.' || name === '..') {
    throw githubError('github-not-found', 'That is not a valid GitHub repository name.');
  }
  return `/repos/${owner}/${name}`;
}

/* ---------- requests ---------- */

// Returns { status, headers, data }. `data` is null when the body is not JSON.
async function request(fetchImpl, url, init) {
  try {
    const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, data };
  } catch {
    throw githubError('github-unavailable', 'GitHub could not be reached.');
  }
}

function rateLimitReset({ status, headers, data }) {
  if (status !== 403 && status !== 429) return null;
  const retryAfter = Number(headers.get('retry-after'));
  if (retryAfter > 0) return new Date(Date.now() + retryAfter * 1000);
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (headers.get('x-ratelimit-remaining') === '0' && reset > 0) return new Date(reset * 1000);
  // A secondary limit may send neither header; GitHub asks for at least a minute.
  const limited = status === 429 || headers.get('x-ratelimit-remaining') === '0'
    || /rate limit/i.test((data && data.message) || '');
  return limited ? new Date(Date.now() + 60000) : null;
}

function throwForStatus(res) {
  const resetAt = rateLimitReset(res);
  if (resetAt) throw githubError('github-rate-limit', 'GitHub is limiting requests. Try again later.', { resetAt });
  if (res.status === 401) throw githubError('github-auth', 'GitHub no longer accepts this sign-in.');
  if (res.status === 404) throw githubError('github-not-found', 'GitHub has nothing public at that address.');
  if (res.status < 200 || res.status > 299) {
    throw githubError('github-unavailable', `GitHub answered with status ${res.status}.`, { status: res.status });
  }
  if (res.data === null) throw githubError('github-unavailable', 'GitHub sent an answer that could not be read.');
}

/* ---------- API client ---------- */

function toRepo(r) {
  return {
    repoId: r.id,
    fullName: r.full_name,
    name: r.name,
    owner: r.owner.login,
    url: r.html_url,
    description: r.description || '',
    homepage: r.homepage || '',
    defaultBranch: r.default_branch,
    fork: !!r.fork,
    archived: !!r.archived,
    private: r.private !== false,
    topics: r.topics || [],
    pushedAt: r.pushed_at || null,
    createdAt: r.created_at || null,
    language: r.language || null,
  };
}

// Suspended ones answer with errors, and one that could write is never used.
const isReadOnly = ({ permissions }) => Object.values(permissions || {}).every((level) => level === 'read');
const relationshipOf = ({ owner }, login) => {
  if (owner.login.toLowerCase() === login.toLowerCase()) return 'owner';
  return owner.type === 'Organization' ? 'organization_member' : 'collaborator';
};

function createGithubClient({ fetchImpl, token, isPrivate = false }) {
  // `empty` lists the statuses that mean "none" for this call; they give null.
  async function get(path, { query = {}, empty = [] } = {}) {
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': USER_AGENT,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await request(fetchImpl, url, { headers });
    if (empty.includes(res.status)) return null;
    throwForStatus(res);
    return res;
  }

  // `listIn`: the field that holds the list, when the answer is an object.
  async function getAllPages(path, query, listIn) {
    const all = [];
    for (let page = 1; ; page += 1) {
      const { data, headers } = await get(path, { query: { ...query, per_page: 100, page } });
      const list = listIn ? data[listIn] || [] : data;
      all.push(...list);
      if (!list.length || !/rel="next"/.test(headers.get('link') || '')) return all;
    }
  }

  const getInstallations = async () => (await getAllPages('/user/installations', {}, 'installations'))
    .filter((one) => !one.suspended_at);

  return {
    isPrivate,

    async getRepo(fullName) {
      // A renamed repository answers with a redirect, which fetch follows.
      const res = await get(repoPath(fullName), { empty: [404] });
      const repo = res && toRepo(res.data);
      return repo && (isPrivate || !repo.private) ? repo : null;
    },

    // `affiliation` (signed in only): comma-separated owner, collaborator, organization_member.
    async listForAccount({ kind, login, affiliation = AFFILIATIONS.join(',') }) {
      let raw;
      if (kind === 'signed-in') {
        if (!token) throw githubError('github-auth', 'This GitHub account needs to be signed in.');
        if (!String(affiliation).split(',').every((a) => AFFILIATIONS.includes(a))) {
          throw new Error('unknown affiliation');
        }
        // GitHub rejects `type` together with visibility or affiliation.
        raw = await getAllPages('/user/repos', { visibility: 'public', affiliation });
      } else {
        raw = await getAllPages(`/users/${assertLogin(login)}/repos`, { type: 'owner' });
      }
      return raw.map(toRepo).filter((r) => !r.private);
    },

    // GitHub App sign-in only: whether every installation it can use only allows reading.
    async canOnlyRead() {
      return (await getInstallations()).every(isReadOnly);
    },

    // GitHub App sign-in only: the private repositories the app was given.
    // -> [{ repo, relationship }]
    async listPrivate(login) {
      const found = [];
      for (const { id } of (await getInstallations()).filter(isReadOnly)) {
        const raw = await getAllPages(`/user/installations/${Number(id)}/repositories`, {}, 'repositories');
        found.push(...raw.map((r) => ({ repo: toRepo(r), relationship: relationshipOf(r, login) })));
      }
      return found.filter(({ repo }) => repo.private);
    },

    async getReadme(fullName) {
      const res = await get(`${repoPath(fullName)}/readme`, { empty: [404] });
      // Over 1 MB GitHub leaves the content out; treat that as no usable README.
      if (!res || res.data.encoding !== 'base64') return null;
      return { path: res.data.path, text: Buffer.from(res.data.content, 'base64').toString('utf8') };
    },

    // GitHub cuts very large trees short. The array then has `truncated: true`,
    // kept out of its enumerable keys so it still compares and spreads as a plain list.
    async listFiles(fullName, ref) {
      if (typeof ref !== 'string' || !ref || ref === '.' || ref.includes('..')) {
        throw githubError('github-not-found', 'That is not a valid branch name.');
      }
      const res = await get(`${repoPath(fullName)}/git/trees/${encodeURIComponent(ref)}`, {
        query: { recursive: 1 }, empty: [409], // 409: empty repository
      });
      const tree = res ? res.data.tree : [];
      const files = tree.filter((f) => f.type === 'blob').map(({ path, size }) => ({ path, size }));
      return Object.defineProperty(files, 'truncated', { value: !!res && res.data.truncated === true });
    },

    async getLatestReleaseTag(fullName) {
      const res = await get(`${repoPath(fullName)}/releases/latest`, { empty: [404] });
      return res ? res.data.tag_name : null;
    },

    async hasCommitsBy(fullName, login) {
      const res = await get(`${repoPath(fullName)}/commits`, {
        query: { author: assertLogin(login), per_page: 1 }, empty: [409], // 409: empty repository
      });
      return !!res && res.data.length > 0;
    },

    async getLanguages(fullName) {
      return Object.keys((await get(`${repoPath(fullName)}/languages`)).data);
    },

    // Public profile of any account; `type` is 'User', 'Organization' or 'Bot'.
    async getAccount(login) {
      const res = await get(`/users/${assertLogin(login)}`, { empty: [404] });
      return res && { login: res.data.login, avatarUrl: res.data.avatar_url || '', type: res.data.type };
    },

    // Who the token belongs to. `scopes` is null when GitHub did not say.
    async getViewer() {
      const { data, headers } = await get('/user');
      const scopes = headers.get('x-oauth-scopes');
      return {
        login: data.login,
        avatarUrl: data.avatar_url || '',
        scopes: scopes === null ? null : scopes.split(',').map((s) => s.trim()).filter(Boolean),
      };
    },
  };
}

/* ---------- device sign-in ---------- */

// GitHub reports sign-in errors as { error } with status 200, so callers check
// `error` before the status.
function postForm(fetchImpl, url, fields) {
  return request(fetchImpl, url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT,
    },
    body: new URLSearchParams(fields).toString(),
  });
}

function throwIfMisconfigured(error) {
  if (error === 'device_flow_disabled') {
    throw githubError('github-not-configured', 'Device sign-in is turned off for the GitHub OAuth App.');
  }
  if (error === 'incorrect_client_credentials') {
    throw githubError('github-not-configured', 'GitHub does not recognise the OAuth App client ID.');
  }
}

function toTokens(data) {
  if (!data || typeof data.access_token !== 'string' || !data.access_token) {
    throw githubError('github-unavailable', 'GitHub sent an unexpected sign-in answer.');
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    expiresIn: Number(data.expires_in) || null, // seconds; null means it does not expire
  };
}

async function startDeviceFlow({ fetchImpl, clientId }) {
  const res = await postForm(fetchImpl, DEVICE_URL, { client_id: clientId });
  throwIfMisconfigured(res.status === 404 ? 'incorrect_client_credentials' : res.data && res.data.error);
  throwForStatus(res);
  const d = res.data;
  if (!d.device_code || !d.user_code || !d.verification_uri) {
    throw githubError('github-unavailable', 'GitHub sent an unexpected sign-in answer.');
  }
  return {
    deviceCode: d.device_code,
    userCode: d.user_code,
    verificationUri: d.verification_uri,
    expiresIn: Number(d.expires_in) || 900,
    interval: Number(d.interval) || 5,
  };
}

async function pollDeviceFlow({ fetchImpl, clientId, deviceCode }) {
  const res = await postForm(fetchImpl, TOKEN_URL, {
    client_id: clientId,
    device_code: deviceCode,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  });
  const error = res.data && res.data.error;
  switch (error) {
    case 'authorization_pending': return { state: 'pending' };
    case 'slow_down': return { state: 'slow-down', interval: Number(res.data.interval) || 10 };
    case 'expired_token':
    case 'incorrect_device_code': return { state: 'expired' };
    case 'access_denied': return { state: 'denied' };
    default:
  }
  throwIfMisconfigured(error);
  throwForStatus(res);
  return { state: 'done', tokens: toTokens(res.data) };
}

// Each refresh token works once, and using it also ends the old access token.
// Device sign-ins refresh without a client secret.
async function refreshToken({ fetchImpl, clientId, refreshToken: current }) {
  const res = await postForm(fetchImpl, TOKEN_URL, {
    client_id: clientId, grant_type: 'refresh_token', refresh_token: current,
  });
  const error = res.data && res.data.error;
  throwIfMisconfigured(error);
  if (error === 'bad_refresh_token') {
    throw githubError('github-auth', 'The GitHub sign-in has ended. Sign in again.');
  }
  // Not "not found", which callers take for an account or repository that does not exist.
  if (res.status === 404) throw githubError('github-unavailable', 'GitHub did not renew the sign-in.', { status: 404 });
  throwForStatus(res);
  return toTokens(res.data);
}

module.exports = {
  createGithubClient, startDeviceFlow, pollDeviceFlow, refreshToken, githubError, assertLogin,
};
