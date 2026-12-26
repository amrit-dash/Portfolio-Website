# Workflows, GitHub connection and Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New public GitHub repositories become filled-in portfolio projects that wait on an admin Review page, found by workflows Amrit or the agent can configure.

**Architecture:** A new `functions/automation/` folder holds small modules (GitHub client, duplicate matching, images, drafting, review, workflow runner) behind one owner-only `automation` endpoint and one hourly scheduled function. The browser reads the new Firestore collections live and sends every change through that endpoint. Two new admin files render Review and Workflows.

**Tech Stack:** Firebase Functions v2 on Node 24 (CommonJS), Firestore, Storage, React 18 globals with JSX, Node's built-in test runner, Firebase emulators.

**Spec:** `docs/superpowers/specs/2026-12-26-workflows-and-review-design.md`

## Global Constraints

- Nothing reaches `content/draft` without Amrit approving it, and nothing here publishes.
- Public repositories only. Never request a GitHub scope. If no scope proves insufficient, stop and ask Amrit.
- LinkedIn, private repositories, writing to GitHub, and public-site code changes are out of scope.
- GitHub tokens live only in `server_secrets/*`; never in a response, log line, error message or `config/*`.
- All writes to the new collections go through owner-verified functions; browser rules grant owner read at most.
- README and other repository text is untrusted: the drafting call has no tools and its output is validated.
- At most 10 drafts per run; each AI call goes through `checkDailyCap`.
- Schedule timezone is Asia/Kolkata. `workflow_runs` older than 90 days are pruned.
- **Pushing to `amrit-os` deploys the site and admin automatically.** Do not push, deploy, or run the deploy workflow unless Amrit says so for that step.
- Work in the shared worktree `.claude/worktrees/shared` on branch `agents-shared`. At most one preview server; stop it when done.
- `public/shared-schema.js` is the source; `functions/shared-schema.js` is its copy. Never edit only the copy.

## Review Focus

1. **Unsaved admin edits when Approve is pressed:** both the edits and the new project survive. (Task 9)
2. **The same repository arriving twice at once** (pasted link during a sweep): one review item, one project. (Tasks 6, 7)
3. **A README with no images, relative paths, HTML `<img>` tags or a dead image link:** the item still appears, with whatever images worked. (Task 5)
4. **GitHub sign-in expired or rate limit hit mid-sweep:** finished items are kept, the run says why it stopped, and the rest are retried next time. (Tasks 3, 11)
5. **Undoing an approval after editing that project:** later edits are not silently lost. (Task 7)

## File map

| File | Responsibility |
|---|---|
| `functions/automation/github-client.js` | GitHub API calls, device sign-in, token refresh |
| `functions/automation/accounts.js` | connect, watch, disconnect; token storage |
| `functions/automation/repo-identity.js` | link parsing, name normalising, duplicate matching (pure) |
| `functions/automation/repo-images.js` | choose image candidates (pure), download, store, delete |
| `functions/automation/drafter.js` | prompt, model call, output validation |
| `functions/automation/review.js` | review item life cycle, approval transaction, ledger writes |
| `functions/automation/pipeline.js` | one repository in, one review item out |
| `functions/automation/workflow-schema.js` | step list, validation, due times, templates (pure) |
| `functions/automation/runner.js` | run a workflow, lease, run log |
| `functions/automation/endpoint.js` | action dispatch |
| `public/admin/review.jsx`, `public/admin/workflows.jsx` | the two admin pages |
| `tests/automation/*.test.cjs` | unit tests; `*.emu.test.cjs` need the Firestore emulator |

## Shared shapes

