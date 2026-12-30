// Connected GitHub accounts. Tokens live only in server_secrets/github_<login>;
// github_accounts/<login> is what the admin may read. No Firebase imports.
//
// server_secrets/github_<login>:
//   { kind: 'token', accessToken, refreshToken|null, expiresAt|null, refreshLease: { id, until }|null }
// server_secrets/github_device_<uuid>: { kind: 'device', deviceCode, expiresAt, access }
//
// Private access is a sign-in of its own, with a read-only GitHub App instead of the OAuth
// App. Its records have the ID <login>~private, and its account the kind 'private' and the
// `installUrl` where its owner picks the repositories.

const crypto = require('node:crypto');
const {
  createGithubClient, startDeviceFlow, pollDeviceFlow, refreshToken, githubError, assertLogin,
} = require('./github-client');

const REFRESH_MARGIN_MS = 5 * 60 * 1000;
// Covers one refresh request (15 s at most) and every try at saving its result,
// so others take over only after a crash or a long database outage.
const LEASE_MS = 2 * 60 * 1000;
const LEASE_POLL_MS = 250;
// Pauses before each further try.
const SAVE_RETRY_MS = [200, 1000, 3000];
const VIEWER_RETRY_MS = [500, 2000];
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

const PRIVATE = '~private';
const isPrivateId = (id) => id.endsWith(PRIVATE);

function assertId(id) {
  assertLogin(typeof id === 'string' && isPrivateId(id) ? id.slice(0, -PRIVATE.length) : id);
  return id;
}

const realSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// `sleep` is replaceable so tests need not wait.
function createAccounts({ db, fetchImpl, now, sleep = realSleep }) {
  const secrets = db.collection('server_secrets');
  const secretRef = (login) => secrets.doc(`github_${login.toLowerCase()}`);
  const accountRef = (login) => db.collection('github_accounts').doc(login.toLowerCase());
  // A UUID is longer than any login can be, so this never names a token record.
  const deviceRef = (id) => secrets.doc(`github_device_${id}`);
  const clientId = (isPrivate) => (isPrivate ? process.env.GITHUB_APP_CLIENT_ID : process.env.GITHUB_OAUTH_CLIENT_ID) || '';
  const installUrl = () => {
    const slug = process.env.GITHUB_APP_SLUG || '';
    return /^[a-z\d-]+$/.test(slug) ? `https://github.com/apps/${slug}/installations/new` : '';
  };
  const msLeft = (timestamp) => timestamp.toMillis() - now().getTime();
  const after = (ms) => new Date(now().getTime() + ms);
  const tokenFields = (t) => ({
    kind: 'token',
    accessToken: t.accessToken,
    refreshToken: t.refreshToken,
    expiresAt: t.expiresIn ? after(t.expiresIn * 1000) : null,
    refreshLease: null,
  });
  const publicClient = () => createGithubClient({ fetchImpl });
  const tokenOf = new WeakMap(); // client -> the token it uses
  const signInAgain = () => githubError('github-auth', 'This GitHub account needs to be signed in again.');

  async function withRetries(run, delays, retryable = () => true) {
    for (const ms of delays) {
      try {
        return await run();
      } catch (e) {
        if (!retryable(e)) throw e;
        await sleep(ms);
      }
    }
    return run();
  }

  // Removes sign-ins that were started and never finished.
  async function cleanupDeviceSignIns() {
    const { docs } = await secrets.where('kind', '==', 'device').get();
    await Promise.all(docs.filter((d) => msLeft(d.data().expiresAt) <= 0).map((d) => d.ref.delete()));
  }

  // `access` 'private' asks for the private repositories picked on GitHub.
  async function connectStart({ access } = {}) {
    const isPrivate = access === 'private';
    if (!clientId(isPrivate)) return { error: isPrivate ? 'github-app-not-configured' : 'github-not-configured' };
    await cleanupDeviceSignIns();
    const flow = await startDeviceFlow({ fetchImpl, clientId: clientId(isPrivate) });
    const id = crypto.randomUUID();
    await deviceRef(id).set({ kind: 'device', deviceCode: flow.deviceCode, expiresAt: after(flow.expiresIn * 1000), access: isPrivate ? 'private' : 'public' });
    return {
      id, userCode: flow.userCode, verificationUri: flow.verificationUri, interval: flow.interval, expiresIn: flow.expiresIn,
    };
  }

  // -> { state: 'pending'|'expired'|'denied' } | { state: 'slow-down', interval } | { state: 'done', account }
  async function connectPoll({ id }) {
    if (typeof id !== 'string' || !UUID.test(id)) return { state: 'expired' };
    const ref = deviceRef(id);
    const snap = await ref.get();
    if (!snap.exists) return { state: 'expired' };
    const { deviceCode, expiresAt, access } = snap.data();
    const isPrivate = access === 'private';
    if (msLeft(expiresAt) <= 0) {
      await ref.delete();
      return { state: 'expired' };
    }
    const { tokens, ...result } = await pollDeviceFlow({ fetchImpl, clientId: clientId(isPrivate), deviceCode });
    if (result.state === 'pending' || result.state === 'slow-down') return result;
    // The device code is used up whatever happens next.
    await ref.delete();
    if (result.state !== 'done') return result;

    const signedIn = createGithubClient({ fetchImpl, token: tokens.accessToken, isPrivate });
    const isUnavailable = (e) => e.code === 'github-unavailable';
    const viewer = await withRetries(signedIn.getViewer, VIEWER_RETRY_MS, isUnavailable);
    if (isPrivate) {
      // Tokens of GitHub Apps have permissions instead of scopes, and begin with ghu_.
      const isApp = /^ghu_/.test(tokens.accessToken) && !(viewer.scopes || []).length;
      if (!isApp || !await withRetries(signedIn.canOnlyRead, VIEWER_RETRY_MS, isUnavailable)) {
        throw githubError('github-auth', 'This sign-in may do more than read, so it was not saved.');
      }
    } else if (!viewer.scopes) {
      throw githubError('github-auth', 'GitHub did not say which permissions this sign-in has, so it was not saved.');
    }
    if (!isPrivate && viewer.scopes.length) {
      throw githubError('github-auth', 'This sign-in has more permission than public read access, so it was not saved. Revoke the app in your GitHub settings and sign in again.');
    }
    const login = assertLogin(viewer.login);
    const account = {
      login, avatarUrl: viewer.avatarUrl, kind: isPrivate ? 'private' : 'signed-in', status: 'ok', ...(isPrivate ? { installUrl: installUrl() } : {}),
    };
    const accountId = isPrivate ? login + PRIVATE : login;
    const batch = db.batch();
    batch.set(secretRef(accountId), tokenFields(tokens));
    batch.set(accountRef(accountId), account);
    await batch.commit();
    return { state: 'done', account };
  }

  async function watchAccount({ login }) {
    const found = await publicClient().getAccount(typeof login === 'string' ? login.trim() : login);
    if (!found || !['User', 'Organization'].includes(found.type)) {
      throw githubError('github-not-found', 'No GitHub user or organisation has that name.');
    }
    const ref = accountRef(assertLogin(found.login));
    const account = { login: found.login, avatarUrl: found.avatarUrl, kind: 'watched', status: 'ok' };
    return db.runTransaction(async (tx) => {
      const existing = (await tx.get(ref)).data();
      if (existing && existing.kind === 'signed-in') return existing;
      tx.set(ref, account);
      return account;
    });
  }

  // From here on `login` is the ID of an account.
  async function disconnect({ login }) {
    assertId(login);
    const batch = db.batch();
    batch.delete(secretRef(login));
    batch.delete(accountRef(login));
    await batch.commit();
  }

  // Decides, in one transaction, what a caller may do with the stored token:
  // use it, refresh it (holding the lease), wait for whoever is, or sign in again.
  // `refused` is a token GitHub did not accept: that one is refreshed whatever time it has left.
  function claimToken(login, leaseId, refused) {
    return db.runTransaction(async (tx) => {
      const [accountSnap, secretSnap] = await tx.getAll(accountRef(login), secretRef(login));
      if (!accountSnap.exists) throw githubError('github-not-found', 'This GitHub account is not connected.');
      if (accountSnap.data().kind === 'watched') return { use: null };
      const secret = secretSnap.data();
      if (!secret) return { signIn: true };
      const { accessToken, refreshToken: current, expiresAt, refreshLease } = secret;
      const isFresh = !expiresAt || msLeft(expiresAt) >= REFRESH_MARGIN_MS;
      if (isFresh && accessToken !== refused) return { use: accessToken };
      if (!current) {
        if (isFresh || msLeft(expiresAt) > 0) return { use: accessToken };
        tx.delete(secretRef(login));
        tx.update(accountRef(login), { status: 'reconnect' });
        return { signIn: true };
      }
      if (refreshLease && msLeft(refreshLease.until) > 0) return { wait: true };
      tx.update(secretRef(login), { refreshLease: { id: leaseId, until: after(LEASE_MS) } });
      return { refresh: current };
    });
  }

  // A plain read, so waiting callers do not contend with the one that is saving.
  async function leaseHeld(login) {
    const { refreshLease } = (await secretRef(login).get()).data() || {};
    return !!refreshLease && msLeft(refreshLease.until) > 0;
  }

  // Saves the new pair unless the account was disconnected or signed in again
  // meanwhile. It does not check the lease: the old pair is dead either way.
  // Retried because the new pair exists only here until it is stored.
  async function saveRefreshed(login, used, tokens) {
    const save = () => db.runTransaction(async (tx) => {
      const secret = (await tx.get(secretRef(login))).data();
      if (secret && secret.refreshToken === used) tx.set(secretRef(login), tokenFields(tokens));
    });
    try {
      await withRetries(save, SAVE_RETRY_MS);
    } catch {
      // The database error is dropped: it could quote what was being written.
      throw githubError('github-unavailable', 'The renewed GitHub sign-in could not be saved.');
    }
  }

  // Gives up the lease. When GitHub refused `refused` and that token is still
  // the stored one, also asks for a new sign-in.
  function endRefresh(login, leaseId, refused = null) {
    return db.runTransaction(async (tx) => {
      const secret = (await tx.get(secretRef(login))).data();
      if (!secret || !secret.refreshLease || secret.refreshLease.id !== leaseId) return;
      if (refused && secret.refreshToken === refused) {
        tx.delete(secretRef(login));
        tx.update(accountRef(login), { status: 'reconnect' });
      } else {
        tx.update(secretRef(login), { refreshLease: null });
      }
    });
  }

  // A client for a connected account, refreshing its token first when it is
  // about to end. Watched accounts get an unsigned client. `refused` is an earlier client
  // GitHub did not accept: the new one has another token, if the old one can be refreshed.
  async function clientFor(login, { refused = null } = {}) {
    assertId(login);
    const isPrivate = isPrivateId(login);
    const leaseId = crypto.randomUUID();
    const attempts = (2 * LEASE_MS) / LEASE_POLL_MS;
    let waiting = false;
    for (let i = 0; i < attempts; i += 1) {
      if (waiting) {
        await sleep(LEASE_POLL_MS);
        if (await leaseHeld(login)) continue;
      }
      const claim = await claimToken(login, leaseId, tokenOf.get(refused) || null);
      if (claim.signIn) throw signInAgain();
      waiting = !!claim.wait;
      if (waiting) continue;
      if (claim.refresh) {
        let tokens;
        try {
          if (!clientId(isPrivate)) throw githubError('github-not-configured', 'The client ID of the GitHub app is not set.');
          tokens = await refreshToken({ fetchImpl, clientId: clientId(isPrivate), refreshToken: claim.refresh });
        } catch (e) {
          if (e.code !== 'github-auth') {
            await endRefresh(login, leaseId);
            throw e;
          }
          // The next pass uses a newer stored pair, waits for whoever holds the
          // lease now, or asks for a new sign-in.
          await endRefresh(login, leaseId, claim.refresh);
          continue;
        }
        // The next pass reads back whatever is stored now.
        await saveRefreshed(login, claim.refresh, tokens);
      } else {
        const client = createGithubClient({ fetchImpl, token: claim.use, isPrivate });
        tokenOf.set(client, claim.use);
        return client;
      }
    }
    throw githubError('github-unavailable', 'The GitHub sign-in is still being refreshed. Try again shortly.');
  }

  // For a caller whose client from clientFor GitHub refused, or who got none because the
  // account has no token: asks for a new sign-in. Not while the stored token may still
  // work: it is another one, is being refreshed, or can be. Only a refused refresh ends that.
  // -> whether a new sign-in is needed
  function requireSignIn(login, client = null) {
    return db.runTransaction(async (tx) => {
      const [accountSnap, secretSnap] = await tx.getAll(accountRef(login), secretRef(login));
      if (!accountSnap.exists || accountSnap.data().kind === 'watched') return false;
      if (secretSnap.exists) {
        const { accessToken, refreshToken: current, refreshLease } = secretSnap.data();
        const isRefreshing = !!refreshLease && msLeft(refreshLease.until) > 0;
        if (isRefreshing || current || !client || accessToken !== tokenOf.get(client)) return false;
      }
      tx.delete(secretRef(login));
      tx.update(accountRef(login), { status: 'reconnect' });
      return true;
    });
  }

  return {
    connectStart, connectPoll, watchAccount, disconnect, clientFor, requireSignIn, publicClient, cleanupDeviceSignIns,
  };
}

const actions = {
  async githubConnectStart(body, deps) {
    const result = await createAccounts(deps).connectStart({ access: body.access });
    return { status: result.error ? 400 : 200, body: result };
  },
  async githubConnectPoll(body, deps) {
    return { status: 200, body: await createAccounts(deps).connectPoll({ id: body.id }) };
  },
  async githubWatch(body, deps) {
    return { status: 200, body: { account: await createAccounts(deps).watchAccount({ login: body.login }) } };
  },
  async githubDisconnect(body, deps) {
    await createAccounts(deps).disconnect({ login: body.login });
    return { status: 200, body: { ok: true } };
  },
};

module.exports = { createAccounts, actions };
