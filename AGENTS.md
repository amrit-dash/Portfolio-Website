# AGENTS.md

## Cursor Cloud specific instructions

This is the `amrit.os` portfolio — a retro-OS React shell served from `public/`, with a **Firebase backend** (Cloud Functions, Firestore, Storage, Auth). The UI is React 18 loaded from a CDN; JSX is transpiled in the browser by `@babel/standalone` during local dev. Production deploys run `npm run build` (esbuild) into `dist/site` and `dist/admin`. Cloud Functions run on **Node 24**. Automation tests use Node's built-in test runner (see [Tests](#tests)); no linter is configured.

### Running the dev server

```bash
npx serve public -l 3000
```

Serves `public/` at <http://localhost:3000>. `serve` is auto-installed by `npx` on first run.

- Portfolio: <http://localhost:3000/> (or `index.html`)
- Admin console: <http://localhost:3000/admin.html> (production: `amritos-admin.web.app`)

For production-shaped assets: `npm run build` then `npm run preview` (serves `dist/site` on port 3001).

### Architecture

```mermaid
flowchart TB
  subgraph public_site["amritdash.web.app"]
    P[Portfolio React app]
  end
  subgraph admin_site["amritos-admin.web.app"]
    A[Admin console]
    AG[Agent page + dock]
  end
  subgraph firebase["Firebase (amrit-dash-portfolio)"]
    FS[(Firestore)]
    ST[Storage]
    FN[Cloud Functions]
    AU[Auth — owner Google]
  end
  P -->|onSnapshot content/published| FS
  P -->|POST /chat /track| FN
  A -->|read/write draft + config| FS
  A -->|POST /agent /refine /automation| FN
  AG --> FN
  FN --> FS
  FN --> ST
  AU -.->|owner-only| A
```

**Draft vs publish:** The admin edits `content/draft`. The public site streams `content/published`. The agent writes **only to draft**, keeps a snapshot of each turn that changed it (undo), and never publishes unless the owner explicitly invokes `publish` (tool or UI). `localStorage` (`amritos.*`) remains an offline cache and instant first-paint fallback; Firestore is the durable source of truth.

**Owner-only auth:** Google sign-in restricted to the owner email (`OWNER_EMAIL` in `functions/index.js`, mirrored in `firestore.rules`). All admin/agent endpoints verify a Firebase ID token server-side.

**Tool results** may include admin deep links (`#hero`, `#projects`, etc.) and live-preview URLs so the owner can jump to affected sections after a turn.

### Project structure

**Frontend (`public/`)**
- `index.html` — portfolio entry; loads React/ReactDOM/Babel from CDN, then `data.jsx → tweaks-panel.jsx → app.jsx`
- `admin.html` — admin console entry; loads `data.jsx` then `admin/store.jsx → ui.jsx → … → admin/agent.jsx → app.jsx`
- `styles.css` — portfolio styles
- `shared-schema.js` — enums, defaults, validation (shared by browser + Functions via predeploy copy)
- `data.jsx` — seed content + Firestore/localStorage hydration layer
- `tweaks-panel.jsx` — shared host-editable Tweaks shell (dormant in production)
- `app.jsx` — portfolio React app
- `admin/` — admin modules (`store.jsx`, editors, `agent.jsx`, `agent-settings.jsx`, `refiner.jsx`, `bot.jsx`, `logs.jsx`, `agent-logic.js`, `review.jsx` + `review-logic.js`, `workflows.jsx` + `workflows-logic.js`, `draft-merge.js`, `edit-history.js`) + `admin.css`
- `assets/` — images, icons, gallery shots, CVs (only referenced files live here)

**Backend (`functions/`)**
- `index.js` — HTTP endpoints (see below) + scheduled inbox triage and hourly workflow run
- `agent/loop.js` — provider-agnostic tool loop (canonical messages, sequential mutating tools, caps)
- `agent/tools.js` — tool registry + executors
- `agent/providers/` — native adapters (Gemini, Anthropic, OpenAI-compatible)
- `agent/content-ops.js` — array-aware path set, blocklist, draft session, snapshot ring(10)
- `agent/undo.js` — undo of one turn or one path: joins the way back with the current draft, using `draft-merge.js`
- `agent/requests.js` — one turn per sent message (`requestId`), stored answers
- `agent/pack.js` — compressed JSON for records Firestore could not hold as fields
- `agent/guards.js` — path blocklist, inbox injection guard, restricted tool sets
- `agent/publish.js`, `agent/audit.js`, `agent/messages.js`, `agent/multimodal.js`, `agent/inbox-triage.js`

