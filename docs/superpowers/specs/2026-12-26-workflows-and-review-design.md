# Workflows, GitHub connection and Review: design

Status: approved by Amrit on 2026-12-26. Nothing here is built yet.

## Intent

The portfolio should keep itself current. When Amrit makes a GitHub repository public, the admin console should notice, draft a complete portfolio project from it, and hold that draft for review. Amrit approves; the project joins the Projects section; Amrit publishes. The same base should let the admin agent create further GitHub workflows on request.

## Goals

1. A daily sweep finds public repositories that are not on the site yet.
2. Each find becomes a filled-in project proposal: title, category, type, description, tags, skills, links, thumbnail, gallery image.
3. Every proposal lands on a Review page. Nothing skips review.
4. The sweep never creates a duplicate of an existing project.
5. Amrit can sign in to GitHub from the admin, connect more than one account, and paste a single repository link.
6. The agent can create and edit workflows from a chat message.

## Non-goals

- LinkedIn, in any form. Amrit set this aside on 2026-12-26.
- Private repositories. Only public ones are listed, read or drafted.
- Writing to GitHub.
- Workflows for things other than GitHub. The structure allows them later.
- Any change to the public site's code.

## Anti-goals (failure even if it technically works)

- A project goes live, or enters the draft, without Amrit approving it.
- Review fills with repositories Amrit already dealt with.
- Text in somebody's README changes what the system does.
- Approving one project quietly publishes unrelated unfinished edits.

## Approaches

| Approach | Trade-off |
|---|---|
| **A. Fixed steps plus AI (chosen)** | A workflow is a schedule plus steps from a set list. AI only writes the project text. Predictable, cheap, easy to debug, cannot publish. A new kind of step needs code. |
| B. Scheduled agent prompts | Each workflow is an instruction the agent follows on every run. Flexible and quick to build, but results vary, runs cost more, and README text sits close to an agent that has editing tools. |
| C. External tool (Make, n8n) | Quick to wire up, but keys, logs and reviews live outside the admin console. |

A was recommended to Amrit twice, the second time as "I'm going with this unless you object". No objection was raised. Amrit approved this document on 2026-12-26.

## What exists and is reused

- `inboxWeekly` in `functions/index.js` and `runScheduledInboxTriage` in `functions/agent/inbox-triage.js`: a scheduled job that uses the agent's key, respects the daily cap and stores suggestions.
- `DraftSession` in `functions/agent/content-ops.js`: loads the draft, takes an undo snapshot, and commits only if the draft has not changed underneath it. It loads outside its transaction and skips the check when the draft has no `updatedAt`, so approval needs its own transaction and reuses only the helpers.
- `uploadAsset` in `functions/agent/multimodal.js`: checks file type and size, then stores under a pinned prefix. Review images need a new allowed prefix and must be restricted to images.
- `ProjectBody` in `public/admin/editors-wp.jsx`: the complete project form, including image crop and AI refine.
- `wrapVisitorText` in `functions/agent/guards.js`: the pattern for marking text as untrusted. It cuts at 4,000 characters and does not neutralise its own end marker, so README text gets a separate wrapper that does.

## How it works

```
hourly dispatcher ──> workflow due? ──> run steps in order
                                          1 find repos
                                          2 drop known ones
                                          3 collect images
                                          4 AI drafts the text
                                          5 send to Review
Review page ── approve ──> content/draft ── Publish (existing button) ──> live site
            └─ reject ───> remembered, never proposed again
```

### Workflows

A workflow has a name, an on/off switch, a schedule (daily or weekly, with hour and weekday, Asia/Kolkata) and an ordered list of steps with settings.

Steps in version one:

| Step | Settings |
|---|---|
| `github.findRepos` | accounts, relationship (owner, collaborator, organisation member), include forks (default no), include archived (default no), name contains, topics, pushed within N days |
| `github.findProjectChanges` | none; checks repositories already linked to projects for a changed description, homepage or new release |
| `filter.known` | none; always required after a find step. For new repositories it drops anything already handled. For project changes it drops changes already proposed or rejected |
| `images.collect` | maximum candidates (default 8) |
| `ai.draftProject` | extra writing guidance (optional text) |
| `review.submit` | none; always the last step |

The server validates every workflow: known steps only, one find step first, `filter.known` second, `review.submit` last. There is no step that edits content, approves or publishes.

Two workflows ship ready-made:

