# ChannelizeAI cloud staging

## Implementation checklist

- [x] Review the existing editor, generation stages, local draft store, dependency audit and CI.
- [x] Preserve local mode and add a Supabase Auth and PostgREST adapter behind Express.
- [x] Add owner-scoped projects, append-only history, and per-account generation usage reservations.
- [x] Add browser-draft backup and import and native DOCX export.
- [x] Prepare the restricted Render Blueprint and CI integration suite.
- [x] Verify all three migrations are applied to the dedicated Supabase staging project.
- [ ] Deploy restricted staging and verify registration, recovery, and acceptance with real accounts.
- [ ] Review staging evidence before approving any public exposure.

## Architecture

The browser uses same-origin Express routes. In cloud mode Express exchanges Supabase Auth credentials and PKCE codes server-side and stores provider tokens in authenticated-encrypted HttpOnly cookies. Express calls PostgREST with the authenticated Supabase token. HTTPS uses Secure, host-only cookies. Each protected request verifies that its provider session still exists. A signed-out cookie cannot be replayed while its old access token is unexpired. The hosted API checks the session and Origin on mutations. Gemini stays behind Express with the same response contracts and backoff.

Supabase Auth owns user identities. [The migration](../supabase/migrations/202611220001_projects.sql) stores the working document as JSONB under a relational owner, with an immutable version appended on each save. The document carries the brief fields, research material, generated research, outline and Markdown. Changes use optimistic versions. RLS scopes projects and version reads to their owners. Generation usage reservations serialize requests per account and limit generation to six operations per minute and 60 per day.

## Run locally without external credentials