**GitHub automation (`functions/automation/`)** — finds public repositories, drafts them as projects, puts them in Review. No Firebase imports: everything arrives through `automationDeps` in `index.js`.
- `endpoint.js` — `/automation` action dispatch, error statuses, secret redaction
- `error-label.js` — the only part of an unexpected error that may be logged
- `accounts.js` — GitHub sign-in (device flow, no scopes), private access (read-only GitHub App), watched accounts, token storage + refresh
- `github-client.js` — GitHub API + device-flow requests
- `workflow-schema.js` — workflow steps, validation, due times (Asia/Kolkata), the two ready-made workflows
- `workflow-store.js` — save/switch/delete workflows, run lease, run log (pruned after 90 days)
- `runner.js` — one workflow run (its own limit of new items, 1 to 50, 25 by default; up to 5 repositories at once) + the hourly job
- `pipeline.js` — one repository in, one review item out
- `repo-identity.js` — link parsing + duplicate matching
- `ledger.js` — memory of every repository seen, claims against double drafting
- `repo-images.js` — finds logo/screenshots, copies them to Storage `public/review/`, deletes them when an item is rejected or redrafted
- `drafter.js` — model call without tools; repository text is wrapped as untrusted, the answer is validated, links are never taken from it
- `logos.js` — company logos without a model: a company directory gives the website, the website gives its logo; every address is checked against private networks, and the chosen image is copied to Storage `public/logos/`
- `link-check.js` — opens every link of the draft (projects, cards, contact, hero) and names the dead ones; sites that turn robots away do not count
- `project-changes.js` — what changed in the repository behind a project + the update it calls for
- `proposal-fields.js` — checks the owner's edits to a review item
- `review.js` — save, approve, reject, restore, undo; the only automation code that writes `content/draft`

**Ops**
- `firebase.json` — two hosting targets, functions, Firestore/Storage rules, emulators
- `firestore.rules`, `storage.rules`
- `scripts/build-dist.mjs` — esbuild JSX → `dist/site` + `dist/admin`
- `scripts/deploy-{site,admin,backend}.sh` — deploy scripts
- `.github/workflows/deploy-{site,admin}.yml` — path-filtered hosting deploy on push to `amrit-os`
- `.github/workflows/deploy-backend.yml` — manual `workflow_dispatch` for functions + rules

