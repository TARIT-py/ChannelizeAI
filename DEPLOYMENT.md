# Deploy ChannelizeAI

ChannelizeAI runs as one Node.js and Express web service on Railway or Render. Express serves the browser dashboard, account pages, exports and same-origin APIs. Supabase Auth manages accounts. Supabase Postgres stores projects, version history and per-account AI usage. Express calls Gemini with a server-only key.

## 1. Prepare GitHub

1. Review your branch and confirm that `.env`, environment-specific variants, private keys and local test credentials are absent from the Git index and history. `.env.example` is the tracked template.
2. Run `npm ci`, `npm run test:integration` and `npm run test:cross-browser`. Install Chromium and Firefox with `npx playwright install chromium firefox` if needed.
3. Push the reviewed code to GitHub and merge it into `main` after [Quality checks](.github/workflows/quality.yml) pass. The workflow runs tests and production builds without deploying.

If a credential has previously been shared or committed, revoke and replace it before release.

## 2. Prepare Supabase production

1. Create a dedicated production Supabase project. Obtain its Project URL and publishable key from the dashboard. Use the same project for authentication and storage. Keep the database password and Supabase management credentials outside the app service and Git.
2. Install the Supabase CLI, sign in and confirm the target project reference. Back up an existing database before applying changes. From the repository root run:

   ```sh
   supabase login
   supabase link --project-ref YOUR_PRODUCTION_PROJECT_REF
   supabase db push --dry-run
   supabase db push
   ```

   Confirm all three repository migrations are applied in filename order: [projects, versions and generation usage](supabase/migrations/202611220001_projects.sql), [session status verification](supabase/migrations/202611230001_session_status.sql), and [RLS and generation RPC session enforcement](supabase/migrations/202611240001_enforce_active_sessions.sql). Run these through a migration role that owns the existing functions and can read `auth.sessions`. For future releases, review and apply any new migrations before deploying code that depends on them.