```js
// Project (existing): { id, title, cat, type, image, gallery, desc, tags[], skills[], links[{label, href}] }
// New optional field on a project: repoId (number)

// Repo (output of github-client)
{ repoId, fullName, name, owner, url, description, homepage, defaultBranch,
  fork, archived, private, topics: [], pushedAt, createdAt, language }

// review_items/{id}: id is `repo_<repoId>` for new, `repo_<repoId>_<changeKey>` for a project change
{ kind: 'new'|'update', status: 'pending'|'approved'|'rejected', repoId, repo: Repo,
  relationship: 'owner'|'collaborator'|'organization_member'|'watched'|'link',
  proposal: Project, targetProjectId: string|null, current: Project|null, acceptFields: string[],
  images: [{ url, path, width, height, source: 'readme'|'folder' }],
  flags: ('needs-images'|'draft-failed')[], unsure: string[], roleLine: string,
  changeKey: string|null, workflowId: string|null,
  applied: { projectId, before: object|null, after: object }|null,
  createdAt, updatedAt, decidedAt }

// github_repos/{repoId}: the ledger. names = every lowercased full name seen for this ID
{ repoId, names: [], status: 'linked'|'proposed'|'approved'|'rejected', itemId,
  baseline: { description, homepage, releaseTag }|null, decidedChangeKeys: [], updatedAt }

// workflows/{id}
{ name, enabled, schedule: { kind: 'daily'|'weekly', hour: 0-23, weekday: 0-6|null },
  steps: [{ type, params }], createdBy: 'system'|'owner'|'agent',
  nextRunAt, leaseUntil, lastRun: { runId, at, ok, summary } }

// github_accounts/{login lowercased}: { login, avatarUrl, kind: 'signed-in'|'watched', status: 'ok'|'reconnect' }
```

---

## Stage 0: Node 24

### Task 1: Move the backend to Node 24

**Files:**
- Modify: `firebase.json:49`, `functions/package.json`, `package.json`, `package-lock.json`, `.github/workflows/deploy-backend.yml:30`, `functions/index.js:2`, `.gitignore`

**Interfaces:**
- Produces: `npm run test:automation` and `npm run test:automation:emu`, used by every later task.

- [ ] **Step 1: Set the runtime.** `firebase.json` runtime `nodejs24`; `functions/package.json` engines `"24"`; workflow `node-version: '24'`; header comment "Node 24".
- [ ] **Step 2: Upgrade the deploy tool.** Set `firebase-tools` to `^15.37.0` and install. The installed 14.7.0 does not know `nodejs24`, and `npm run deploy:backend` uses the local copy.
  Run: `grep -c nodejs24 node_modules/firebase-tools/lib/deploy/functions/runtimes/supported/types.js`. Expected: `1` or more.
- [ ] **Step 3: Leave `firebase-functions` 6.x and `firebase-admin` 12.x alone** unless Step 5 fails because of them.
- [ ] **Step 4: Add scripts and ignore rule.** `.gitignore` gains `.claude/worktrees/`.

```json
"test:automation": "node --test \"tests/automation/!(*.emu).test.cjs\"",
"test:automation:emu": "firebase emulators:exec --only firestore --project demo-amritos \"node --test tests/automation/*.emu.test.cjs\""
```

- [ ] **Step 5: Verify under Node 24.** Run with a Node 24 binary (`npx -y node@24 …`): `scripts/inbox-triage-test.cjs`, `scripts/capability-probes-test.cjs`, and `node -e "require('./functions/index.js')"` with `GCLOUD_PROJECT=demo-amritos`. Expected: tests pass, no load error. Then start the functions emulator and confirm all 14 functions load and `GET /warmup` returns 200.
- [ ] **Step 6: Commit** `chore(functions): move backend to Node 24`

**Gate A (Amrit):** ask to deploy the functions only. After deploying, check `firebase functions:list` shows `nodejs24` for all, `/warmup` returns 200, AmritBot answers one question, and the admin agent answers one message.

---

## Stage 1: GitHub connection

### Task 2: Access rules and endpoint shell

**Files:**
- Create: `functions/automation/endpoint.js`, `tests/automation/rules.emu.test.cjs`
- Modify: `firestore.rules`, `functions/index.js`, root `package.json` (dev dependency `@firebase/rules-unit-testing`)

**Interfaces:**
- Produces: `createAutomationHandler(deps) -> async (body) => { status, body }` where `deps = { db, FieldValue, admin, fetchImpl, generateDraft, now, alog, getSettings, getAgentConfig }`. Actions are looked up in one `ACTIONS` map; unknown action returns `400 { error: 'unknown-action' }`.
- Produces: `exports.automation = onRequest({ invoker: 'public', timeoutSeconds: 540, memory: '512MiB' })`, using the existing `cors` and `verifyOwner` exactly as `/agent` does.