### Cloud Functions endpoints

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /warmup` | public | Cold-start defeat (boot splash) |
| `POST /chat` | public (+ owner bypass on rate limit) | Visitor bot proxy; keys from `config/llm` |
| `POST /track` | public | Analytics ingest; answers a `view` with the visitor's guest number |
| `POST /clearStats` | owner | Wipe analytics |
| `POST /agent` | owner | Agent tool loop |
| `POST /refine` | owner | Inline field refiner (no tools) |
| `POST /models` | owner | Fetch provider model lists |
| `POST /logs` | owner | Paginated app logs for admin Logs view |
| `POST /automation` | owner | GitHub accounts, workflows + Review; `{ action, ... }` (see below) |
| `POST /inboxPurge` | owner | Rules-only inbox junk cleanup |
| `POST /inboxProcess` | owner | Purge + AI triage → `config/inboxRun` |
| `POST /testModel`, `/testVision`, `/testCapabilities` | owner | Provider smoke + capability probes (vision, URL) |
| `(scheduled) inboxWeekly` | — | Monday 03:00 IST auto-triage |
| `(scheduled) automationHourly` | — | Every hour (IST): runs due workflows, prunes old runs + unfinished sign-ins |

`/automation` actions:
- Accounts: `githubConnectStart`, `githubConnectPoll`, `githubWatch`, `githubDisconnect`
- Logos: `findLogos`, `saveLogo` (the square symbol comes before the logo with the company name)
- Links: `checkLinks` (Sync & deploy, Links)
- Workflows: `prepareWorkflows`, `saveWorkflow`, `setWorkflowEnabled`, `deleteWorkflow`, `runWorkflow`
- Drafting: `draftFromLink`, `draftAgain`
- Review: `saveItem`, `approveItem`, `rejectItems`, `restoreItem`, `undoApproval`, `convertToNew`

Workflows only fill Review. `approveItem` puts a project in `content/draft`; no action publishes.

Region: `asia-south1`. Keys live in Firestore (`config/llm`, `config/agent`); Functions read via Admin SDK — never returned to the browser.

### Firestore collections

| Path | Purpose |
|---|---|
| `content/draft` | In-progress portfolio content (admin + agent writes) |
| `content/published` | Live snapshot the public site reads |
| `config/llm` | Bot provider keys + models |
| `config/agent` | Agent provider keys + models (separate from bot) |
| `config/settings` | Rate limits, retention, agent daily turn cap |
| `config/inboxRun` | Last inbox triage run state |
| `bot_questions/{id}` | Visitor question inbox |
| `stats/global`, `stats_daily/{date}` | Analytics counters |
| `stats/guests` | Last guest number given out, guests who came back, visits |
| `guests/{id}` | One visitor: number, visits, bot chats, place, source, first and last seen (browser: owner read). The random ID is also in that visitor's browser |
| `events/{id}` | Capped activity feed |
| `ratelimits/{key}` | Per-IP throttle bookkeeping (server-only) |
| `agent_chats/{chatId}` | Agent thread metadata |
| `agent_chats/{chatId}/messages/{id}` | Canonical chat + tool turns |
| `agent_snapshots/{chatId}/turns/{turnId}` | The sections one turn changed, before and after, packed (ring 10, undo). Only for turns that changed the draft |
| `agent_audit/{id}` | Key-redacted turn audit |
| `agent_requests/{requestId}` | One record per sent message: running, done with its packed answer (keys removed), or cleared. Kept 7 days (server-only, no browser access) |
| `agent_daily/{date}` | Daily agent turn counter (server-only); workflow drafts count too |
| `workflows/{id}` | Workflow settings, schedule, lease, last run (browser: owner read) |
| `workflow_runs/{id}` | Run log, kept 90 days (browser: owner read) |
| `review_items/{id}` | Project proposals: pending, approved, rejected (browser: owner read) |
| `github_accounts/{login}` | Connected + watched accounts, no tokens (browser: owner read); `{login}~private` for private access |
| `github_repos/{repoId}` | Ledger of repositories seen (browser: owner read) |
| `server_secrets/{id}` | GitHub tokens + device codes (server-only, no browser access) |

### Agent architecture

1. Owner sends a message (Agent page or floating dock) → `POST /agent` with Firebase ID token and a `requestId`. The first request claims the ID before anything runs. The same ID again waits for that turn and gets its answer; a turn that was cut off never runs again under its ID. `isFinal` in an answer says that this turn is over; only then does Retry take a new ID.
2. Loop loads `config/agent` key server-side, `content/draft` into an in-memory session.
3. Provider adapter runs a tool loop (≤25 iterations). **Content-mutating tools execute sequentially** against one draft copy.
4. On success: single `content/draft` write with `updatedAt` precondition, and the undo snapshot in the same transaction (`publish` stores the edits made so far and the published copy in one transaction, and refuses when the draft changed since the turn read it); persist canonical messages + audit. A turn that fails after it stored or did something ends as a finished answer (`stoppedEarly`) that says what is done and what is not, so nothing offers to repeat it. Nothing is stored in the last 5 seconds before the function call is cut off.
5. Admin `onSnapshot` on `content/draft` adopts agent writes live (pauses autosave during turns; preserves focused field).
6. Response includes `{ reply, toolCalls, changedPaths, reviewLinks, quickReplies }`.

**Providers:** Gemini (default), Anthropic (native Messages API), OpenAI-compatible (OpenAI / OpenRouter / Mistral / Grok / Groq). Switching provider starts a fresh thread (foreign tool-call IDs must not replay).

**Inbox mode:** Visitor text is delimiter-wrapped; `publish`, `undoLastChange`, `generateImage`, and the workflow & Review tools are among those omitted from the tool schema.

**Blocklisted paths** (any tool): `bot.providers*`, `bot.behavior*`, `config.llm*`, `config.agent*`.

**Work history:** `window.SHARED_SCHEMA.experienceView(entry, roleId)` decides what an open sub-role shows. `titleFromRole`: the title follows the sub-role; `logoPerRole`: each sub-role has its own logos, and the path above the title says `client` instead of `designation`, and `headerLogo` (`own` for `entry.logo`, or a sub-role ID; the function `headerLogo` decides) is the one picture for the whole company on the timeline, until the company is open beside it: then it is the `logo` of the open sub-role. There are two logos: `logo`, the symbol in the list, and `logoFull`, with the name, on the TV beside the details. `cosmetics.workFullLogo` (off by default; Appearance, Work history) shows the full ones; off, they stay stored. Beside the desktop timeline there is a TV only for a full logo, and the dates are below the title; without one they are at the right end. Phones and the folders always have the TV. With full logos on, the TV starts with the full one in the timeline and with the short one in the folders, and a click on it or on the company name plays the animation and changes to the other, until another company or layout is opened; the TV keeps its size, and it has the same 3:2 shape at every width. Without a full logo to change to, such a click does nothing in the timeline and only plays the animation in the folders; `roles[].stack` replaces the shared `stack`. The logo animation runs when the section is first seen and on such a click, never when another company or role is opened.

**Work history layout:** `cosmetics.workLayout` is `timeline` (default) or `folders`, the plain list of companies (Appearance, Work history). No vibe changes it. The button in the window header switches it for that visitor only (`amritos.workLayout` in `localStorage`).

**Work timeline:** the companies are a timeline (`CareerTimeline` in `app.jsx`, blocks from `careerTimeline` in `shared-schema.js`), on desktop as the sidebar beside the details (`data-sidebar`), with the uptime on top (years and months since the first job, `TimelineClock`); a click on it shows the time of day instead, and another one the uptime again. Its hourglass runs for the real hour and turns at the full one (`Hourglass`): 30,000 to 42,000 grains, a new random number with each load and hour, which `grainsInSecond` splits into whole grains per second. The line to "now" has 60 dashes, one more each second. The years are placed by the date of today: a new one starts just below "now" and moves down a little every day, and where two would touch one is left out, never the newest or the first. The line of the present job runs on to "now" (`data-ongoing`), beside the details lit only while it is open. A card lists the roles of a company, the latest first (`roleSteps`); a click on one opens it. Up to 980 px it has the full width, with the years at the left, the line beside them and the companies on the right: a company opens in its place, with back, the next company and a dropdown for its sub-roles (`RolePick`). "Show more" jumps back in time inside the same box (`ERAS`; a tap or Escape skips the jump, and the page never moves); the last one, the Big Bang, sends `amritos:big-bang`, and `App` flashes once, plays the whole boot and returns to the section.

**Info cards:** a line in `cards[].items` is text or `{ text, href, image }`, with further links and photos in `links` and `images` (lists of addresses). They go in pairs by position, and either half can be missing. `title` names the first pair and `titles` the further ones, shown under the photo in view and as the name of the link: `cardItem` gives the link of each photo (`photoLinks`) and the links without a photo (`otherLinks`). A line has one button: with photos it opens `PhotoModal`, where the icon opens the link of the photo in view; with only a link it opens that link in a new tab; and text after ` | ` or ` · ` becomes a small second line; `cardView` in `shared-schema.js` decides what a card shows (`icon`: neon sign, `more`: further entries, each with its own `icon`). A card with only a list has no title: its first line leads the card beside the sign, the others are rows with the note at the right end. The sign is on the left of a list and on the right of a text (`side`).

**About photos:** `about.photo` comes first, then the image URLs in `about.photos`; `aboutPhotos` in `shared-schema.js` joins them and counts the number in `photoStamp` up. Two or more run as a carousel without buttons (`PhotoReel` in `app.jsx`): autoplay, swipe, sideways scroll, mouse drag, arrow keys. It pauses under the mouse and out of view, and does not start on its own with reduced motion.

**Key facts:** `about.stats` (`{ value, label }`) is the row under the About timeline. Without the field the defaults in `shared-schema.js` (`ABOUT_STATS`) show; an empty list hides the row. Only facts that are true elsewhere on the site.

**Guests:** every visitor has a number (`functions/guests.js`), shown in the terminal chat as `guest5@amrit.os` and in Analytics. The browser keeps `{ id, number }` in `localStorage` (`amritos.guest`); without it the visitor gets the next number. Half an hour without activity ends a visit. Robots and the admin preview get no number. "Clear all" in Analytics starts again at 1.

**Chat look:** `cosmetics.botLook` is `terminal` (default) or `modern`. The button in the chat header switches the view for that visitor only (`amritos.botLook` in `localStorage`).

**Neon frames:** while the chat is in its terminal view, windows, cards and the chat have a quiet accent outline and nothing glows. Now and then one line lights up for under a second, with a very faint glow (the menu bar has a darker line below it only), along a random curve (`useNeonFrames` in `app.jsx` animates `--lit`, `data-bot-look` on `<html>`). In the modern view all of it is gone.

**Menu bar:** `cosmetics.menuBarLight` is `accent` (default), `dark` or `cream`, `cosmetics.menuBarDark` is `dark` (default) or `accent` (Appearance, Menu bar). No vibe changes them; they reach the styles as `data-bar-light` and `data-bar-dark` on `<html>`.

**Copy voice:** `functions/copy-voice.js` holds the writing rules every model prompt gets, and `plainDashes` turns long dashes into hyphens. The visitor bot always speaks about Amrit in the third person.

**Splash:** the first visit gets the whole boot, later ones only the wordmark; after three days away the whole boot plays again (`amritos.boot` in `localStorage` holds the time of the last visit, `isShortBoot` in `shared-schema.js` decides). A click or a key goes one step on. `cosmetics.bootAnim` is `click` (default), `rows`, `drop`, `scan`, `type`, `flicker` or `still`, `cosmetics.bootStyle` is `terminal` (default), `clean`, `grid` or `accent` (Appearance, Splash screen); the admin preview plays a new choice at once, `?adminpreview=1&showboot=1` the whole boot and `&showboot=short` the wordmark.

**Featured projects and results:** `projects[].featured` puts a project on the top row of larger, gold folders (the star under Projects, up to 6); a filter shows one list. `projects[].result` is one line above the description in the project window. Never make up a number for it.

**Phones:** expertise has three views up to 540 px: one card at a time (`ExpertiseReel`, the default), a grid of 2 columns (the icon at the left, the title at the right below the number, both ending on one line) that starts with 4 cards (`ShowMore`), and only the icons in 4 columns. The button in the window header switches them for that visitor only (`amritos.expertiseView` in `localStorage`). In each of them a card filters the projects. `useReel` moves the cards and the About photos. A role always shows all its points.

**Link addresses:** `webAddress` in `shared-schema.js` adds a missing `https://` when the site shows a link.