3. Under Authentication, enable email/password sign-in and new user signups, keep email confirmation enabled, and configure a verified sender through custom SMTP. Keep SMTP credentials in Supabase. Disable email-provider link rewriting for authentication emails. The browser that requests confirmation or recovery must open the link because the app uses PKCE. [Supabase SMTP setup](https://supabase.com/docs/guides/auth/auth-smtp)
4. Under Authentication → URL Configuration, set **Site URL** to the public HTTPS origin used by the app. Add the exact `https://YOUR_PUBLIC_HOST/auth/callback` to **Redirect URLs**. Configure signup and recovery templates to use Supabase's confirmation URL so they return a PKCE code. Use the exact same origin for the app service's `APP_ORIGIN`. [Supabase redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)

The migrations enable RLS on projects, project versions and generation usage. Project CRUD is scoped to the authenticated owner. Project versions are owner-readable and written by a database trigger. The API uses each user's access token for database operations. Generation is limited to one in-flight request, six operations per minute and 60 per 24 hours per account. Set a Gemini project quota and monitor usage for public signup since the application's account limits do not cap aggregate usage. Browser-only drafts can be exported and imported after signing in. Keep the backup and verify the imported content before clearing browser storage. See the [draft backup and import instructions](docs/staging.md#browser-draft-migration).

## Supabase environment separation

Local cloud mode and restricted Render staging select only staging credentials. Railway production and unrestricted hosted production select only production credentials. For a separate Railway environment named `staging`, set `DRAFTFORGE_STAGING=1` and the staging allowlist. Set the project reference for the selected environment. If you configure the other reference as an additional isolation check, the two must differ. Supply only the selected environment's URL, key and session secret. Set local `APP_ORIGIN=http://127.0.0.1:3000` and allow its `/auth/callback` URL in staging. Allow the staging hosted callback only in staging and the Railway callback only in production.

Review each migration in staging first. For each environment separately, confirm the linked Supabase project reference, run `supabase db push --dry-run`, review the result, and approve application for that specific project. Use disposable staging accounts and data. Keep production data and migration execution outside staging tests.

## Railway production

In Railway's **production** environment, select the existing ChannelizeAI service by its provisioned name, **DraftForgeAI**. Use the GitHub repository's `main` branch and repository root (`/`). Select **Railpack**, set the **Build Command** to `npm run build:editor`, set the **Start Command** to `npm start`, and set the **Healthcheck Path** to `/api/health`. Railpack installs from the lockfile before building. The editor build uses esbuild, which is a runtime dependency. The start command launches Express using the bundle prepared during the build. Set `RAILPACK_NODE_VERSION=24` explicitly and confirm the selected major in the next build log. Railpack gives this variable priority over the repository engine range. [Railway build configuration](https://docs.railway.com/builds/build-configuration)

Set these service variables in Railway.

| Variable | Value |
| --- | --- |
| `RAILPACK_NODE_VERSION` | `24`. |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | Set to `20` to allow the application shutdown and request cleanup to run. |
| `NODE_ENV` | `production`. Railway service detection also enables hosted mode when this is absent. |
| `DRAFTFORGE_MODE` | `cloud`. Hosted mode always enables cloud authentication. |
| `DRAFTFORGE_STAGING` | `0` for public production. |
| `APP_ORIGIN` | `https://draftforgeai-production.up.railway.app`. You may omit the variable to derive the HTTPS origin from Railway's public domain. A blank, invalid, or mismatched value fails startup. |
| `SUPABASE_PRODUCTION_PROJECT_REF` | Required production project reference. `SUPABASE_STAGING_PROJECT_REF` is optional and must differ if supplied. |
| `SUPABASE_PRODUCTION_URL` | Project URL from Supabase's Connect dialog, for example `https://your-project.supabase.co`. The Dashboard page URL, database connection string, and API URLs with paths fail startup. Use the standard project hostname so it can be matched to the configured reference. |
| `SUPABASE_PRODUCTION_PUBLISHABLE_KEY` | The publishable key from the same project. A legacy anon key also works. |
| `SESSION_SECRET` | Exactly 64 hexadecimal characters from 32 random bytes. Keep the existing valid value across deploys to preserve sessions. Generate a new value privately with `openssl rand -hex 32` only when provisioning or rotating the secret. |
| `GEMINI_API_KEY` | Private Gemini Developer API key for the selected Railway environment. |
| `GEMINI_MODEL` | Optional override. The default is `gemini-3.5-flash-lite`. |
| `PORT`, `RAILWAY_ENVIRONMENT_ID`, `RAILWAY_PUBLIC_DOMAIN` | Railway-provided variables. The app binds to `0.0.0.0` and uses Railway's `PORT`. |

In **Networking**, attach `draftforgeai-production.up.railway.app` to this service. Let Railway use the service port, or make an explicit target port match the actual listener. In Supabase Auth set the **Site URL** to `https://draftforgeai-production.up.railway.app` and allow `https://draftforgeai-production.up.railway.app/auth/callback`. Confirm the existing migrations are already applied before using account and project routes. [Railway public networking](https://docs.railway.com/networking/public-networking)

After the reviewed commit deploys:

1. Check that the build produced `public/vendor/editor.js`. In runtime logs, look for `ChannelizeAI listening on 0.0.0.0:<port>`.
2. Request `curl -i https://draftforgeai-production.up.railway.app/api/health`. Expect HTTP 200 and `{"status":"ok","environment":"production"}` without credentials. A Railway fallback 404 warrants checking the domain attachment and deployment state. A 502 warrants checking startup logs, the listen address, and target port.
3. Check `/api/ready` for HTTP 200 and `{"status":"ready","supabase":"available"}`. A 503 means the Supabase Auth settings endpoint could not be reached with the selected key. This check does not authenticate a user, examine database policies, or call Gemini. Keep Railway on `/api/health` so a temporary provider outage does not block activation.
4. Request `curl -i https://draftforgeai-production.up.railway.app/api/projects` without cookies and expect HTTP 401. Open the home page and confirm it redirects to `/account`.
5. Run the account, project and Gemini acceptance checks below on isolated hosted staging with disposable accounts. Liveness checks Express only. Production provider and database acceptance require separate verification.

Railway troubleshooting

| Symptom | Action |
| --- | --- |
| `SUPABASE_PRODUCTION_URL must be the Project URL` | Copy the Project URL from the project's **Connect** dialog and confirm the publishable key is from the same project. |
| Missing cloud setting or HTTPS validation error | Read the variable name in the startup error. Use HTTPS origins in Railway and a 64-character hexadecimal session secret. |
| `Railway requires an assigned PORT` | Confirm the public service has a Railway runtime port and that its start command preserves the injected environment. |
| Build log shows Node 26 | Set `RAILPACK_NODE_VERSION=24` on this service in the production environment and trigger a new build of the reviewed commit. |
| Fallback 404 or a 502 | Check the deployment state and listener log, then confirm the public domain attachment and target port. |

## Railway staging

Select the **DraftForgeAI-Staging** service in the **staging** environment. Use
Railpack with build command `npm run build:editor`, start command `npm start`,
and healthcheck path `/api/health`. Confirm the staging source points to the
reviewed revision before deployment.

| Variable | Staging value |
| --- | --- |
| `NODE_ENV`, `DRAFTFORGE_MODE`, `DRAFTFORGE_STAGING` | `production`, `cloud`, `1`. |
| `RAILPACK_NODE_VERSION`, `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | `24` and `20`. |
| `APP_ORIGIN` | Exact HTTPS staging origin. Omit it to use the Railway public domain. |
| `SUPABASE_STAGING_PROJECT_REF`, `SUPABASE_STAGING_URL`, `SUPABASE_STAGING_PUBLISHABLE_KEY` | Reference, Project URL, and publishable key from the isolated staging Supabase project. |
| `SUPABASE_PRODUCTION_PROJECT_REF` | Production project reference for the environment isolation guard and session revocation test. |
| `SESSION_SECRET` | Existing staging session secret, encoded as 64 hexadecimal characters. |
| `STAGING_ALLOWED_EMAILS` | Comma-separated addresses for approved staging users, including the two disposable test accounts. |
| `GEMINI_API_KEY` | Private Gemini Developer API key for staging. |
| `GEMINI_MODEL` | Omit to use `gemini-3.5-flash-lite`. An override must support Gemini JSON Schema output. |

Railway supplies `PORT`, `RAILWAY_ENVIRONMENT_ID`, `RAILWAY_ENVIRONMENT_NAME`, and
`RAILWAY_PUBLIC_DOMAIN`. Use the existing staging schema and session secret.
Keep production configuration scoped to the separate **DraftForgeAI** service.
[Railway service variables](https://docs.railway.com/variables)

1. Deploy the reviewed revision to staging after approval. Check the build and runtime logs, `/api/health`, and `/api/ready`.
2. Use disposable staging accounts to run the complete four-stage workflow with supplied material, verify the final word count, and save and reopen a draft in a new session. Run the hosted acceptance and session revocation suites below.
3. Compare the production deployment and health status with their pre-staging baseline. Production release requires successful staging acceptance and separate approval.

### Railway rollback

Use **Service → Deployments → Rollback** only for a previously verified revision. Railway restores the image and its saved variables, so first confirm that the target revision and variable snapshot both point to production Supabase and use the expected variable names. If there is no verified deployment, fix forward from a reviewed revision. After rollback, recheck the listener, health, readiness, anonymous project denial, and callback origin. Keep database migration history and user data intact. [Railway deployment actions](https://docs.railway.com/deployments/deployment-actions) · [Railway deployment teardown](https://docs.railway.com/deployments/deployment-teardown)

## Render alternative hosting

1. Sign in to Render and authorize its GitHub integration for the repository that hosts ChannelizeAI. In the Render dashboard, create a **Blueprint**, connect the repository and select `main`.
2. Set **Blueprint Path** to `render-production.yaml`. Confirm the service is a paid Starter Node web service and review the cost before provisioning. The root `render.yaml` defines the separate allowlisted staging service. [Render Blueprint setup](https://render.com/docs/infrastructure-as-code)
3. Enter the runtime values below. Use the Render HTTPS hostname that will belong to the service, or a custom hostname you control. For a custom hostname, add it under the web service's **Custom Domains**, publish Render's DNS records and wait for TLS to finish. Send users to the hostname configured in `APP_ORIGIN`. If it changes, update Render and Supabase together. [Render custom domains](https://render.com/docs/custom-domains)
4. Deploy the Blueprint and check the initial build and runtime logs. If the service is assigned a different hostname than expected, correct the Render environment and Supabase Auth settings and redeploy before testing.

| Setting | Required value or source |
| --- | --- |
| `APP_ORIGIN` | Canonical HTTPS origin, with no path, query or fragment. |
| `SUPABASE_PRODUCTION_PROJECT_REF` | Required production project reference. `SUPABASE_STAGING_PROJECT_REF` is optional and must differ if supplied. |
| `SUPABASE_PRODUCTION_URL` | HTTPS API origin of the production Supabase project. |
| `SUPABASE_PRODUCTION_PUBLISHABLE_KEY` | Publishable key from that project. Legacy `anon` keys are also supported. |
| `SESSION_SECRET` | 32 random bytes in hexadecimal. Generate privately with `openssl rand -hex 32` and keep the same value across deploys. Rotating it signs users out. |
| `GEMINI_API_KEY` | Private production Gemini Developer API key. Confirm the project quota. |
| `GEMINI_MODEL` | Optional override. The default is `gemini-3.5-flash-lite`. |
| `NODE_VERSION`, `NODE_ENV`, `DRAFTFORGE_MODE`, `DRAFTFORGE_STAGING` | The production Blueprint sets these to `22.x`, `production`, `cloud` and `0`. |
| `PORT` | Supplied by Render. Express listens on `0.0.0.0` in production. |

Build command: `npm ci --omit=dev && npm run build:editor`. Start command: `node server/server.js`. Health check: `/api/health`. Enter credentials through Render's Environment settings only. Production reads process environment values, and local development continues to read the local `.env` file. A Supabase secret or service-role key is unnecessary.

## Verify the deployed site

- Open the HTTPS URL. Check that the Gemini API key, session secret and any privileged Supabase credentials are absent from downloaded JS and HTML. Confirm `/api/health` returns `{"status":"ok","environment":"production"}` and an anonymous request to `/api/projects` returns 401. The health check only verifies that Express is responding.
- In a clean browser, register two independent accounts and confirm both by email. Verify sign-in, sign-out, password recovery and sign-in with the new password.
- As the first account, generate a research brief, outline and draft, then verify the final editorial review passes. Edit and save the project, save a new version, reopen in a second browser session, and verify Markdown and DOCX export. Confirm that the second account cannot list, edit or read the first account's project or version history, even when given its project ID.
- Optionally automate the two-account check with `npm run test:cloud:live`. In a private environment set `DRAFTFORGE_RUN_CLOUD_LIVE=1`, `DRAFTFORGE_CLOUD_URL`, `DRAFTFORGE_TEST_USER_A`, `DRAFTFORGE_TEST_PASSWORD_A`, `DRAFTFORGE_TEST_USER_B` and `DRAFTFORGE_TEST_PASSWORD_B`. Use two verified disposable accounts. This consumes Gemini quota and deletes its test project on cleanup.
- Before public release, run the session revocation check against a migrated, isolated hosted staging instance. Use the two verified account variables and `DRAFTFORGE_CLOUD_URL` listed above. In the same private shell supply both references for the revocation test guard and the staging `SUPABASE_STAGING_URL`, `SUPABASE_STAGING_PUBLISHABLE_KEY` and its matching `SESSION_SECRET`, then run `DRAFTFORGE_RUN_SESSION_LIVE=1 npm run test:session:live`. Allow multiple sessions per user for the test. The test uses the staging secret in memory to recover the original JWT for replay, creates and removes two test projects, and does not call Gemini. Keep the secret out of CI logs and command history.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Build fails or editor assets return 404 | Review the Render build log and verify that the production build command generated `public/vendor/editor.js`. |
| Startup fails | Verify required Render environment variables, valid HTTPS origins, a publishable Supabase key and a correctly formatted session secret. Read logs without copying credentials into support requests. |
| Sign-in or confirmation fails | Verify the exact browser origin, Site URL, callback allowlist, email templates and SMTP. Open a fresh email link in the initiating browser. |
| Projects fail to load | Confirm the Render Supabase URL and key belong to the migrated project and that all three migrations have been applied. |
| Gemini returns 429 or 503 | Check whether the response refers to ChannelizeAI’s per-account limit, Gemini’s rate limit, or temporary upstream availability. Wait and retry the failed stage. For persistent failures, check Render logs and Gemini quota, model access and key restrictions. |

## Render release updates and rollback

Push changes through GitHub, wait for Quality checks, review any migrations and back up before updating production data structures. The Blueprint disables automatic app deploys. In Render, use **Manual Deploy** to deploy the reviewed commit, then rerun the hosted smoke checks. Keep the previously verified deploy available for rollback in the Render dashboard. Rolling back the web service does not roll back Supabase migrations. Keep each schema change compatible with the preceding release or prepare a separately reviewed recovery procedure before releasing it.
