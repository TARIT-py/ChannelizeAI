# DraftForge AI quality assurance report

Initial report 25 November 2026. Latest recorded run 26 November 2026.

## Executive summary

**Latest recorded QA run:** The final product-alignment run on Node 24.21.0 passed 10 integration tests and 16 Chromium tests locally using fixtures and embedded PostgreSQL. Production, Railway staging, live Gemini, and remote Supabase acceptance remain unverified for this revision. Earlier results below are historical evidence, including limited live provider checks through local Express.

## Architecture and coverage

The audit followed the static HTML and shared CSS through vanilla JavaScript workspace, account, project library, browser backup, editor, paragraph revision, and appearance modules. ProseMirror supplies the rich editor and Markdown parser. The Express server serves the UI and routes requests through validation, cloud authentication, and project or generation handlers. The Gemini SDK stays server-side. Cloud project documents and version snapshots are stored in Supabase Postgres. Three ordered migrations establish ownership, version triggers, generation usage and active-session enforcement. Render has separate public and restricted staging blueprints, and GitHub Actions builds with runtime dependencies and runs offline regressions.

| Test | Status | Evidence |
| --- | --- | --- |
| Application startup and frontend assets | PASS | Local server returned health and loaded the dashboard and lazy editor. The request regression checked the CSP and absence of production reload, source, and environment-file routes. |
| Development live reload | PASS | An isolated copy used Nodemon and Chromium. Verified one initial event connection, an updated DOM after editing the frontend, an automatic reload after the backend restart, and no idle reload. |
| Navigation, tabs, settings and appearance | PASS | Desktop sidebar collapse and recent-project focus, keyboard skip and Escape, mobile menu, tab switching, light/dark switching, modal closing, and reduced motion exercised in Chromium. |
| Responsive interface | PASS | Layout checked across 320, 390, 768, 850, 1024, and 1440 px. Account form modes and draft/history controls were exercised on mobile. |
| Authentication | PASS locally | Express against a Supabase Auth fixture exercised registration callback, invalid credentials, staging allowlist, valid sign-in, protected requests, recovery and password change, logout and prior-cookie rejection. The browser exercised the four account forms separately. |
| Hosted authentication, SMTP, and direct Data API | BLOCKED | Both hosted suites were skipped. No staging URL, Supabase configuration, or verified accounts were available. Local Docker was unavailable. |
| Research generation | FAIL for one live case | Seven valid inputs returned 200, one returned 503 after retries, and both invalid inputs returned the expected 400. The separate smoke run also produced usable research. |
| Outline generation | PASS live | Both complete runs passed an actual generated brief into the outline endpoint. Reviewed outline used ordered sections, subsections and a conclusion plan. |
| Article generation and four-stage status | PASS in sampled runs | Two live research-to-article runs passed. The reviewed 500-word article was about 492 words and used the approved section plan. Chromium verified completed states for all four stages and retained the existing editor document during a failed stage. |
| Paragraph revision | PASS live and locally | Improve, simplify, expand, shorten and tone returned HTTP 200. Chromium verified review-before-apply, a single targeted paragraph, saving, refreshing, reopening and exporting the result. |
| Provider failures and retry | PASS in controlled cases | Fixture covered invalid credentials, empty candidates, malformed JSON, wrong schema, 429 and 503 backoff, permanent 403 with manual retry, and a browser network interruption. The test confirmed redaction in the response, and the fixture server log showed the configured fake key redacted. |
| Form and API validation | PASS in tested cases | Blank and 251-character topics rejected. A 270,000-character request returned 413. Invalid generation and revision bodies returned 400. Anonymous and foreign-origin requests in cloud mode were denied. |
| Multiple drafts | PASS | Created five UUID drafts, generated the first three through the fixture, edited all five independently, refreshed and reopened all five. Also exercised Save As New, double-click protection, rename, duplicate, and cancel/confirm delete. |
| Draft backup and compatibility | PASS locally | Downloaded and parsed a browser backup. Existing browser draft survived create, duplicate and delete. The backup preflight exercised legacy and current formats. Hosted import and repeat-import behavior were reviewed in code only. |
| Version history and stale saves | PASS locally | Embedded PostgreSQL checked automatic version increment, preserved earlier versions, and rejection of a stale edit. Chromium exercised restoring a past version with the existing PATCH route using a fixture. |
| Database persistence and user isolation | PASS locally | Embedded PostgreSQL applied all three migrations. Created multiple same-owner UUID records and verified independent update and delete. A second account could not read, update, or delete the first account's records or read its versions. Fixture-backed HTTP verified that projects survived logout and sign-in. |
| Expired and revoked sessions | PASS locally | Embedded PostgreSQL verified malformed session identity, wrong owner, missing session and explicit expiry. Project data and generation RPCs were denied after revocation. Hosted JWT replay was blocked by missing staging configuration. |
| Generation limits and usage | PASS locally | Exercised one in-flight job, reservation and completion, quota isolation by owner, the seventh request in a minute and 61st in a 24-hour window. Seeded usage rows only in the isolated database. An unsuccessful generation counted toward usage. |
| Markdown and clipboard | PASS | Compared the complete downloaded Markdown and Chromium clipboard with the editor contents. Reopened and re-exported a revised article. |
| PDF export | PASS in Chromium | Opened the generated PDF with macOS PDFKit. Verified the title, section heading, list items, quote, accented characters, currency, code line break, and link annotation. The OS print dialog was outside this test. |
| DOCX export | PASS after fix | Inspected the actual Word package, heading style, bold/italic marks, numbering, quotation border, external link, Unicode, and multiline code with a blank line. |
| Security review | PASS within local scope | Checked the credential boundary, request sizes, cookie flags, active-session RLS, cross-origin request rejection, and dependency advisories. No claims are made about security of a hosted deployment. |
| Firefox UI | BLOCKED | The macOS Playwright browser could not create its temporary profile. One API-only case under the Firefox project passed independently of the browser launch. |