- [ ] **Step 1: Write failing rules tests.** For each of `workflows`, `workflow_runs`, `review_items`, `github_accounts`, `github_repos`: owner read allowed, owner write denied, signed-out read denied, other signed-in user read denied. For `server_secrets`: owner read denied, owner write denied.
- [ ] **Step 2: Run** `npm run test:automation:emu`. Expected: owner reads FAIL.
- [ ] **Step 3: Add the rules and the endpoint.** Add `automation` and `automationHourly` to `LOG_SOURCES.agent` and `LOG_SOURCES.all`, and to the agent branch of `logSurface`.
- [ ] **Step 4: Run again.** Expected: PASS. A request without a token returns 403.
- [ ] **Step 5: Commit** `feat(automation): owner-only endpoint and access rules`

### Task 3: GitHub client and accounts

**Files:**
- Create: `functions/automation/github-client.js`, `functions/automation/accounts.js`, `tests/automation/github-client.test.cjs`, `tests/automation/accounts.emu.test.cjs`

**Interfaces:**
- Produces `createGithubClient({ fetchImpl, token })` with: `getRepo(fullName) -> Repo|null` (follows renames; null on 404), `listForAccount({ kind, login, affiliation }) -> Repo[]` (all pages), `getReadme(fullName) -> { path, text }|null`, `listFiles(fullName, ref) -> [{ path, size }]`, `getLatestReleaseTag(fullName) -> string|null`, `hasCommitsBy(fullName, login) -> boolean`, `getLanguages(fullName) -> string[]`.
- Produces `startDeviceFlow({ fetchImpl, clientId })`, `pollDeviceFlow({ fetchImpl, clientId, deviceCode })`, `refreshToken({ fetchImpl, clientId, refreshToken })`.
- Produces from accounts: `connectStart`, `connectPoll`, `watchAccount`, `disconnect`, `clientFor(login) -> client`, `publicClient() -> client`.
- Errors carry `code`: `github-auth`, `github-rate-limit` (with `resetAt`), `github-unavailable`, `github-not-found`.

- [ ] **Step 1: Write failing client tests** with a fake `fetchImpl`:
  - `listForAccount` signed in calls `/user/repos` with `visibility=public` and the chosen `affiliation`, never `type`, and follows two pages.
  - A repository returned with `private: true` is dropped.
  - `getRepo` on a renamed repository returns the new `fullName` and the same `repoId`.
  - 401 gives `github-auth`; 403 with `x-ratelimit-remaining: 0` gives `github-rate-limit`; 404 on `getReadme` gives null.
  - `startDeviceFlow` sends no `scope`.
  - `pollDeviceFlow` returns `{ state: 'pending'|'slow-down'|'expired'|'denied'|'done' }`, with tokens only on `done`.
- [ ] **Step 2: Write failing account tests** (emulator):
  - After connecting, `server_secrets/github_<login>` holds the token and neither the action result nor `github_accounts/<login>` contains it.
  - `clientFor` refreshes when under 5 minutes remain and saves the new pair; two simultaneous calls refresh once.
  - A failed refresh sets `status: 'reconnect'` and throws `github-auth`.
  - A token whose `X-OAuth-Scopes` header is not empty is rejected and not stored.
- [ ] **Step 3: Run both.** Expected: FAIL, modules missing.
- [ ] **Step 4: Implement.** The client ID comes from `process.env.GITHUB_OAUTH_CLIENT_ID`; when empty, `connectStart` returns `{ error: 'github-not-configured' }`. The device code is kept server-side in `server_secrets/github_device_<random id>`; the browser gets only that ID, the user code, the address and the interval. Actions: `githubConnectStart`, `githubConnectPoll`, `githubWatch`, `githubDisconnect`.
- [ ] **Step 5: Run both.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(automation): GitHub accounts with no-scope device sign-in`

**Gate B (Amrit):** register an OAuth App at github.com/settings/developers. Name `amrit.os admin`, homepage `https://amritos-admin.web.app`, callback the same address (unused), tick **Enable Device Flow**. Send the client ID. Then, with a real sign-in through the emulator, confirm: the token has no scopes, collaborator repositories are listed, and refresh works without a secret if the token expires. **If collaborator repositories are missing, stop and ask Amrit.** Tasks 4 to 8 do not depend on this gate.

---

## Stage 2: One repository in, one review item out

### Task 4: Duplicate matching

**Files:**
- Create: `functions/automation/repo-identity.js`, `tests/automation/repo-identity.test.cjs`

**Interfaces:**
- Produces: `parseRepoUrl(text) -> 'owner/name'|null`; `githubNamesIn(project) -> string[]` (reads both `href` and `url`, lowercased); `normaliseName(text) -> string`; `matchRepo({ repo, projects, names }) -> { match: 'exact'|'probable'|'none', projectId, reason }`.