1. **New GitHub projects**: daily at 06:00. Covers every connected account, including ones added later: repositories Amrit owns or collaborates on, plus organisation repositories that contain Amrit's own commits. Off until a GitHub account is connected; Amrit then switches it on.
2. **Keep projects current**: weekly, proposes edits to existing projects whose repository changed. The first run only records a baseline and proposes nothing. README edits alone do not count. Rejecting an update silences that change, not later ones. Off by default. *(My addition: updates need the same review card as near-duplicates do, so it costs little.)*

One scheduled function runs hourly and starts whatever is due. A lease on each workflow stops two runs overlapping. **Run now** uses the same code. A run drafts at most 10 repositories; the rest stay unseen and are picked up by the next run. One failing repository is recorded and skipped, not fatal. Every AI draft counts toward the existing daily agent cap, and a run that hits the cap stops cleanly.

### GitHub connection

- **Sign in** uses a GitHub **OAuth App** (not a "GitHub App") with the device flow: the admin shows a short code, Amrit enters it on github.com, and the admin finishes. It needs no client secret and no callback address.
- The app requests **no scopes**, so the token is meant to be read-only and limited to public information. The builder must confirm early, with a real token, that `/user/repos?visibility=public` returns collaborator repositories without scopes. If it does not, stop and ask Amrit; do not request a write-capable scope.
- GitHub says newly registered apps will issue only expiring tokens from 2027-01-05. Build token refresh from the start; GitHub's documentation says device-flow tokens refresh without a client secret, and the early check should confirm it. If a refresh fails, the account shows "Sign in again" and its workflows report why they did nothing.
- **More accounts:** sign in to each, or add a public username or organisation to watch without signing in (its owned public repositories only). Organisations can block third-party apps; watching by name covers those.
- **Paste a link:** drafts that one repository immediately. If it is already a project, the admin links to that project instead. If it was rejected before, it asks before drafting again.

Amrit must register the OAuth App once (about five fields and the "enable device flow" box). The builder supplies exact steps. The client ID is not secret and lives in functions configuration.

### No duplicates

GitHub's numeric repository ID is the identity, because it survives renames.

1. **Already a project:** GitHub links in both draft and published projects are resolved to repository IDs, following renames. A match is skipped.
2. **Already handled:** a ledger remembers every repository proposed, approved or rejected. A match is skipped. Rejected items can be restored from a Rejected tab. If an approved project is later deleted from the site, it stays silent; the Approved tab marks it "Not on site" with a **Propose again** button.
3. **Probably the same:** if the normalised name matches a project's title or ID, or the homepage matches one of its links, the item is proposed as **"Update existing project?"** with old and new values side by side. Two current cases to test: `testmadeeasy` against Test Made Easy (which links to `dtp-ai`), and `Portfolio-Website` against Amrit OS (both point to `amritdash.web.app`).
4. **At approval:** the check runs again in the same transaction that writes the draft.

Approved projects store the repository ID so later checks are exact. The admin and publish paths already preserve extra fields. The ID is public information, so its presence in published content is fine.

First run: older public, non-fork repositories that are not on the site do appear, as Amrit asked. As of 2026-12-26 that is 14 owned repositories, two of which should appear as updates, so the queue supports selecting several and rejecting them together.

### Images

Up to 8 candidates per repository, and none are generated:

1. Images shown in the README, in order.
2. A logo or app icon from the repository's folders, which is sure of a place.
3. Images in folders such as `screenshots`, `images`, `docs`, `assets` or `media`, and in any folder those with a telling name such as "screenshot", "banner", "cover" or "hero".

The drafting model sees the candidates and chooses the thumbnail and the large picture. Without a valid answer, fixed rules choose. If no candidate exists, or the model finds none fitting, the item is flagged **Needs images**. Items that update a project keep the images it has.

Badges, SVGs and images narrower than 400 pixels are ignored as gallery candidates; a smaller logo or app icon may be offered as the thumbnail. Downloads are accepted only from GitHub's own hosts, with size and type checks, and redirects are re-checked against the same list. Candidates are copied into the portfolio's storage so projects do not break when a repository changes. Unused copies are deleted when an item is approved or rejected.

### AI drafting

The model receives repository facts, languages, up to 12,000 characters of README, the list of allowed skills, and three existing projects as style examples. Repository text is marked as untrusted. The candidate images go along in the same call; if that call fails, other than by a timeout, it is made once more with only their names and sizes. The call has **no tools**, and its JSON answer is validated:

- Skills must exist in the Expertise section.
- Links are never taken from the model. The server builds them from the repository URL and its homepage.
- The prompt forbids inventing users, numbers or outcomes. The model lists fields it was unsure about, and Review highlights them.
- If the model fails or returns invalid output, the item still appears with repository facts filled in and a **Draft again** button.

### Review page

New admin section **Automation** with two entries: **Review** (with a count badge) and **Workflows**.

```
REVIEW                    [ Pending 3 ] [ Approved ] [ Rejected ]
┌───────────────────────────────────────────────────────────────┐
│ ☐  Live House            NEW        found by New GitHub projects│
│    JavaScript · updated 3 Dec · owner                          │
│ ☐  LinkedIn Outreach     NEW   ! Needs images                  │
│ ☐  Test Made Easy        UPDATE EXISTING?                      │
└───────────────────────────────────────────────────────────────┘
Opened item:
  Same form as the Projects editor, filled in
  Image strip: click a candidate to use it as thumbnail or gallery
  Unsure: category, skills          Repository ↗
  [ Approve ]  [ Reject ]  [ Draft again ]
```

- Every field can be edited before approval, and edits are saved.
- An update card shows each changed field as old and new, with a tick per field, and offers "Not the same, make it a new project".
- Collaborator repositories show the relationship and an optional "your role" line that can be added to the description. It never blocks approval.
- Title, description and thumbnail are required, because the public site has no fallback for a missing thumbnail. An item without images offers upload. An empty gallery image uses the thumbnail.
- **Approve adds the project to the draft only**, at the top of Projects. A notice then says it is ready and how many other unpublished changes the existing Publish button would also send. Publishing remains a separate click.
- **Undo approval** removes just that project (or restores just the changed fields) and returns the item to Pending. It does not use the agent's whole-draft undo.
- Approving works while the admin is open: unsaved edits are saved first, and if the draft changed underneath, the server retries on the fresh copy.

### Workflows page

Lists workflows with switch, schedule, last result, next run and **Run now**; opening one shows its settings and recent runs. Connected GitHub accounts and the paste-a-link box sit at the top.

### Agent

New tools: list, create and update workflows; list review items; draft a project from a repository link. A workflow the agent creates is off, and one it edits is switched off, until Amrit turns it on. The agent has no tool to switch on, approve, reject or connect an account. None of these tools are available in inbox mode.

The existing `addItem` tool could bypass Review, so a project added through it with a GitHub repository link becomes a review item instead. Projects without one work as they do today. The review list given to the agent contains titles and statuses only, never README-derived text.

## Data and access

| Path | Holds | Browser access |
|---|---|---|
| `workflows/{id}` | definition, schedule, lease, last and next run | owner read |
| `workflow_runs/{id}` | counts, errors, timings; pruned after 90 days | owner read |
| `review_items/{id}` | proposal, image candidates, status, source | owner read |
| `github_accounts/{id}` | login, avatar, status | owner read |
| `github_repos/{repoId}` | the ledger | owner read |
| `server_secrets/{id}` | GitHub tokens | none |

All writes go through owner-verified endpoints, so rules never need to allow browser writes. Tokens are kept out of `config/*` because the owner's browser can read that collection. Tokens never appear in responses or logs.

## Checks before it ships

- Automated tests, using Node's built-in runner, for: schedule due times, workflow validation, README image extraction, duplicate matching (including both cases above), draft validation, and the approval transaction.
- An emulator run from a fake GitHub response through to an approved draft project.
- A README containing instructions aimed at the AI changes nothing except, at worst, proposed text.
- A manual pass over Review and Workflows in the admin, desktop and phone width.
- `AGENTS.md` updated with the new endpoints, collections, routes and tools.

Deploying functions and rules is manual, and happens only when Amrit says so. The functions target Node 20, which Google [stopped accepting for deploys on 2026-10-30](https://docs.cloud.google.com/functions/docs/runtime-support). Move them to Node 24 first and check that every existing function still works.

## Build order

0. Move the existing functions to Node 24.
1. Data, access rules, GitHub sign-in, and the no-scope check.
2. Find, duplicate check, images and AI draft, through paste-a-link.
3. Review page and approval.
4. Workflow runner, schedule and Workflows page.
5. Agent tools, then "Keep projects current".

Each stage is usable by itself.

## Left to the builder

File layout, endpoint naming, styling within the existing admin look, exact folder names and size limits, wording, and retry details.
