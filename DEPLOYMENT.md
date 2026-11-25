# Deploy DraftForge AI

DraftForge runs as one Node.js and Express web service on Render. Express serves the browser dashboard, account pages, exports and same-origin APIs. Supabase Auth manages accounts. Supabase Postgres stores projects, version history and per-account AI usage. Express calls Gemini with a server-only key.

## 1. Prepare GitHub

1. Review your branch and confirm that `.env`, environment-specific variants, private keys and local test credentials are absent from the Git index and history. `.env.example` is the tracked template.
2. Run `npm ci`, `npm run test:integration` and `npm run test:cross-browser`. Install Chromium and Firefox with `npx playwright install chromium firefox` if needed.
3. Push the reviewed code to GitHub and merge it into `main` after [Quality checks](.github/workflows/quality.yml) pass. The workflow runs tests and production builds without deploying.

If a credential has previously been shared or committed, revoke and replace it before release.

## 2. Prepare Supabase production

1. Create a dedicated production Supabase project. Obtain its Project URL and publishable key from the dashboard. Use the same project for authentication and storage. Keep the database password and Supabase management credentials outside Render and Git.
2. Install the Supabase CLI, sign in and confirm the target project reference. Back up an existing database before applying changes. From the repository root run:

   ```sh
   supabase login
   supabase link --project-ref YOUR_PRODUCTION_PROJECT_REF
   supabase db push --dry-run
   supabase db push
   ```

   Confirm all three repository migrations are applied in filename order: [projects, versions and generation usage](supabase/migrations/202611220001_projects.sql), [session status verification](supabase/migrations/202611230001_session_status.sql), and [RLS and generation RPC session enforcement](supabase/migrations/202611240001_enforce_active_sessions.sql). Run these through a migration role that owns the existing functions and can read `auth.sessions`. For future releases, review and apply any new migrations before deploying code that depends on them.