**Share picture:** `public/assets/share.jpg` (1200x630) is what a shared link shows. `index.html`, `llms.txt` and that picture are static: update them by hand when the role changes.

**Project links:** each project has the address `#projects/<id>`.

**Folder pictures:** `folderLook` in `data.jsx` draws the edges of a picture out to both sides of the folder, and gives one without a background white or black (`backdropOf` in `shared-schema.js`). Blank edges are cut off, so the image editor fills them for a thumbnail: white or black behind a see-through image, its own colour around a smaller one. That keeps the size set there.

**Project windows:** `projects[].layout` is `side` (image beside the text), `stacked` (image on top) or `auto` (by image shape). `window.projectLayout` in `data.jsx` decides; projects older than the field have their pick in `PROJECT_LAYOUT_PICKS` there. The drafter and the agent choose a layout for new projects, and the owner can change it under Projects or in Review.

### Agent tool inventory

Hybrid catalog: generic `readContent` / `setContentPath` for most edits; structured tools for arrays, media, publish, inbox, and ops. Registry: `functions/agent/tools.js`.

#### Core — content (implemented)

| Tool | Mutates | Notes |
|---|---|---|
| `readContent` | no | Read a `content/draft` slice by dot-path |
| `setContentPath` | yes | Set/merge at path; server blocklist + enum validation |
| `addItem` | yes | Append to a named collection |
| `removeItem` | yes | Remove by index or id |
| `reorder` | yes | Reorder collection by id/index list |
| `applyVibePreset` | yes | Apply cosmetic vibe preset |
| `setProjectImage` | yes | Place thumb/gallery URL (no generation) |
| `findCompanyLogo` | no | Logos from a company's own website; no AI credits |
| `setCompanyLogo` | yes | Find or take a logo, copy it to Storage, put it on a work history entry or a sub-role |
| `generateImage` | yes | Generate raster via Gemini (by default `gemini-nano-banana-3`) or OpenAI (by default `gpt-image-2.6-flare`) → Storage → attach |
| `setCv` | yes | Set CV PDF path (light/dark) |
| `publish` | side effect | Ship draft → published; strips keys from public copy |
| `undoLastChange` | side effect | Take back the latest earlier turn that changed the draft; what was changed since stays |

