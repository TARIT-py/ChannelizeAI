import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultMarkdownParser } from 'prosemirror-markdown';

const skip = process.env.DRAFTFORGE_RUN_LIVE !== '1' && 'Set DRAFTFORGE_RUN_LIVE=1 to opt in to paid requests.';

async function liveServer() {
  const base = new URL(process.env.DRAFTFORGE_LIVE_URL || 'http://127.0.0.1:3000');
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), 'The smoke test requires a local server.');
  assert.equal((await fetch(new URL('/api/health', base), { signal: AbortSignal.timeout(5000) })).status, 200);
  return base;
}

async function post(base, stage, body) {
  const response = await fetch(new URL('/api/' + stage, base), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(100000),
  });
  const data = await response.json();
  assert.equal(response.status, 200, stage + ': ' + (data.code ?? 'unexpected response'));
  return data;
}

test('live Gemini research, outline, draft and final review smoke test', {
  skip,
  timeout: 420000,
}, async () => {
  const base = await liveServer();
  const context = { topic: 'Giving useful feedback in a study group', audience: 'University students' };
  const researchMaterial = 'Workshop notes: Participants found feedback most actionable when it named a specific example and proposed one next step.';
  const { researchBrief } = await post(base, 'research', { ...context, researchMaterial });
  assert.ok(researchBrief.overview && Array.isArray(researchBrief.suggestedSources));
  const { outline } = await post(base, 'outline', { ...context, researchBrief });
  assert.ok(outline.title && outline.sections.length >= 2);
  const input = { ...context, researchBrief, outline, tone: 'Informative', wordCount: 500 };
  const draft = await post(base, 'generate', input);
  const { article } = await post(base, 'review', { ...input, researchMaterial, markdown: draft.article.markdown });
  assert.match(article.markdown, /^#\s+/m);
  assert.match(article.markdown, /^##\s+/m);
  const document = defaultMarkdownParser.parse(article.markdown);
  const words = document.textBetween(0, document.content.size, ' ')
    .match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  assert.ok(words >= 450 && words <= 550, 'Reviewed article must be within 10% of the target');
});

test('live Gemini paragraph revision returns a single paragraph', { skip, timeout: 110000 }, async () => {
  const { revision } = await post(await liveServer(), 'revise', {
    action: 'simplify',
    text: 'Effective study groups establish a regular schedule and provide specific feedback after each meeting.',
  });
  assert.ok(revision.text.trim());
  assert.doesNotMatch(revision.text, /[\r\n]/);
});