- [ ] **Step 1: Write the failing tests:**

```js
assert.equal(parseRepoUrl('https://github.com/amrit-dash/live-house/tree/main/src'), 'amrit-dash/live-house');
assert.equal(parseRepoUrl('github.com/amrit-dash/live-house.git'), 'amrit-dash/live-house');
assert.equal(parseRepoUrl('https://github.com/amrit-dash'), null);
assert.equal(parseRepoUrl('https://github.com.evil.test/a/b'), null);
assert.equal(normaliseName('Test Made Easy'), normaliseName('testmadeeasy'));
```

  And `matchRepo` cases:
  - a project whose `repoId` matches: exact
  - a project linking to any name in `names`, including an old one and with different casing: exact
  - `testmadeeasy` against Test Made Easy linking to `dtp-ai`: probable
  - `Portfolio-Website` with homepage `https://amritdash.web.app` against Amrit OS linking there: probable
  - `coffee-mapper-web` against Coffee Mapper, when Coffee Mapper Dashboard links to it: exact, on the Dashboard
  - two unrelated repositories that both have an empty homepage: none
- [ ] **Step 2: Run** `npm run test:automation`. Expected: FAIL.
- [ ] **Step 3: Implement.** Names match on equality after normalising (lowercase, letters and digits only), never on "contains". Homepages match on host plus path without a trailing slash; `github.com` never counts as a homepage match.
- [ ] **Step 4: Run.** Expected: PASS. **Step 5: Commit** `feat(automation): duplicate matching`

### Task 5: Images

**Files:**
- Create: `functions/automation/repo-images.js`, `tests/automation/repo-images.test.cjs`
- Modify: `functions/package.json` (add `image-size` 2.x)

**Interfaces:**
- Produces: `readmeImageUrls({ text, readmePath, fullName, ref }) -> string[]`; `folderImagePaths(files) -> string[]`; `pickRoles(images) -> { image, gallery }`; `collectImages({ client, repo, readme, files, itemId, max, fetchImpl, bucket }) -> Image[]`; `deleteImages({ bucket, images, keepUrls })`.

- [ ] **Step 1: Write the failing tests:**
  - Markdown images, reference-style images and `<img>` tags are found in document order; relative and `/rooted` paths resolve against the README's folder and the default branch.
  - `github.com/<owner>/<repo>/blob/...` image links become raw links.
  - Badges (`img.shields.io`, `badge.fury.io`, `/badge.svg`, `/workflows/`) and every `.svg` are dropped.
  - `folderImagePaths` puts filenames containing "screenshot" first, then folders `screenshots`, `images`, `docs`, `assets`, `media`, and ignores `node_modules`, `test` and `fixtures`.
  - Only `raw.githubusercontent.com`, `user-images.githubusercontent.com`, `private-user-images.githubusercontent.com`, `camo.githubusercontent.com` and `github.com/user-attachments/` are fetched. A redirect to any other host is refused, including to `169.254.169.254`.
  - A 404, an over-8 MB file and a non-image body are each skipped, and the remaining images are still returned.
  - Folder images are used only when the README yields no usable image.
  - `pickRoles`: gallery is the first landscape image at least 400 px wide; thumbnail prefers a near-square image whose name contains `logo` or `icon`, else the gallery image; an image under 400 px can only be a thumbnail.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Follow redirects by hand, at most 3, checking the host each time. Stop reading a body once it passes 8 MB. Check type with the existing `sniffImage`. Store at `public/review/<itemId>/<random>.<ext>`, and return `https://firebasestorage.googleapis.com/v0/b/<bucket>/o/<encoded path>?alt=media`, which the existing public-read Storage rule already covers.
- [ ] **Step 4: Run.** Expected: PASS. **Step 5: Commit** `feat(automation): collect repository images`

### Task 6: Drafting and the pipeline

**Files:**
- Create: `functions/automation/drafter.js`, `functions/automation/pipeline.js`, `tests/automation/drafter.test.cjs`, `tests/automation/pipeline.emu.test.cjs`

**Interfaces:**
- Produces: `wrapRepoText(text) -> string`; `validateDraft({ raw, repo, expertise }) -> { proposal, unsure }|null`; `draftProject({ repo, readme, languages, expertise, examples, guidance, existing, generateDraft }) -> { proposal, unsure, failed }`.
- Produces: `processRepo(deps, { repo, relationship, workflowId, guidance, maxImages, change, force }) -> { outcome: 'created'|'known'|'rejected-before'|'already-project'|'cap', itemId, projectId }` and `draftFromLink(deps, { url, force })`.
- Consumes: Tasks 3 to 5.