## Live Gemini assessment

Used the locally configured key with `gemini-3.5-flash-lite` and synthetic inputs. The request matrix made 17 visits to local API endpoints, including two validation cases that did not call Gemini. A separate repo smoke test exercised all three generation endpoints.

| Case | HTTP | Time |
| --- | ---: | ---: |
| Research, simple topic | 200 | 6.29 s |
| Research, technical vector-clock topic | 200 | 6.76 s |
| Research, broad public-library topic | 200 | 16.50 s |
| Research, seed-library brief for middle-school volunteers | 200 | 11.15 s |
| Research, supplied fictional workshop material | 200 | 6.66 s |
| Research, minimal handwriting topic | 503 | 35.77 s |
| Research, ambiguous Mercury topic | 200 | 17.60 s |
| Research, café typography, quotes and euro symbol | 200 | 43.40 s |
| Research, blank / overlong topic | 400 / 400 | 2 / 1 ms |
| Outline from approved brief | 200 | 7.52 s |
| Article from approved brief and outline | 200 | 26.17 s |
| Revision, improve / simplify / expand / shorten / tone | 200 each | 1.63 / 1.81 / 5.36 / 9.19 / 6.21 s |
| Separate repository smoke, research through article | PASS | 43.35 s total |

The technical and audience samples addressed the intended topic and readers. The supplied-material sample preserved all three fictional notes, including the caveat that no outcome was measured, and separated them from suggested source types. The article followed the approved practical sequence and omitted citation URLs. The Mercury response assumed the planet, so an ambiguous topic can produce a coherent result about the wrong interpretation. The revision samples were 41, 29, 60, 16, and 42 words respectively, demonstrating distinct actions. The expanded version inferred a possible confidence benefit that the source paragraph did not explicitly mention. The reviewed article also made a general claim about long-term academic success without evidence in the supplied notes. These examples are reasons to review AI output before publishing. Factual accuracy was not independently verified against external sources.

## Database and security assessment

The database enforces the user and active session through existing RLS, validates project IDs and versions, and stores history via a trigger in the same transaction as project changes. Embedded PostgreSQL verified the actual SQL and policies. The local HTTP fixture verified application routing and error handling. It cannot establish hosted migration permissions, Supabase gateway compatibility, email delivery, or actual JWT revocation on the deployed Data API.

The local source and Git-history scan found no matches for the configured credential or scanned common secret patterns across 51 current paths and 130 historical blobs before writing this report. Only the environment template was tracked. The production configuration rejects Supabase secret and service-role keys and serves no provider credentials to the browser. Full and production-only npm audits both reported zero vulnerabilities. These are bounded checks. They do not establish a blanket security guarantee or rule out every possible secret format. There were no live penetration tests.

