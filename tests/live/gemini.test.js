import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultMarkdownParser } from 'prosemirror-markdown';
import { sourceIssues } from '../../server/source-grounding.js';

const skip = process.env.DRAFTFORGE_RUN_LIVE !== '1' && 'Set DRAFTFORGE_RUN_LIVE=1 to opt in to paid requests.';

async function liveServer() {
  const base = new URL(process.env.DRAFTFORGE_LIVE_URL || 'http://127.0.0.1:3000');
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), 'The smoke test requires a local server.');
  assert.equal((await fetch(new URL('/api/health', base), { signal: AbortSignal.timeout(5000) })).status, 200);
  return base;
}

async function post(base, stage, body, report) {
  const started = performance.now();
  const response = await fetch(new URL('/api/' + stage, base), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(100000),
  });
  const data = await response.json();
  report?.(`${stage}: HTTP ${response.status} in ${Math.round(performance.now() - started)} ms`);
  assert.equal(response.status, 200, stage + ': ' + (data.code ?? 'unexpected response'));
  return data;
}

const scenarios = [
  {
    wordCount: 500,
    context: { topic: 'Giving useful feedback in a study group', audience: 'First-year university students' },
    tone: 'Informative',
    researchMaterial: 'Workshop notes: Participants found feedback most actionable when it named a specific example and proposed one next step.',
  },
  {
    wordCount: 800,
    context: { topic: 'Planning a first-day orientation for community garden volunteers', audience: 'New volunteer coordinators' },
    tone: 'Professional',
    researchMaterial: 'Orientation notes: The coordinator demonstrated tool storage and paired each newcomer with a returning volunteer. Participants asked for a map with the water station and tool shed marked.',
  },
];

for (const { wordCount, context, tone, researchMaterial } of scenarios) {
  test(`live Gemini delivers a reviewed ${wordCount}-word article`, { skip, timeout: 420000 }, async (t) => {
    const base = await liveServer();
    const report = (message) => t.diagnostic(message);
    const { researchBrief } = await post(base, 'research', { ...context, researchMaterial }, report);
    assert.ok(researchBrief.overview && Array.isArray(researchBrief.suggestedSources));
    const { outline } = await post(base, 'outline', { ...context, researchBrief }, report);
    assert.ok(outline.title && outline.sections.length >= 2);
    const input = { ...context, researchBrief, outline, tone, wordCount };
    const { article: draft } = await post(base, 'generate', input, report);
    const { article } = await post(base, 'review', { ...input, researchMaterial, markdown: draft.markdown }, report);
    assert.match(article.markdown, /^#\s+/m);
    assert.match(article.markdown, /^##\s+/m);
    const tokens = defaultMarkdownParser.tokenizer.parse(article.markdown, {});
    assert.deepEqual(sourceIssues(tokens, researchMaterial), [], 'The reviewed article must pass source grounding');
    const document = defaultMarkdownParser.parse(article.markdown);
    const words = document.textBetween(0, document.content.size, ' ', (leaf) => leaf.type.name === 'hard_break' ? ' ' : '')
      .match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
    report(`Final article: ${words} words`);
    assert.ok(words >= Math.ceil(wordCount * 0.9) && words <= Math.floor(wordCount * 1.1),
      'Reviewed article must be within 10% of the target');
  });
}

test('live Gemini paragraph revision returns a single paragraph', { skip, timeout: 110000 }, async () => {
  const { revision } = await post(await liveServer(), 'revise', {
    action: 'simplify',
    text: 'Effective study groups establish a regular schedule and provide specific feedback after each meeting.',
  });
  assert.ok(revision.text.trim());
  assert.doesNotMatch(revision.text, /[\r\n]/);
});