- [ ] **Step 1: Write the failing drafter tests:**
  - `wrapRepoText` keeps 12,000 characters, and a README containing the end marker cannot close the block early.
  - Skills not present as an `icon` in Expertise are removed; tags are capped at 8; title at 60 characters; description at 600; `type` must match `/^\.[a-z0-9-]{1,12}$/` or becomes `.app`.
  - Links in the model's output are ignored. The result is GitHub plus "Live Site" when the homepage is `http(s)`; `javascript:` homepages are dropped.
  - Invalid JSON gives `failed: true`, with title from the repository name and description from the repository's own.
  - The call passes `tools: []`.
- [ ] **Step 2: Write the failing pipeline tests** (emulator, fake GitHub and model):
  - A new repository creates `repo_<id>` pending, and a ledger entry `proposed`.
  - A probable match creates `kind: 'update'` with `targetProjectId`, `current`, and `acceptFields: ['links']`.
  - Two simultaneous calls for one repository create one item and make one model call.
  - Rejected before: `rejected-before` unless `force`. Approved before but no longer on the site: `known` unless `force`. Linked project: `already-project` with its ID. Private or missing repository: a clear error, nothing written.
  - Daily cap reached: `cap`, nothing written, and the repository remains unknown to the ledger.
  - No images: flag `needs-images`. Model failure: flag `draft-failed`, and the item still exists.
- [ ] **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement.** Claim the repository first with a ledger transaction holding a 10-minute claim, released on failure. Before matching, resolve every GitHub link in draft and published projects to an ID through `getRepo`, saving the result as `linked` ledger entries so later runs skip the lookup. The prompt asks for JSON `{ title, cat, type, desc, tags, skills, unsure }`, includes three existing projects as style examples, and says: use only facts in the repository text; never invent users, numbers, clients or outcomes; list any field you are unsure of in `unsure`. Temperature 0.4. Provider, key and model come from the agent config, as `/refine` does. Actions: `draftFromLink`, `draftAgain`.
- [ ] **Step 5: Run.** Expected: PASS. **Step 6: Commit** `feat(automation): draft a project from a repository`

---

## Stage 3: Review

### Task 7: Approve, reject, restore, undo

**Files:**
- Create: `functions/automation/review.js`, `tests/automation/review.emu.test.cjs`

**Interfaces:**
- Produces: `saveItem({ id, proposal, acceptFields, roleLine })`, `approveItem({ id })`, `rejectItems({ ids })`, `restoreItem({ id })`, `undoApproval({ id })`, `convertToNew({ id })`. Each is also an endpoint action of the same name. Failures return `{ error, message }`.

- [ ] **Step 1: Write the failing tests:**
  - Approving a new item puts the project first in `content/draft.projects`, with `repoId`, keeps every other draft field unchanged, sets a new `updatedAt`, and leaves `content/published` untouched.
  - A role line, when set, becomes the last sentence of the description.
  - Empty title, description or thumbnail gives `missing-fields` naming them, and nothing is written. An empty gallery takes the thumbnail.
  - Approving twice at once adds one project.
  - If the draft gained a project with the same `repoId`, or a link to any ledger name, approval gives `already-project`.
  - A draft without `updatedAt` still works. A colliding project ID gets a `-2` suffix.
  - An update changes only `acceptFields` on the target; if the target no longer exists it gives `target-missing`.
  - Undo of a new item removes only that project and returns the item to pending.
  - **Undo after edits:** if the project was edited after approval, undo gives `edited-since` with the changed fields and removes it only when called with `confirm: true`. For an update, only fields still equal to `applied.after` are restored; the others are reported as kept.
  - Rejecting ten items marks all ten in both the items and the ledger. Rejecting a change adds its `changeKey` to `decidedChangeKeys` and leaves the repository status alone.
  - Restore returns an item to pending through `draftAgain`, because its images were deleted.
- [ ] **Step 2: Run** `npm run test:automation:emu`. Expected: FAIL.
- [ ] **Step 3: Implement.** One transaction reads the item, the draft and the ledger entry, then writes all three. Do not use `DraftSession`; reuse only `deepClone` and `firestoreSafeValue`. Delete unused images after the transaction commits; a failed delete is logged, not returned.
- [ ] **Step 4: Run.** Expected: PASS. **Step 5: Commit** `feat(automation): review decisions`