## Performance observations

Single local Chromium measurements with an isolated Express fixture server and no network throttling:

| Operation | Observed |
| --- | ---: |
| Cold navigation through visible dashboard heading | 39 ms |
| Open and initialize Markdown editor | 431 ms |
| Fill and save an 85,215-character browser draft | 379 ms |
| Refresh and reopen that draft | 696 ms |

The large draft reopened with identical content. No browser page errors were seen in the measurement run. Gemini elapsed times include network and any retries. The measurements do not represent production load, hosted database latency, or a sustained memory profile.

## Findings and fixes

| Finding | Severity | Reproduction and root cause | Action and retest |
| --- | --- | --- | --- |
| DOCX fenced code lost explicit line breaks | Medium | Export a fenced code block with two lines and a blank line. Unzip `word/document.xml`. The original exporter put literal newlines inside one Word text run, with no `w:br` elements. | Emit an explicit line break on each subsequent code line. XML regression verified two breaks, the blank line, and Unicode text. Full Chromium and integration suites passed. |
| Live research can still fail after automatic retries | High for a live demonstration | Submit the minimal handwriting topic. The live run ended in `GEMINI_UNAVAILABLE`, HTTP 503. Other live inputs completed, and the staged fixture verified exponential backoff and manual recovery. | Left the Gemini model, timeout, and retries in place. No application-side failure to preserve data was reproduced. |
| Ambiguous or unsupported statements in AI output | Medium | Submit “Mercury” with no context, or inspect an article based on the fictional workshop notes. The model selected one interpretation and introduced a general benefit beyond the supplied evidence. | Recorded as a model-output limitation. Editorial review is required for publication. |

## Historical counts and release decision

| Suite or matrix | Executed | Passed | Failed | Blocked |
| --- | ---: | ---: | ---: | ---: |
| Chromium, final run | 15 | 15 | 0 | 0 |
| Node integration and embedded PostgreSQL, final run | 5 | 5 | 0 | 0 |
| Live API request matrix | 17 | 16 | 1 | 0 |
| Separate live Gemini smoke | 1 | 1 | 0 | 0 |
| Firefox project | 1 | 1 | 0 | 14 |
| Hosted cloud and session suites | 0 | 0 | 0 | 2 |
| **Total** | **39** | **38** | **1** | **16** |

Counts exclude diagnostic reruns, PDFKit, the development reload check, the browser performance sample, repository scans, and the two npm audit commands. Four further scenario groups were not executed as standalone tests: native OS printing, scheduled live access-token refresh and inactivity expiry, an intentionally forced full provider timeout or live billing exhaustion, and hosted load with long-running memory profiling or simultaneous writes through separate hosted clients. Hosted import, email delivery and direct Data API acceptance are included in the hosted verification gap. Independent outline regeneration was reviewed, while the exercised outline retry kept its preceding brief. The complete first-time sign-in-to-export journey was verified in separate local components and live Gemini pipelines, without a single hosted run.

One application defect was confirmed and fixed. Two open AI reliability and quality findings remain, alongside the hosted and Firefox verification blockers. Before public deployment, run both hosted acceptance suites on staging with disposable accounts and run browser regressions on a working Firefox runner. For a live demonstration, confirm the Gemini path just before the session and keep a saved draft available to demonstrate editing and export if the provider is unavailable.

## Historical delivery retest

| Check | Result |
| --- | --- |
| Chromium and integration | All 15 Chromium cases and all five Node integration cases passed. The browser run reopened five independently edited drafts after refresh, downloaded Markdown, and generated an actual PDF. The DOCX integration test inspected the Word package and its document XML. |
| Live Gemini | The generation pipeline and independent paragraph revision smoke tests both passed in this earlier retest. The earlier “Handwriting” case also returned HTTP 200 on retest. A separate attempt exhausted outline retries with Google's high-demand HTTP 503 response. Provider availability remains an open risk for a live demonstration. |
| Live Supabase staging | All three migration versions matched the dedicated staging project. Local cloud-mode Express used live Supabase Auth and PostgREST. Two disposable accounts exercised sign-in, two independent drafts, an update and version history, reopening in a fresh session, account isolation, and deletion. Both test accounts were removed. Render-hosted HTTPS, email delivery and the hosted session-revocation suite remain pending. |
| Firefox on macOS | One API-only case passed. Fourteen UI cases were blocked by Playwright Firefox failing to open its temporary profile, including a retry using a different temporary directory. |
| Dependencies and Git | Full and production-only npm audits reported zero vulnerabilities. Git history was reviewed. The credential scan found zero matches across 138 historical blobs and 52 tracked paths before this update. Only `.env.example` was tracked among environment files. |