#### Core — settings & inbox (implemented)

| Tool | Mutates | Notes |
|---|---|---|
| `setLimits` | side effect | Update `config/settings` rate limits |
| `listInboxQuestions` | no | List `bot_questions` inbox |
| `dismissInboxQuestion` | side effect | Delete inbox item |
| `acceptInboxToQA` | yes | Append Q&A pair + remove inbox item |

#### P0 — ops (implemented)

| Tool | Notes |
|---|---|
| `clearChatHistory` | Clear `agent_chats` thread messages |
| `runInboxTriage` | LLM triage of inbox (wraps `/inboxProcess` logic) |
| `purgeInboxJunk` | Rules-only junk/duplicate cleanup |
| `uploadAsset` | Upload image/PDF to Storage; optional project/CV attach |
| `getDraftStatus` | Draft metadata: `updatedAt`, pending changes vs published |

#### P1 — read & sync (implemented)

| Tool | Notes |
|---|---|
| `readAnalytics` | Headline stats + daily buckets |
| `readAgentLogs` | Recent agent/bot/refine log entries (Cloud Logging) |
| `readSettings` | Read `config/settings` |
| `syncDraftFromPublished` | Copy published snapshot into draft (preserves draft API keys) |
| `refineField` | Inline rewrite proposal for a field (tool form of `/refine`) |

