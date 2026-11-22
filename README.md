# DraftForge AI

DraftForge AI turns a blog topic and optional research material into a reviewable research brief, an outline, and an editable Markdown article.

## Run locally

1. Use Node.js 22 or later and run `npm ci`.
2. Copy `.env.example` to `.env` if the file is missing. Set `GEMINI_API_KEY` in the root `.env` file. The server reads the key from that file. `GEMINI_MODEL` defaults to `gemini-3.5-flash-lite`, and `PORT` defaults to 3000.
3. Run `npm run dev` and open [the dashboard](http://127.0.0.1:3000). If you changed the port, use the address printed by the server.

## Test the workflow

Check server availability with `curl -i http://127.0.0.1:3000/api/health`. Expect HTTP 200 and `{"status":"ok"}`.

Enter a topic and optional research notes and select **Generate Blog** to run research, outline, and writing in order. For individual approvals, start with **Generate Research Brief**. Review the supplied research summary and AI suggestions in **Research Brief**. Select **Approve Brief & Generate Outline**, review **Blog Outline**, then select **Approve Outline & Generate Blog**. Edit the Markdown in **Final Blog**, then save the draft or export it. Drafts are stored in the browser. In **Final Blog**, use **Print / Save PDF** to print the formatted article or choose **Save as PDF** in the browser dialog. **Download Markdown** exports the editable source. Choose **System default**, **Light**, or **Dark** under **Settings → Appearance**.

| Endpoint | JSON request | Successful response |
| --- | --- | --- |
| POST `/api/research` | `topic`, optional `audience` and `researchMaterial` | `{ "researchBrief": { ... } }` |
| POST `/api/outline` | `topic`, optional `audience`, approved `researchBrief` | `{ "outline": { ... } }` |
| POST `/api/generate` | `topic`, optional `audience`, approved `researchBrief`, approved `outline`, `tone`, numeric `wordCount` | `{ "article": { "markdown": "..." } }` |

For a direct API smoke test, send `{"topic":"Urban gardening","audience":"First-time gardeners"}` to `/api/research` with `Content-Type: application/json`. Pass its `researchBrief` to `/api/outline` with the same topic and audience. Then pass both objects to `/api/generate` with a supported tone (such as `Professional`) and word count (such as `500`).

Invalid payloads return HTTP 400. Requests above 256 KB return HTTP 413. A missing or rejected key returns HTTP 503, and quota or rate-limit failures return HTTP 429.

Research suggestions are unverified. Gemini does not fetch links or independently check supplied material, and the requested word count is a target.

## Automated regression tests

Install dependencies with `npm ci`, then run:

```sh
npx playwright install chromium
npm test
```

On Linux CI, use `npx playwright install --with-deps chromium`. The test command builds the editor and starts an isolated copy of the Express server on port 4317, with a temporary configuration and a provider fixture that intercepts Gemini requests. It does not read the project’s `.env`, use Gemini credits, or change drafts in your normal browser profile. Set `DRAFTFORGE_TEST_PORT` if port 4317 is busy. For a locally installed Chromium-compatible browser, optionally set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to its executable. GitHub Actions uses Playwright’s bundled Chromium.

The **Quality checks** workflow runs regression tests and production-only editor builds. Failed browser runs can be inspected through the Playwright report and trace artifacts. The workflow does not deploy the app.

To run the separate **live** smoke test, first start the normal app with a valid local Gemini key. Then run `DRAFTFORGE_RUN_LIVE=1 npm run test:live`. The default server is `http://127.0.0.1:3000`. Override it with `DRAFTFORGE_LIVE_URL` for a different loopback port. This makes real research, outline, and article requests and can consume API quota. CI does not run it.

### Development dependency security

Nodemon is pinned to `3.1.11` to retain the existing watcher while avoiding the affected minimatch dependency range in [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249). Recheck the resolved dependency tree and restart behavior before changing the pin.