## Historical live Supabase multi-account audit

26 November 2026. The audit used two preconfigured, email-confirmed disposable accounts against the linked DraftForge-AI-Staging Supabase project. An isolated loopback Express process served the unchanged application in cloud mode. Chromium used separate browser contexts for Accounts A and B. Only records created for this audit were targeted for writes and deletion. Production was outside the audit.

| Test | Account | Status | Actual result and evidence |
| --- | --- | --- | --- |
| Browser login and session creation | A and B | PASS | Both sign-ins returned HTTP 200 and opened the cloud workspace. Each browser received an HttpOnly, SameSite=Lax session cookie with a future expiry. The authenticated session endpoint returned 200. |
| Session persistence after browser refresh | A and B | PASS | Both browsers reloaded the workspace with HTTP 200 and retained authenticated sessions. |
| Project and independent draft creation | A | PASS | Express returned HTTP 201 for three independently created project-backed drafts. |
| Project and independent draft creation | B | PASS | Express returned HTTP 201 for two independently created project-backed drafts. |
| Gemini research | A | PASS | Authenticated HTTP 200 returned a structured brief for the synthetic topic. |
| Gemini outline | A | PASS | Authenticated HTTP 200 returned a structured outline using the live brief. |
| Gemini article | A | PASS | Authenticated HTTP 200 returned Markdown with an article heading using the live brief and outline. |
| Save generated blog draft | A | PASS | Express returned 201 and stored the generated Markdown with its brief and outline. |
| Gemini paragraph revision | A | PASS | Authenticated HTTP 200 returned a structured revision. |
| Edit and save | A | PASS | The browser issued PATCH and received HTTP 200. The draft retained its UUID and advanced from version 1 to 2. |
| Save As New Draft | A | PASS | The browser issued POST and received HTTP 201. The copy had distinct Markdown, a new UUID, and version 1. |
| Draft and session persistence after Express restart | A and B | PASS | Stopped the Express worker and started a new PID. After a browser reload, A reopened five drafts and B reopened two. All retained their Markdown and versions. Both browser sessions survived. |
| Database ownership, unique UUIDs and timestamps | A and B | PASS | Direct PostgREST reads retrieved all seven owner records. The owner columns matched the respective authenticated user claims, UUIDs were unique, timestamps were valid, and stored content and versions matched. |
| Version history and independent updates | A | PASS | Express and PostgREST returned versions 1 and 2 with the original and revised Markdown respectively. The creation timestamp stayed fixed, the update timestamp advanced, and the sibling drafts retained their content and version. |
| Markdown export | A | PASS | The authenticated browser downloaded Markdown and the file contents contained the audit draft heading. |
| DOCX export | A | PASS | The authenticated browser downloaded a DOCX with the ZIP signature. The separate package regression inspected Word XML and formatting. |
| Account isolation through Express and Supabase RLS | A against B | PASS | B's audit projects were absent from A's list. History and edits returned HTTP 404. Direct PostgREST reads of projects and versions and a direct update returned HTTP 200 with zero rows. B's originals were unchanged. |
| Account isolation through Express and Supabase RLS | B against A | PASS | A's audit projects were absent from B's list. History and edits returned HTTP 404. Direct PostgREST reads and updates returned HTTP 200 with zero rows. A's originals were unchanged. |
| Browser logout and previous cookie replay | A and B | PASS | The Sign Out control returned HTTP 200 and cleared the browser cookie. The signed-out browser and a request with the prior cookie each received HTTP 401 on the protected projects API. |
| Supabase session revocation and old refresh token | A and B | PASS | Before each access JWT expired, the active-session RPC returned HTTP 200 with `false`, and the project Data API returned HTTP 200 with zero visible rows. Neither original refresh token could be exchanged after logout. Supabase returned HTTP 400 for both. |
| Delete audit drafts and confirm cascading history cleanup | A and B | PASS | Five A drafts and two B drafts returned HTTP 204 on deletion. Owner PostgREST queries confirmed zero corresponding project and version rows. |
| PDF export | A | PASS | Chromium generated actual PDF bytes and retained the source hyperlink. The initial harness waited for print-only markup to be visible in screen media. Waiting for the markup to exist resolved the harness timeout. Native OS printing remains outside scope. |
| Automatic access refresh | A and B | PASS | Advanced only the isolated Express clock to the access-expiry threshold. The app made a real Supabase refresh request, issued a cookie with a rotated refresh token, and preserved the original absolute session expiry. An earlier auxiliary browser setup timed out for A before the refresh request, then the controlled-clock retest passed. |
| Absolute application session expiry | A and B | PASS | Moved only the isolated Express clock past each genuine session's absolute expiry. The previously accepted cookie received HTTP 401. Restored the real clock, logged out both test sessions and confirmed the prior cookies returned 401. |
| Natural provider expiry and hosted session controls | A and B | BLOCKED | The audit did not wait for real JWT expiry or exercise a deployed HTTPS instance, provider inactivity rules, email delivery or callback acceptance. The controlled-clock test establishes application expiry and live refresh behavior. |