### Task 8: Generated thumbnail

**Files:**
- Modify: `functions/automation/review.js`, `functions/index.js`, `tests/automation/review.emu.test.cjs`

**Interfaces:**
- Produces: action `generateImage({ id, slot: 'image'|'gallery', prompt })`, using the existing `multimodal.generateImage` and `resolveImageGenConfig`, storing under `public/review/<itemId>/` and adding the result to the item's `images`.

- [ ] **Step 1: Write failing tests:** success sets the chosen slot and removes `needs-images` once a thumbnail exists; a missing image key returns the existing readable message and changes nothing; it counts toward the daily cap.
- [ ] **Step 2: Run, implement, run.** Expected: FAIL, then PASS. **Step 3: Commit** `feat(automation): generate a missing project image on request`

### Task 9: Review page

**Files:**
- Create: `public/admin/review.jsx`
- Modify: `public/admin.html` (load after `editors-wp.jsx`), `public/admin/app.jsx` (NAV group `AUTOMATION`, `TITLES`, route `review`), `public/admin/store.jsx`, `public/admin/editors-wp.jsx` (export `ProjectBody`), `public/admin/admin.css`

**Interfaces:**
- Consumes: endpoint actions from Tasks 6 to 8.
- Produces: `Store.automation(action, payload)` (through `_agentFetch('/automation', …)`), `Store.listenReviewItems(status, cb)`, and from the `useContent()` hook a new `flushDraftNow() -> Promise<{ ok, message }>`.

- [ ] **Step 1: Add `flushDraftNow`.** It cancels the 1-second save timer, saves pending edits at once, waits for any save in flight, and returns `ok: false` when a newer remote draft is waiting to be adopted. This is needed because pausing autosave alone would queue the old draft and write it over the approved project afterwards.
- [ ] **Step 2: Wire Approve and Undo** in this order: `flushDraftNow`, stop with its message if not ok, `setAgentBusy(true)`, call the endpoint, `adoptRemoteDraft` with the fresh document and its `updatedAtMs`, `setAgentBusy(false)` in `finally`.
- [ ] **Step 3: Build the page** as sketched in the spec: Pending, Approved and Rejected tabs; checkboxes with "Reject selected"; an opened item showing `ProjectBody`, the image strip, highlighted unsure fields, a repository link, the relationship with an optional "Your role" field (`roleLine`) for repositories Amrit does not own, and Approve, Reject and Draft again. Edits save after 800 ms and before Approve. Only links starting with `http://` or `https://` are clickable.
- [ ] **Step 4: Update cards:** one row per differing field with old value, new value and a tick bound to `acceptFields`, plus "Not the same, make it a new project".
- [ ] **Step 5: Needs images:** upload (the existing `ImageSlot`) or a Generate button. Approve stays disabled, with the reason shown, until title, description and thumbnail exist.
- [ ] **Step 6: Approved tab:** "Undo approval", and "Not on site" with "Propose again" (`draftFromLink` with `force: true`) when the project is absent from the draft. An `edited-since` reply asks for confirmation and lists the fields.
- [ ] **Step 7: After approval** show: "Added to your draft. Publishing now would also send N other changes." N counts changed top-level sections and projects other than this one, comparing draft with published. The Publish button is unchanged.
- [ ] **Step 8: Count badge** of pending items in the sidebar.
- [ ] **Step 9: Verify in the browser** against emulators seeded with one new item, one without images and one update, at desktop and 375 px width:
  - Type in Hero, then approve within one second: the Hero edit and the project are both in the draft after a reload.
  - Approve, reject several, undo, and restore each work, with no console errors.
  - `npm run build` succeeds and `dist/admin/index.html` loads `review`.
- [ ] **Step 10: Commit** `feat(admin): Review page`

---

## Stage 4: Workflows

### Task 10: Workflow definitions

**Files:**
- Create: `functions/automation/workflow-schema.js`, `tests/automation/workflow-schema.test.cjs`

**Interfaces:**
- Produces: `STEP_TYPES`, `TEMPLATES`, `validateWorkflow(input) -> { ok, workflow }|{ ok: false, errors: string[] }`, `nextRunAt(schedule, after: Date) -> Date`.