#### P2 — bot config (implemented)

| Tool | Notes |
|---|---|
| `readBotConfig` | Read allowed bot config subset (no keys in responses) |
| `setBotBehavior` | Update `bot.behavior` toggles (temperature, tokens, matchThreshold, tone) |

#### P3 — inbox intelligence (implemented)

| Tool | Notes |
|---|---|
| `applyInboxSuggestion` | Apply triage verdict: phrase, new Q&A, or dismiss |
| `generateInboxVariations` | LLM phrase/answer options for an inbox question (pairs with `refineField`) |

#### Insights — read-only summaries (implemented)

| Tool | Notes |
|---|---|
| `getContentSummary` | Compact outline of draft content |
| `compareDraftToPublished` | Path-level diff draft vs live |
| `getInboxRunState` | Last triage run from `config/inboxRun` |
| `getAnalyticsInsights` | Week-over-week trends and highlights |
| `getSiteHealth` | Broken asset paths, missing thumbs, empty expertise |
| `getRecentVisitorActivity` | Recent events + inbox questions |
| `getPublishInfo` | Last publish time + pending change scope |

#### Other (implemented)

| Tool | Notes |
|---|---|
| `setConsoleTheme` | Admin console theme/accent (`config/console`) |
| `clearAnalytics` | Owner wipe (wraps `/clearStats`) |
| `searchContent` | Text search across draft paths |

#### Workflows & Review (implemented)

| Tool | Notes |
|---|---|
| `listWorkflows` | Workflows (settings, on/off, next + last run) and connected GitHub accounts |
| `createWorkflow` | New workflow; stays off until the owner switches it on |
| `updateWorkflow` | Change a workflow; always switches it off |
| `listReviewItems` | Review items: id, title, status, kind, flags |
| `draftProjectFromRepo` | Draft a public GitHub repository into Review |

The agent has no tool to switch a workflow on, approve, reject, or connect an account. `addItem` with a project that links to a GitHub repository drafts it into Review instead, and `executeTool` refuses any other write that would add a project with a GitHub link.

**56 tools** total in `ALL_TOOLS` (includes `fetchUrl` and the custom-vibe, appearance and bot-context tools, which have no row above). Tool results may include `links[]` admin deep links (rendered in Agent chat). Helpers: `functions/agent/admin-links.js`.

#### Removed (replaced)

| Tool | Replacement |
|---|---|
| `validateInboxQuestion` | `runInboxTriage` |
| `generateQAVariations` | `generateInboxVariations` |

### Admin routes

Hash routes in `public/admin/app.jsx`:

| Route | Section |
|---|---|
| `#overview` | Dashboard headline stats |
| `#analytics` | Analytics charts + activity |
| `#hero`, `#about`, `#expertise`, `#work`, `#projects`, `#cards`, `#contact` | Content editors |
| `#media`, `#appearance` | CV/media + cosmetics |
| `#review` | Project proposals: edit, approve or reject one or several, undo |
| `#workflows` | GitHub accounts, paste a repository link, workflows + runs |
| `#agent` | Agent chat + audit + undo |
| `#bot` | AmritBot Q&A, providers, inbox review |
| `#sync` | Sync & deploy status |