The access JWTs were still within their signed lifetimes at logout. Supabase reported their sessions inactive and rejected refresh-token reuse. The direct Data API replay happened after the audit rows had been cleaned up, so the active-session RPC is the direct evidence of provider session invalidation in this run. Cross-account RLS checks used known existing records in both directions.

All seven audit drafts and their version snapshots were removed. The two preconfigured accounts were retained because their exclusive creation for this audit was not independently established. Routine generation usage accounting was left in staging. The audit did not change production data, database policies or application code.

The separate regression rerun passed all 15 Chromium cases and all five integration cases. These suites used fixtures and embedded PostgreSQL. The authenticated staging rows above record the live Gemini, Supabase and browser evidence.

**Deployment assessment.** The audited workflows passed against staging Supabase through loopback Express. Public deployment still requires an HTTPS staging acceptance run for secure cookies, email confirmation and recovery, and provider session expiry. The standing Firefox and AI reliability findings from earlier runs still apply.

## Railway production repair verification — 26 November 2026

Railway's configured `SUPABASE_URL` was a Supabase Dashboard page. The configured `APP_ORIGIN` matched the Railway HTTPS domain. The application's previous generic HTTPS error covered both URLs. The latest inspected Railway deployment was marked crashed, used Node 26.13.1, and had no configured healthcheck. The public health endpoint returned Railway's fallback HTTP 404 on the final check.

| Check | Result | Evidence |
| --- | --- | --- |
| Clean Node 24.21.0 production install, editor build and `npm start` | PASS | Used a temporary checkout copy with production dependencies and isolated fixture settings. Express bound to the assigned port on `0.0.0.0`. Health returned 200, the served editor asset matched the built file, the anonymous projects request returned 401, and the home page returned 303 to `/account`. |
| Node integration | 8 passed | Process startup and failure cases, cloud configuration, mock PKCE and sessions, embedded PostgreSQL ownership and isolation, backups, and DOCX. |
| Playwright Chromium | 15 passed | Editor, multiple drafts, version history, project workflows, and fixture-backed Gemini failure handling. |
| Playwright Firefox | 1 passed, 14 blocked | The API-only case passed. Firefox exited on launch because it could not open its temporary profile. |
| Local development | PASS | `npm run dev` bound to loopback. The dashboard and development health endpoint returned 200. |
| Dependency and Git checks | PASS | `npm audit` reported zero vulnerabilities. `git diff --check` passed. The tracked-file credential-pattern scan found zero matches. |
| Live Supabase and Gemini suites | 4 skipped | The hosted tests require disposable accounts on configured staging. The Gemini tests require explicit opt-in and make paid API requests. |
| Live Railway | BLOCKED | Replace `SUPABASE_URL` with the Project URL, pin Railpack to Node 24, configure the deployment healthcheck, and deploy the reviewed Git commit. Hosted auth and generation remain unverified for this release. |

