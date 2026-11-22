# DraftForge AI cloud staging

## Implementation checklist

- [x] Review the existing editor, generation stages, local draft store, dependency audit and CI.
- [x] Preserve local mode and add a Supabase Auth and PostgREST adapter behind Express.
- [x] Add owner-scoped projects, append-only history, and per-account Gemini usage reservations.
- [x] Add browser-draft backup and import and native DOCX export.
- [x] Prepare the restricted Render Blueprint and CI integration suite.
- [ ] Apply the migration to a dedicated Supabase staging project.
- [ ] Deploy restricted staging and verify registration, recovery, and acceptance with real accounts.
- [ ] Review staging evidence before approving any public exposure.

## Architecture

The browser uses same-origin Express routes. In cloud mode Express exchanges Supabase Auth credentials and PKCE codes server-side and stores provider tokens in authenticated-encrypted HttpOnly cookies. Express calls PostgREST with the authenticated Supabase token. HTTPS uses Secure, host-only cookies. The hosted API checks the session and Origin on mutations. Gemini stays behind Express with the same response contracts and backoff.

Supabase Auth owns user identities. [The migration](../supabase/migrations/202611220001_projects.sql) stores the working document as JSONB under a relational owner, with an immutable version appended on each save. The document carries the brief fields, research material, generated research, outline and Markdown. Changes use optimistic versions. RLS scopes projects and version reads to their owners. Gemini usage reservations serialize requests per account and limit generation to six operations per minute and 60 per day.

## External setup

1. Create or identify a dedicated Supabase staging project. Apply the migration in the SQL Editor or through a linked Supabase CLI. Establish backups and rehearse restoring them before migrating important projects.
2. Enable email/password authentication, require email confirmation, and configure SMTP for actual test recipients. Set the site URL to the staging HTTPS origin and allowlist its exact `/auth/callback` URL. Use confirmation and recovery email flows that redirect to the application with a PKCE code. Open the link in the browser that initiated the request.
3. Create two distinct verified staging test accounts. Put both emails in the staging allowlist. Keep their passwords out of Git and chat.
4. Authorize GitHub access in Render and provision the Blueprint only after its plan is approved. Set `APP_ORIGIN` to the exact HTTPS origin, and configure `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `STAGING_ALLOWED_EMAILS`, a fresh staging `GEMINI_API_KEY`, and a 32-byte random `SESSION_SECRET` encoded as 64 hex characters. Generate the session secret privately. A Supabase service-role key is unnecessary. The Blueprint disables automatic deploys and uses Node 22 and `/api/health`.
5. Verify DNS and TLS. Disable the default Render subdomain after the custom domain works. Staging accounts must be allowlisted. If the perimeter must also hide the account page and static assets, add an ingress access gate before provisioning.
6. Verify email signup and recovery, session refresh and revocation, authenticated project persistence across devices, and cross-account denial. Roll back the app to a compatible release if needed. Use the separate database restore procedure for data recovery.

## Browser draft migration

At the original browser origin, open **My Drafts → Back Up Projects** and retain the downloaded JSON. In the signed-in cloud workspace, select **My Drafts → Import Draft Backup**. Review the confirmation and the counts for added, existing, and failed entries. Re-importing the same legacy IDs does not overwrite cloud changes. The browser records and the backup remain available. **Back Up Projects** exports the current saved projects, and **Back Up Browser Drafts** exports the local records on the current origin. Database backups cover server-side version history.

## Verification commands

- Run `npm run test:integration`, then `npm test` with Playwright Chromium installed. Use `npm run test:cross-browser` after installing both Chromium and Firefox.
- With the normal local server running, use `DRAFTFORGE_RUN_LIVE=1 npm run test:live` for real Gemini generation.
- For staging, use disposable verified accounts and perform the hosted acceptance checklist above. Real generation may consume staging quota.

For the opt-in hosted smoke test, set `DRAFTFORGE_CLOUD_URL`, `DRAFTFORGE_TEST_USER_A`, `DRAFTFORGE_TEST_PASSWORD_A`, `DRAFTFORGE_TEST_USER_B`, and `DRAFTFORGE_TEST_PASSWORD_B` in a private environment. Run `DRAFTFORGE_RUN_CLOUD_LIVE=1 npm run test:cloud:live`. It tests separate sessions, project isolation, real generation and DOCX export, then removes the test project it created. Email delivery and confirmation still require a manual check.
