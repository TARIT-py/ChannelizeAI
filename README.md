# DraftForge AI

DraftForge AI turns a blog topic and optional research material into a reviewable research brief, an outline, and an editable Markdown article.

## Run locally

1. Use Node.js 22 or later and run `npm ci`.
2. Copy `.env.example` to `.env` if the file is missing. Set `GEMINI_API_KEY` in the root `.env` file. The server reads the key from that file. `GEMINI_MODEL` defaults to `gemini-3.5-flash-lite`, and `PORT` defaults to 3000.
3. Run `npm run dev` and open [the dashboard](http://127.0.0.1:3000). If you changed the port, use the address printed by the server.

## Test the workflow

Check server availability with `curl -i http://127.0.0.1:3000/api/health`. Expect HTTP 200 and `{"status":"ok"}`.

Enter a topic and optional research notes and select **Generate Blog** to run research, outline, and writing in order. For individual approvals, start with **Generate Research Brief**. Review the supplied research summary and AI suggestions in **Research Brief**. Select **Approve Brief & Generate Outline**, review **Blog Outline**, then select **Approve Outline & Generate Blog**. Edit the Markdown in **Final Blog**, then save the draft or export it. Drafts are stored in the browser.

| Endpoint | JSON request | Successful response |
| --- | --- | --- |
| POST `/api/research` | `topic`, optional `audience` and `researchMaterial` | `{ "researchBrief": { ... } }` |
| POST `/api/outline` | `topic`, optional `audience`, approved `researchBrief` | `{ "outline": { ... } }` |
| POST `/api/generate` | `topic`, optional `audience`, approved `researchBrief`, approved `outline`, `tone`, numeric `wordCount` | `{ "article": { "markdown": "..." } }` |

For a direct API smoke test, send `{"topic":"Urban gardening","audience":"First-time gardeners"}` to `/api/research` with `Content-Type: application/json`. Pass its `researchBrief` to `/api/outline` with the same topic and audience. Then pass both objects to `/api/generate` with a supported tone (such as `Professional`) and word count (such as `500`).

Invalid payloads return HTTP 400. Requests above 256 KB return HTTP 413. A missing or rejected key returns HTTP 503, and quota or rate-limit failures return HTTP 429.

Research suggestions are unverified. Gemini does not fetch links or independently check supplied material, and the requested word count is a target.