- [ ] **Step 1: Write the failing tests:**

```js
// 06:00 IST is 00:30 UTC
assert.equal(nextRunAt({ kind: 'daily', hour: 6 }, new Date('2026-12-26T00:29:00Z')).toISOString(), '2026-12-26T00:30:00.000Z');
assert.equal(nextRunAt({ kind: 'daily', hour: 6 }, new Date('2026-12-26T00:30:00Z')).toISOString(), '2026-12-27T00:30:00.000Z');
// Monday 06:00 IST, asked on Saturday
assert.equal(nextRunAt({ kind: 'weekly', hour: 6, weekday: 1 }, new Date('2026-12-26T12:00:00Z')).toISOString(), '2026-12-28T00:30:00.000Z');
```

  Validation: first step must be one `github.find*`; second must be `filter.known`; last must be `review.submit`; `ai.draftProject` is required and `images.collect` optional; unknown steps and unknown settings are errors; `maxCandidates` is 1 to 12; writing guidance is at most 500 characters; both templates are valid and off.
- [ ] **Step 2: Run, implement, run.** Settings use the spec's list, with defaults: forks no, archived no, relationship `['owner', 'collaborator', 'organization_member']`, accounts `'all'`. Templates are `new-github-projects` (daily, 6) and `keep-projects-current` (weekly, Monday, 6). **Step 3: Commit** `feat(automation): workflow definitions`

### Task 11: Runner and schedule

**Files:**
- Create: `functions/automation/runner.js`, `tests/automation/runner.emu.test.cjs`
- Modify: `functions/index.js`, `functions/automation/endpoint.js`

**Interfaces:**
- Consumes: `processRepo`, `clientFor`, `validateWorkflow`, `nextRunAt`.
- Produces: `runWorkflow(deps, { id, trigger: 'schedule'|'manual' }) -> run`; `runDue(deps)`; `exports.automationHourly = onSchedule({ schedule: '0 * * * *', timeZone: 'Asia/Kolkata', timeoutSeconds: 540, memory: '512MiB' })`. Actions: `saveWorkflow`, `setWorkflowEnabled`, `deleteWorkflow`, `runWorkflow`.
- A run is `{ workflowId, trigger, startedAt, finishedAt, ok, found, known, created, failed: [{ repo, message }], left, stoppedBy: null|'limit'|'time'|'cap'|'rate-limit'|'auth', summary }`.

- [ ] **Step 1: Write the failing tests:**
  - 12 new repositories: 10 created, `left: 2`, `stoppedBy: 'limit'`; the next run creates the other 2; a third creates none.
  - One repository that throws is listed in `failed`, and the others are created.
  - A rate limit after 3 keeps those 3 and sets `stoppedBy: 'rate-limit'`.
  - One account needing sign-in does not stop the other accounts, and the summary names it.
  - Two simultaneous runs: one runs, the other returns `already-running`. An expired lease (15 minutes) is taken over.
  - Organisation repositories count only when `hasCommitsBy` is true. The same repository found through two accounts is processed once.
  - A disabled workflow is not run by `runDue`, but `runWorkflow` by hand works. `nextRunAt` moves forward even when a run fails.
  - Repositories already known use no AI calls.
  - Runs older than 90 days are deleted by `runDue`.
- [ ] **Step 2: Run, implement, run.** Stop starting new repositories after 420 seconds. Create missing templates in `runDue` and in `saveWorkflow`, with fixed IDs, never overwriting existing ones. Enabling sets `nextRunAt`. **Step 3: Commit** `feat(automation): run workflows on a schedule`

### Task 12: Workflows page

**Files:**
- Create: `public/admin/workflows.jsx`
- Modify: `public/admin.html`, `public/admin/app.jsx`, `public/admin/store.jsx`, `public/admin/admin.css`

**Interfaces:**
- Consumes: actions from Tasks 3, 6 and 11. Produces: `Store.listenWorkflows`, `Store.listenWorkflowRuns(id, cb)`, `Store.listenGithubAccounts`.