3. Under Authentication, enable email/password sign-in and new user signups, keep email confirmation enabled, and configure a verified sender through custom SMTP. Keep SMTP credentials in Supabase. Disable email-provider link rewriting for authentication emails. The browser that requests confirmation or recovery must open the link because the app uses PKCE. [Supabase SMTP setup](https://supabase.com/docs/guides/auth/auth-smtp)
4. Under Authentication → URL Configuration, set **Site URL** to the public HTTPS origin used by the app. Add the exact `https://YOUR_PUBLIC_HOST/auth/callback` to **Redirect URLs**. Configure signup and recovery templates to use Supabase's confirmation URL so they return a PKCE code. Use the exact same origin for Render's `APP_ORIGIN`. [Supabase redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)

The migrations enable RLS on projects, project versions and generation usage. Project CRUD is scoped to the authenticated owner. Project versions are owner-readable and written by a database trigger. The API uses each user's access token for database operations. Generation is limited to one in-flight request, six operations per minute and 60 per 24 hours per account. Set Gemini quota and monitor usage for public signup since the application's account limits do not cap aggregate usage. Browser-only drafts can be exported and imported after signing in. Keep the backup and verify the imported content before clearing browser storage. See the [draft backup and import instructions](docs/staging.md#browser-draft-migration).

## 3. Create the Render service

1. Sign in to Render and authorize its GitHub integration for the DraftForge repository. In the Render dashboard, create a **Blueprint**, connect the repository and select `main`.
2. Set **Blueprint Path** to `render-production.yaml`. Confirm the service is a paid Starter Node web service and review the cost before provisioning. The root `render.yaml` defines the separate allowlisted staging service. [Render Blueprint setup](https://render.com/docs/infrastructure-as-code)
3. Enter the runtime values below. Use the Render HTTPS hostname that will belong to the service, or a custom hostname you control. For a custom hostname, add it under the web service's **Custom Domains**, publish Render's DNS records and wait for TLS to finish. Send users to the hostname configured in `APP_ORIGIN`. If it changes, update Render and Supabase together. [Render custom domains](https://render.com/docs/custom-domains)
4. Deploy the Blueprint and check the initial build and runtime logs. If the service is assigned a different hostname than expected, correct the Render environment and Supabase Auth settings and redeploy before testing.

| Setting | Required value or source |
| --- | --- |
| `APP_ORIGIN` | Canonical HTTPS origin, with no path, query or fragment. |
| `SUPABASE_URL` | HTTPS API origin of the production Supabase project. |
| `SUPABASE_PUBLISHABLE_KEY` | Publishable key from that project. Legacy `anon` keys are also supported. |
| `SESSION_SECRET` | 32 random bytes in hexadecimal. Generate privately with `openssl rand -hex 32` and keep the same value across deploys. Rotating it signs users out. |
| `GEMINI_API_KEY` | Private production Gemini API key from your Google project. Restrict it to the Gemini API and confirm the project quota. |
| `GEMINI_MODEL` | Optional override. Omit it to use the existing application default. |
| `NODE_VERSION`, `NODE_ENV`, `DRAFTFORGE_MODE`, `DRAFTFORGE_STAGING` | The production Blueprint sets these to `22.x`, `production`, `cloud` and `0`. |
| `PORT` | Supplied by Render. Express listens on `0.0.0.0` in production. |

Build command: `npm ci --omit=dev && npm run build:editor`. Start command: `node server/server.js`. Health check: `/api/health`. Enter credentials through Render's Environment settings only. Production reads process environment values, and local development continues to read the local `.env` file. A Supabase secret or service-role key is unnecessary.

## 4. Verify the deployed site

- Open the HTTPS URL. Check that the Gemini API key, session secret and any privileged Supabase credentials are absent from downloaded JS and HTML. Confirm `/api/health` returns `{"status":"ok"}` and an anonymous request to `/api/projects` returns 401. The health check only verifies that Express is responding.
- In a clean browser, register two independent accounts and confirm both by email. Verify sign-in, sign-out, password recovery and sign-in with the new password.
- As the first account, generate a research brief, outline and article using Gemini. Edit and save the project, save a new version, reopen in a second browser session, and verify Markdown and DOCX export. Confirm that the second account cannot list, edit or read the first account's project or version history, even when given its project ID.
- Optionally automate the two-account check with `npm run test:cloud:live`. In a private environment set `DRAFTFORGE_RUN_CLOUD_LIVE=1`, `DRAFTFORGE_CLOUD_URL`, `DRAFTFORGE_TEST_USER_A`, `DRAFTFORGE_TEST_PASSWORD_A`, `DRAFTFORGE_TEST_USER_B` and `DRAFTFORGE_TEST_PASSWORD_B`. Use two verified disposable accounts. This consumes Gemini quota and deletes its test project on cleanup.
- Before public release, run the session revocation check against a migrated, isolated hosted staging instance. Use the two verified account variables and `DRAFTFORGE_CLOUD_URL` listed above. In the same private shell supply the staging `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and its matching `SESSION_SECRET`, then run `DRAFTFORGE_RUN_SESSION_LIVE=1 npm run test:session:live`. Allow multiple sessions per user for the test. The test uses the staging secret in memory to recover the original JWT for replay, creates and removes two test projects, and does not call Gemini. Keep the secret out of CI logs and command history.

## 5. Troubleshooting

| Symptom | Check |
| --- | --- |
| Build fails or editor assets return 404 | Review the Render build log and verify that the production build command generated `public/vendor/editor.js`. |
| Startup fails | Verify required Render environment variables, valid HTTPS origins, a publishable Supabase key and a correctly formatted session secret. Read logs without copying credentials into support requests. |
| Sign-in or confirmation fails | Verify the exact browser origin, Site URL, callback allowlist, email templates and SMTP. Open a fresh email link in the initiating browser. |
| Projects fail to load | Confirm the Render Supabase URL and key belong to the migrated project and that all three migrations have been applied. |
| Gemini returns 429 or 503 | Check whether the response refers to the account limit or Gemini quota. Wait and retry the failed stage. For persistent failures, check Render logs and Gemini quota, model access and key restrictions. |

## 6. Release updates and roll back

Push changes through GitHub, wait for Quality checks, review any migrations and back up before updating production data structures. The Blueprint disables automatic app deploys. In Render, use **Manual Deploy** to deploy the reviewed commit, then rerun the hosted smoke checks. Keep the previously verified deploy available for rollback in the Render dashboard. Rolling back the web service does not roll back Supabase migrations. Keep each schema change compatible with the preceding release or prepare a separately reviewed recovery procedure before releasing it.