- **Local workspace:** Use Node 22 or newer, run `npm ci` and `npm run dev`, and open [the local workspace](http://127.0.0.1:3000). Browser drafts, editing, backup, and exports work without Supabase. Gemini generation needs a private Developer API key. The default model is `gemini-3.5-flash-lite`.
- **Offline integration tests:** Run `npm run test:integration` to exercise auth against a loopback fixture, apply the migrations in embedded PostgreSQL, and test exports and draft preflight. No account, Docker, or secrets are required.
- **Full local Supabase:** Install Docker and a current Supabase CLI, then run `supabase start` at the project root. The CLI applies the migrations. Use the API URL and publishable key emitted by that **local** stack, set `DRAFTFORGE_MODE=cloud`, set `APP_ORIGIN=http://127.0.0.1:3000`, and generate a private `SESSION_SECRET`. Start ChannelizeAI and open the exact configured origin. Read confirmation and recovery mail in the local Mailpit URL shown by `supabase status`. Hosted credentials and SMTP are unnecessary for this option.

### Migration commands

Run `npm run db:verify` to check the SQL in isolated embedded PostgreSQL. A passing local test does not authorize remote migration execution.

Before applying a remote migration:

1. Confirm the intended Supabase project reference and inspect its existing migration history with read-only access.
2. Review the pending SQL and its impact. Confirm the backup and recovery plan, then review the output of `supabase db push --dry-run` against the verified target.
3. Obtain explicit approval for the reviewed SQL and target project before running `supabase db push` or applying SQL in the dashboard. Production requires separate explicit approval. Staging approval does not authorize production migrations.

Use Supabase CLI login or a private `SUPABASE_ACCESS_TOKEN`. Supply the database password privately if prompted. Never run a database reset against staging.

## External setup

1. Create or identify a dedicated Supabase staging project. Follow the migration review and approval steps above. Before deploying the updated app, verify that the three required migrations are applied in filename order. Apply only approved pending migrations.
2. Enable email/password authentication, require email confirmation, and configure SMTP for actual test recipients. Set the site URL to the staging HTTPS origin and allowlist its exact `/auth/callback` URL. Use confirmation and recovery email flows that redirect to the application with a PKCE code. Open the link in the browser that initiated the request.
3. Create two distinct verified staging test accounts. Put both emails in the staging allowlist. Keep their passwords out of Git and chat.
4. Authorize GitHub access in Render and provision the Blueprint only after its plan is approved. Set `APP_ORIGIN` to the exact HTTPS origin, and configure `SUPABASE_STAGING_URL`, `SUPABASE_STAGING_PUBLISHABLE_KEY`, `STAGING_ALLOWED_EMAILS`, a fresh staging `GEMINI_API_KEY`, an optional `GEMINI_MODEL` override, and a 32-byte random `SESSION_SECRET` encoded as 64 hex characters. Generate the session secret privately. A Supabase service-role key is unnecessary. The Blueprint disables automatic deploys and uses Node 22 and `/api/health`.
5. Verify DNS and TLS. Disable the default Render subdomain after the custom domain works. Staging accounts must be allowlisted. If the perimeter must also hide the account page and static assets, add an ingress access gate before provisioning.
6. Verify email signup and recovery, session refresh and revocation, authenticated project persistence across devices, and cross-account denial. Roll back the app to a compatible release if needed. Use the separate database restore procedure for data recovery.

### External values to supply

| Where | Value |
| --- | --- |
| Render environment | `APP_ORIGIN` is the exact HTTPS origin with no path. |
| Supabase project API settings to Render | `SUPABASE_STAGING_URL` and `SUPABASE_STAGING_PUBLISHABLE_KEY` from the same staging project. Use the publishable key. |
| Render secret | `SESSION_SECRET`, a fresh value from `openssl rand -hex 32`. Rotating it invalidates existing session cookies. |
| Render provider variables | `GEMINI_API_KEY`, a dedicated staging key, and an optional `GEMINI_MODEL` override. |
| Render staging allowlist | `STAGING_ALLOWED_EMAILS`, a comma-separated list of approved verified accounts. |
| Supabase Auth URL settings | Site URL equal to `APP_ORIGIN` and exact allowed callback `APP_ORIGIN/auth/callback`. Use the confirmation URL in signup and recovery email templates so Supabase returns a PKCE code. |
| Supabase SMTP settings | SMTP host, port, username, password, verified sender address and sender name. |
| Deployment administration | Supabase project reference and database access for migration. Render GitHub repository authorization, plan approval, and DNS access for the chosen domain. |
| Optional hosted acceptance test | `DRAFTFORGE_CLOUD_URL` and the two account email/password pairs listed under Verification. Keep them in a private test environment. |

The Blueprint sets the operating mode, staging flag and Node version. Render supplies `PORT`. Neither a database URL nor a service-role key is needed by the application.

## Browser draft migration

At the original browser origin, open **My Drafts → Back Up Projects** and retain the downloaded JSON. Run `npm run drafts:check -- /path/to/channelizeai-projects.json` for a read-only preflight that checks format, project fields, duplicates and upload size. In the signed-in cloud workspace, select **My Drafts → Import Draft Backup**. Review the confirmation and the counts for added, existing, and failed entries. Re-importing the same legacy IDs does not overwrite cloud changes. The browser records and the backup remain available. **Back Up Projects** exports the current saved projects, and **Back Up Browser Drafts** exports the local records on the current origin. Database backups cover server-side version history.

## Verification commands

- Run `npm run test:integration`, then `npm test` with Playwright Chromium installed. Use `npm run test:cross-browser` after installing both Chromium and Firefox.
- With the normal local server running, use `DRAFTFORGE_RUN_LIVE=1 npm run test:live` for real Gemini generation.
- For staging, use disposable verified accounts and perform the hosted acceptance checklist above. Real generation may consume staging quota.

For the opt-in hosted smoke test, set `DRAFTFORGE_CLOUD_URL`, `DRAFTFORGE_TEST_USER_A`, `DRAFTFORGE_TEST_PASSWORD_A`, `DRAFTFORGE_TEST_USER_B`, and `DRAFTFORGE_TEST_PASSWORD_B` in a private environment. Run `DRAFTFORGE_RUN_CLOUD_LIVE=1 npm run test:cloud:live`. It tests separate sessions, project isolation, real generation and DOCX export, then removes the test project it created. Email delivery and confirmation still require a manual check.

Set `SUPABASE_STAGING_PROJECT_REF` for staging startup. The staging live revocation test also requires `SUPABASE_PRODUCTION_PROJECT_REF` as an independent guard. Local cloud mode and restricted hosted staging use only the staging URL and key.

For Railway staging use a separate environment named `staging`, with `DRAFTFORGE_STAGING=1`, the staging URL and key, and `STAGING_ALLOWED_EMAILS`. Use Node 24, build with `npm run build:editor`, start with `npm start`, and use `/api/health` for Railway's healthcheck. Verify `/api/ready` separately before live acceptance.
