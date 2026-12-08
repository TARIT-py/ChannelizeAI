# ChannelizeAI

**Research. Structure. Write.** ChannelizeAI is a research-first writing workspace. Bring a topic, your research material, and an intended audience. Organise findings and arguments into a brief, shape the article outline, then write and refine the draft.

## Final application link

**[Final application link — Open ChannelizeAI](https://draftforgeai-production.up.railway.app)**

This is the live cloud-hosted application. Open the link in a browser to use the website directly. You do not need to clone this repository, install dependencies, configure environment variables, or run the application locally.

The source code in this repository is for developers who want to inspect or contribute to the project. The hosted website is accessed through the application link above.

## Features and architecture

- **Generate Blog** runs research, outlining, drafting, and final editorial review in sequence. When you supply research material, Gemini checks the brief against it. Gemini can revise the article and check it again before the final blog opens. The research brief and outline remain available as tabs. Paragraph revision offers improve, simplify, expand, shorten, and change tone.
- Work in Preview, rich-text, or Markdown mode. Copy Markdown, download Markdown or DOCX, or open the browser print dialog to save a PDF.
- Manage independent drafts through **My Drafts**. **New Draft** creates a blank workspace and assigns a UUID when first saved. **Save Draft** updates the open record. **Save As New Draft** copies the current work to a separate record. The library also supports search, sorting, rename, duplicate, delete, and backups.
- The frontend uses HTML, CSS, and JavaScript modules in `public/`. ProseMirror is bundled with esbuild and loaded when the article editor opens. Express in `server/` serves the frontend and the same-origin JSON APIs. Its Google Gen AI SDK integration runs server-side and validates both request inputs and structured model responses.
- Local mode stores drafts in the browser. Hosted cloud mode uses Supabase Auth and PostgreSQL. Project ownership and active sessions are checked in the application and database. Saved changes create project versions, which can be viewed and restored as a new version from **My Drafts → History**.

## Run locally

1. Open the `ChannelizeAI` project folder. Use Node.js 22 or 24 and run `npm ci`.
2. Copy `.env.example` to `.env` if the file is missing. Set `GEMINI_API_KEY` in the root `.env` file. Optionally set `GEMINI_MODEL` to override `gemini-3.5-flash-lite`. The server loads local variables from that file and also accepts hosted environment variables. `PORT` defaults to 3000.
3. Run `npm run dev` and open [the dashboard](http://127.0.0.1:3000). If you changed the port, use the address printed by the server.

## Test the workflow

Check server availability with `curl -i http://127.0.0.1:3000/api/health`. Expect HTTP 200 and `{"status":"ok","environment":"development"}`.

Enter a topic, target audience, writing tone, and word count. Add research notes or excerpts if you have them, then select **Generate Blog**. The finished article opens in **Final Blog**, where you can edit, save, or export it. If a stage fails or you cancel it, you can resume from that stage.

| Endpoint | JSON request | Successful response |
| --- | --- | --- |
| POST `/api/research` | `topic`, optional `audience` and `researchMaterial` | `{ "researchBrief": { ... } }` |
| POST `/api/outline` | `topic`, optional `audience`, `researchBrief` | `{ "outline": { ... } }` |
| POST `/api/generate` | `topic`, optional `audience`, `researchBrief`, `outline`, `tone`, numeric `wordCount` | Draft `{ "article": { "markdown": "..." } }` |
| POST `/api/review` | Same fields as `/api/generate`, the draft `markdown`, and optional `researchMaterial` | Reviewed `{ "article": { "markdown": "..." } }` |

For a direct API smoke test, send `{"topic":"Urban gardening","audience":"First-time gardeners"}` to `/api/research` with `Content-Type: application/json`. Pass its `researchBrief` to `/api/outline` with the same topic and audience. Pass both objects to `/api/generate` with a supported tone (such as `Professional`) and word count (such as `500`). Then send the draft Markdown, the same inputs, and any original research material to `/api/review`.

Invalid payloads return HTTP 400. Requests above 256 KB return HTTP 413. A missing provider setting or rejected key returns HTTP 503. A rate limit returns HTTP 429.

The editorial review checks claims against supplied material, treats bare links as research leads, and requires the final word count to be within 10% of the target. The configured model reviews the text and flags claims or passages that need changes.

The server budgets Gemini output by stage and article length. A truncated completion gets one attempt at a higher token limit and must finish successfully before validation. Temporary upstream errors use bounded retries and honor `Retry-After` and Gemini retry hints within the 90-second stage deadline. The default model can fall back to `gemini-3.1-flash-lite` after two consecutive HTTP 503 responses. The `Gemini token usage` log records the stage and numeric usage metadata.

## Automated regression tests

Install dependencies with `npm ci`, then run:

```sh
npx playwright install chromium
npm run test:integration
npm test
```

For the cross-browser suite, install Chromium and Firefox and run `npm run test:cross-browser`. Linux CI installs both with `npx playwright install --with-deps chromium firefox`. The test command builds the editor and starts an isolated copy of the Express server on port 4317, with a temporary configuration and a provider fixture that intercepts Gemini requests. It does not read the project’s `.env`, consume Gemini quota, or change drafts in your normal browser profile. Set `DRAFTFORGE_TEST_PORT` if port 4317 is busy. For a locally installed Chromium-compatible browser, optionally set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to its executable. GitHub Actions uses Playwright’s bundled Chromium and Firefox. The integration tests use Node’s test runner, embedded PostgreSQL, and the system unzip command.

The **Quality checks** workflow runs regression tests and production-only editor builds. Failed browser runs can be inspected through the Playwright report and trace artifacts. The workflow does not deploy the app.

To run the **live** smoke suite, first start the normal app with a valid local Gemini key and the configured model. Then run `DRAFTFORGE_RUN_LIVE=1 npm run test:live`. The default server is `http://127.0.0.1:3000`. Override it with `DRAFTFORGE_LIVE_URL` for a different loopback port. The suite runs the complete generation workflow and a standalone paragraph revision using real Gemini requests, which can consume API quota.

### Development dependency security

Nodemon is pinned to `3.1.11` to retain the existing watcher while avoiding the affected minimatch dependency range in [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249). Recheck the resolved dependency tree and restart behavior before changing the pin.

## Cloud mode and staging

Use [`.env.example`](.env.example) for variable names. Local generation requires `GEMINI_API_KEY`. `GEMINI_MODEL` is an optional override. `PORT` is optional. To enable cloud mode locally, set `DRAFTFORGE_MODE=cloud`, `APP_ORIGIN`, `SUPABASE_STAGING_URL`, `SUPABASE_STAGING_PUBLISHABLE_KEY`, and `SESSION_SECRET`. Restricted staging also uses `DRAFTFORGE_STAGING=1` and `STAGING_ALLOWED_EMAILS`. Store hosted values in the hosting service’s environment settings. See the [staging runbook](docs/staging.md) for Supabase setup, browser draft migration, and acceptance tests.

ChannelizeAI keeps its existing hosted URL, deployment identifiers, and `DRAFTFORGE_*` variables for compatibility. Browser drafts and settings still use their existing storage keys, and existing backup files can still be imported.

## Build and deploy

Run `npm run build:editor` to build the frontend editor bundle, then run `npm start` to start the server. Railway uses `npm start`. Render uses `node server/server.js` after its build step. Follow the [production deployment guide](DEPLOYMENT.md) for service configuration, migrations, and public HTTPS verification.

The [QA report](docs/qa-report.md) records the tested workflows and the outstanding hosted verification gates.

Set the reference for the selected project in cloud mode. Local cloud mode and restricted hosted staging use `SUPABASE_STAGING_PROJECT_REF` and the staging URL and key. If both project references are configured, they must differ.