See [Railway production setup](../DEPLOYMENT.md#railway-production) for service variables, commands, and the release checks.

### Railway stabilisation follow-up

On Node 24.21.0, a clean `npm ci`, editor build, and an isolated production `npm start` passed. Startup served the prebuilt editor without running a second build. The integration suite passed 10 tests, including credential selection with both environments configured, readiness during a mocked provider outage, graceful SIGTERM, concurrent draft creation, and generation reservation cleanup. Chromium passed all 15 cases. Firefox's API case passed, while 14 browser cases could not launch because Firefox could not open its temporary profile. The four opt-in live tests were skipped. The package audit reported zero advisories, and no live deployments or migrations were performed.

Keep Railway's healthcheck on `/api/health`. Use `/api/ready` to check the selected Supabase Auth API independently. Live provider availability, the Railway shutdown path, and full Gemini timeout and disconnect coverage remain pending.

### First production deployment safeguards

Startup now rejects a missing or disabled staging flag in the Railway staging environment and rejects an application origin that disagrees with the Railway public domain. The isolated cloud fixture verifies callback URL generation and checks that a dropped Supabase connection makes readiness return 503 while liveness stays healthy. Rollback and deployment-drain settings are documented in the Railway runbook. Production credentials, provider availability, migration state, and callbacks still require live acceptance.

## Research-first product alignment

The workspace now lets users edit the structured brief and outline in their existing review panels. Generate Blog reuses both reviewed artifacts when present, starts with the outline if only the brief is available, and runs all three stages from a blank workspace. Changing the brief leaves the current outline available for review. Link suggestions remain research leads, and the original notes remain visible and saved. Tone and word target reach the Gemini request, but live style, length, and evidence fidelity still need acceptance.

Production and staging each require their own project reference. Supplying the other reference is optional and enables the same-project guard. Hosted targets only read the scoped URL and publishable key for the selected environment. Legacy anon JWTs must contain the matching reference. Opaque publishable keys are checked by Supabase when used. The hosted staging revocation test still requires both references to guard its direct staging API calls.

### Database security by table

| Table | Access and ownership |
| --- | --- |
| `public.projects` | RLS applies ownership and active-session policies to all operations. Authenticated users can read or delete their rows, insert permitted columns for their own account, and update the document column. An owner-scoped legacy ID prevents duplicate imports. |
| `public.project_versions` | RLS permits authenticated reads only when the current session is active and the parent project belongs to the user. An internal trigger records versions. The parent foreign key cascades on deletion. |
| `public.generation_usage` | RLS is enabled and direct application-role access is revoked. The reservation and completion RPCs require an active session and scope changes to the authenticated owner. |
| `auth.users`, `auth.sessions` | Supabase-managed tables. The app migrations reference the user ID and check session ownership and expiry via a restricted database function. Deployed provider grants and session behavior need hosted verification. |

### API boundary

| Routes | Reviewed behavior |
| --- | --- |
| `GET /api/health`, `GET /api/ready` | Public. Liveness requires no provider call. Readiness checks the selected Supabase Auth settings endpoint on a bounded timeout. It does not exercise authenticated project queries or Gemini. |
| `GET /account`, `GET /auth/callback`, `GET /auth/session`, `POST /auth/:action` | Account page and PKCE callback are public entry points. Session lookup requires an active session. Mutations enforce the canonical origin, account rate limit, and action-specific validation. |
| `GET /api/projects`, `POST /api/projects`, `GET /api/projects/:id/versions`, `PATCH /api/projects/:id`, `DELETE /api/projects/:id` | Cloud authentication precedes routing. Requests pass user tokens to the RLS-protected API. UUIDs and documents are validated, and edit and delete operations check expected versions. |
| `POST /api/research`, `/api/research-brief`, `/api/outline`, `/api/generate`, `/api/article`, `/api/revise`, `/api/export/docx` | Cloud mode requires a session. Generation validates bounded inputs, uses server-only credentials, enforces account usage, and handles provider errors and cancellation. Export validates the document body. Browser-only mode remains available on loopback. |

The three existing migrations were applied in the local embedded PostgreSQL test only. No remote migration, deployment, credential change, or database write was made.

The latest recorded QA run, the local fixture-backed product-alignment run, passed 10 integration tests and 16 Chromium tests on Node 24.21.0. The new browser case checked that edits, tone, and word target reach the mocked Gemini request, that Generate Blog skips completed stages, and that both edited artifacts are saved. An occupied default test port blocked the first launch. The suite passed on an alternate port. Firefox and live provider acceptance were outside this rerun.