The **Agent dock** floats on all routes (shared session). Settings for agent keys live in the agent settings modal (`admin/agent-settings.jsx`).

### Firebase deploy

```bash
npm run deploy:site      # portfolio → amritdash.web.app
npm run deploy:admin     # admin → amritos-admin.web.app
npm run deploy:hosting   # both sites
npm run deploy:backend   # functions + firestore:rules + storage (manual / workflow_dispatch)
```

Hosting CI (`deploy-site.yml` / `deploy-admin.yml`) deploys on push to `amrit-os` when matching paths change. Backend deploy requires broader IAM — kept manual via `deploy:backend` or the GitHub Actions workflow.

GitHub sign-in needs `GITHUB_OAUTH_CLIENT_ID`, the client ID of a GitHub OAuth App with device flow enabled. It is in `functions/.env.amrit-dash-portfolio`, which is committed, so every deploy to that project has it, GitHub Actions included. The ID is public (the device flow has no secret); never put a secret in that file. The emulator project `demo-amritos` does not load it.

**Private repositories** use a second sign-in, with a GitHub App that may only read (Contents and Metadata: read, Device Flow on); the OAuth App has no read-only scope for them. Its client ID and name go into `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_SLUG` in the same file; while they are empty, the Workflows page says that private access is not set up. The owner picks the repositories on GitHub by installing the app. The account is `github_accounts/<login>~private` with the kind `private`. A sign-in or an installation that could write is refused. Projects from private repositories have no GitHub link, no pictures are copied, and approving refuses a project with the `owner/name` of the repository in it. The README does go to the AI provider. Only the owner can draft one from a link, not the agent. "Keep projects current" does not look at private repositories.

Local emulators: `firebase emulators:start` (Auth, Firestore, Functions, Storage, Hosting). Agent smoke: `node scripts/agent-smoke.cjs` with `AGENT_PROVIDER` / `AGENT_KEY` against the Firestore emulator.

### Tests

```bash
npm run test:automation         # automation + admin logic, no services needed
npm run test:automation:emu     # *.emu.test.cjs, incl. end to end; starts the Firestore emulator (port 8080, needs Java)
npm run test:inbox-triage       # inbox triage normalization
npm run test:capability-probes  # capability probe helpers
npm run smoke                   # build + headless load of dist/site; this page talks to the live Firebase project
```

### Look check

`node scripts/visual-shots.mjs <outDir> --url <address of a server of public/>` takes pictures of one section in five widths and both themes, with switches for settings and clicks (see its header). Look at them before a visible change is called done.

### Notes

- JSX in `public/` transpiles in-browser at dev time; production uses esbuild output in `dist/`.
- Admin live-preview uses cross-origin `?adminpreview=` on the portfolio site (`amritdash.web.app`); draft/published must stay in sync via Firestore, not shared `localStorage`.
- `shared-schema.js` and `admin/draft-merge.js` are copied into `functions/` on build and on functions predeploy. Edit the files in `public/` only, then run the build and commit the copies.
- **Undo and redo while editing** (`admin/edit-history.js`, used in `useContent`): each `setAt`, discard or restored draft is a step, up to 100, gone when the page closes or reloads. Cmd+Z and Shift+Cmd+Z (Ctrl+Z and Ctrl+Y) or the buttons in the top bar; the page of the change opens. Typing is one step until a pause, what one click sets is one step. Edits from elsewhere since then stay. Not in it: API keys, agent turns and review decisions (each has its own undo), publishing, and text fields that are not part of the draft (they keep the undo of the browser).
- **Undo of an agent turn** never writes an old draft back. The admin names the turn (`turnId`); `revert-path` also names the path. A value changed again since stays, and the answer says so; a list with entries that cannot be recognised (no ID, label or question) goes back only as a whole, when it is still as the turn left it. An undo that changes nothing because of later edits is refused and keeps the snapshot; when the change is gone already, the turn counts as undone. The page offers Undo on every turn with changes. A project in the current draft keeps its ID.
- See `docs/handover/2026-06-02-admin-agentic-ai-handover.md` for implementation history; `PLAN.md` for the broader production migration roadmap.