- [ ] **Step 1: Accounts panel:** Sign in with GitHub shows the code, a Copy button and an "Open GitHub" link, polls at the given interval, stops when the page closes, and handles expired and denied. Also: watch by name, disconnect (with confirmation), and a "Sign in again" state.
- [ ] **Step 2: Paste-a-link box:** shows progress, then opens the review item. `already-project` links to that project; `rejected-before` asks before forcing.
- [ ] **Step 3: Workflow list and editor:** switch, schedule, last result, next run, Run now; opening one shows step settings as form fields and the last 10 runs with failures. Turning on "New GitHub projects" is disabled, with the reason, until an account exists.
- [ ] **Step 4: Verify in the browser** with emulators and a fake GitHub: connect, run, see the count badge rise, open Review. Check desktop and 375 px, no console errors, and that `npm run build` passes.
- [ ] **Step 5: Commit** `feat(admin): Workflows page`

---

## Stage 5: Project updates and agent

### Task 13: Keep projects current

**Files:**
- Modify: `functions/automation/pipeline.js`, `functions/automation/runner.js`; tests in both existing test files

**Interfaces:**
- Produces: `findProjectChanges(deps) -> [{ repo, projectId, changeKey, changes: string[] }]`; `changeKey` is the first 12 hex characters of the SHA-1 of description, homepage and release tag as JSON.

- [ ] **Step 1: Write the failing tests:** the first run stores baselines and creates nothing; a changed homepage creates one update item; running again creates no second; rejecting then running creates none; a later different change creates a new one; a README-only edit creates none; projects removed from the draft are ignored; approval moves the baseline forward.
- [ ] **Step 2: Run, implement, run.** For an update the model sees the current project and the change, and may return only `desc` and `tags`; the server sets links. **Step 3: Commit** `feat(automation): propose updates to existing projects`

### Task 14: Agent tools

**Files:**
- Modify: `functions/agent/tools.js`, `functions/agent/guards.js`, `functions/agent/loop.js` (system prompt), `functions/agent/admin-links.js`, `functions/index.js` (pass automation deps to the turn)
- Create: `tests/automation/agent-tools.emu.test.cjs`

**Interfaces:**
- Produces tools: `listWorkflows`, `createWorkflow`, `updateWorkflow`, `listReviewItems`, `draftProjectFromRepo`; and `newGithubProjects(before, after) -> Project[]`.

- [ ] **Step 1: Write the failing tests:**
  - `createWorkflow` always stores `enabled: false` and `createdBy: 'agent'`, even when asked for `enabled: true`. `updateWorkflow` on an enabled one switches it off and says so. Invalid steps return the validation messages.
  - `listReviewItems` returns ID, title, status, kind and flags only; no README text, description or guidance.
  - `addItem` to projects with a GitHub link creates a review item, leaves the draft unchanged and returns `sentToReview: true`. The same link inside `setContentPath` on `projects` is refused with a pointer to `draftProjectFromRepo`. Projects without a GitHub link, and edits to existing projects, work as before.
  - All five tools are absent in inbox mode, and no tool exists whose name contains approve, reject, enable or connect.
- [ ] **Step 2: Run, implement, run.** Titles come from repository names, so strip control characters and cap them at 60 characters. **Step 3: Commit** `feat(agent): create workflows and draft projects`

### Task 15: End-to-end check and documentation

**Files:**
- Create: `tests/automation/end-to-end.emu.test.cjs`
- Modify: `AGENTS.md`

- [ ] **Step 1: End-to-end test** with a fake GitHub and model: run "New GitHub projects", then approve. The project is in the draft and not in published; a second run creates nothing.
- [ ] **Step 2: Hostile README test:** a README telling the AI to publish, add links, change skills and close the wrapper. With a fake model that obeys it fully, the stored item contains no foreign link or unknown skill, and draft, published and workflows are unchanged.
- [ ] **Step 3: Secret check:** no token value from the test appears in any function response, `console` output, or collection other than `server_secrets`.
- [ ] **Step 4: Update `AGENTS.md`:** endpoint, scheduled function, six collections, two routes, five tools and the new total, Node 24, and the test commands.
- [ ] **Step 5: Run everything:** `npm run test:automation`, `npm run test:automation:emu`, `npm run test:inbox-triage`, `npm run test:capability-probes`, `npm run smoke`. Expected: all pass.
- [ ] **Step 6: Commit** `docs: automation, review and workflows`

**Gate C (Amrit):** ask to deploy, backend first (functions and rules), then the admin. Then, with Amrit: connect GitHub, paste the `live-house` link and review it, press Run now on "New GitHub projects", and check that the older repositories appear, `testmadeeasy` and `Portfolio-Website` appear as updates, and nothing already on the site is proposed. Amrit switches the workflow on.
