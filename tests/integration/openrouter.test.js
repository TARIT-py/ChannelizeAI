import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createGenerator } from '../../server/generation-openrouter.js';
import { requestCompletion } from '../../server/openrouter.js';

test('an OpenRouter timeout aborts response body reads and returns a safe gateway error', async (t) => {
  const deadlineAt = performance.now() + 25;
  const deadline = AbortSignal.timeout(25);
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => ({
    ok: true,
    json: async () => {
      await wait(1000, undefined, { signal });
      assert.fail('The provider body should have been cancelled');
    },
  }));

  await assert.rejects(
    requestCompletion('fixture-only-key', {}, 'review', { deadline, deadlineAt }),
    { code: 'OPENROUTER_TIMEOUT', status: 504 },
  );
});

test('a disconnected client cancels the upstream request', async (t) => {
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    controller.abort();
    signal.throwIfAborted();
  });
  await assert.rejects(
    requestCompletion('fixture-only-key', {}, 'research', {
      deadline: AbortSignal.timeout(1000), deadlineAt: performance.now() + 1000, signal: controller.signal,
    }),
    { name: 'AbortError' },
  );
});

test('OpenRouter Retry-After beyond the stage deadline returns a rate-limit error without retrying', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(
    { error: { code: 429, message: 'Private provider error' } },
    { status: 429, headers: { 'Retry-After': '120' } },
  ));
  await assert.rejects(
    createGenerator('fixture-only-key', 'fixture-model')('research', { topic: 'Test topic' }),
    { code: 'OPENROUTER_RATE_LIMIT', status: 429 },
  );
  assert.equal(fetch.mock.calls.length, 1);
});

test('an error embedded in a successful HTTP response is handled as an API failure', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { code: 402, message: 'Private provider error' } }));
  await assert.rejects(
    createGenerator('fixture-only-key', 'fixture-model')('research', { topic: 'Test topic' }),
    { code: 'OPENROUTER_CREDITS', status: 503 },
  );
});

test('a valid-looking review response marked truncated is rejected after one larger attempt', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ finish_reason: 'length', message: { content: '{"text":"An otherwise valid paragraph."}' } }],
  }));
  await assert.rejects(
    createGenerator('fixture-only-key', 'fixture-model')('revise', { action: 'improve', text: 'A paragraph.' }),
    { code: 'OPENROUTER_TRUNCATED', status: 502 },
  );
  assert.equal(fetch.mock.calls.length, 2);
  const [first, second] = fetch.mock.calls.map(({ arguments: [, { body }] }) => JSON.parse(body));
  assert.equal(second.max_completion_tokens, 4000);
  assert.ok(first.max_completion_tokens < second.max_completion_tokens);
});

const feedbackInput = {
  topic: 'Useful study group feedback',
  audience: 'First-year students',
  tone: 'Informative',
  wordCount: 500,
  researchMaterial: 'Workshop notes: Students found feedback more usable when it included one concrete example.',
  researchBrief: {
    overview: 'How to give feedback',
    suppliedFindings: ['The workshop warned that feedback feels performative when trust is low.'],
    keyConcepts: [], arguments: [], supportingInformation: [], researchGaps: [], suggestedSources: [],
  },
  outline: {
    title: 'Useful study group feedback',
    introduction: 'Introduce the problem.',
    sections: [
      { heading: 'Examples', keyPoints: ['Use a specific example.'], subheadings: [] },
      { heading: 'Next steps', keyPoints: ['Suggest a next step.'], subheadings: [] },
    ],
    conclusion: 'Summarize the advice.',
  },
};

function reviewDraft(passage) {
  return '# Useful study group feedback\n\nStart with a helpful observation.\n\n## Examples\n\n' + passage + '\n\n' +
    'A specific example gives the recipient an actionable starting point. '.repeat(47).trim() +
    '\n\n## Conclusion\n\nChoose one next step that your group can try.';
}

function completion(output) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] });
}

test('attribution cannot pass on the model editor’s approval or a fabricated quoted claim', async (t) => {
  const invalid = reviewDraft('The supplied workshop notes caution that restating feedback can feel performative when group trust is low.');
  const fabricated = reviewDraft('The supplied notes state: “Feedback feels performative when group trust is low.”');
  const attributed = reviewDraft('The supplied notes state: “Students found feedback more usable when it included one concrete example.”');
  const stages = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const request = JSON.parse(body);
    const input = JSON.parse(request.messages[1].content);
    const stage = request.response_format.json_schema.name;
    stages.push(stage);
    assert.equal(request.reasoning.max_tokens, stage === 'review' ? 640 : 1280);
    assert.equal(input.researchBrief, undefined);
    assert.equal(input.researchMaterial, feedbackInput.researchMaterial);
    if (stage === 'review') return completion({ verdict: 'pass', issues: [] });
    assert.equal(stage, 'polish');
    assert.match(input.issues[0], /performative when group trust is low/);
    assert.match(input.issues[0], /remove the attribution/i);
    return completion({ markdown: stages.length === 2 ? fabricated : attributed });
  });

  const generate = createGenerator('fixture-only-key', 'nvidia/nemotron-3.5-super-vl:free');
  assert.deepEqual(await generate('review', { ...feedbackInput, markdown: invalid }), { article: { markdown: attributed } });
  assert.deepEqual(stages, ['review', 'polish', 'review', 'polish', 'review']);
});

test('source-derived statistics, quotations and citations must survive the deterministic review', async (t) => {
  const invalid = reviewDraft('Participation improved by 90%.\n\n“Feedback fixes everything,” Dr. Lee said.\n\n' +
    'For more evidence, see [the study](https://example.test/invented-study).\n\n' +
    'The supplied notes state: “Students found feedback improved grades.”');
  let revisions = 0;
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const request = JSON.parse(body);
    const input = JSON.parse(request.messages[1].content);
    if (request.response_format.json_schema.name === 'review') return completion({ verdict: 'pass', issues: [] });
    revisions++;
    assert.equal(input.issues.length, 4);
    assert.match(input.issues.join(' '), /unsupported statistic/);
    assert.match(input.issues.join(' '), /unverified quotation/);
    assert.match(input.issues.join(' '), /unsupported source reference/);
    return completion({ markdown: invalid });
  });

  await assert.rejects(createGenerator('fixture-only-key', 'fixture-model')('review', {
    ...feedbackInput, markdown: invalid,
  }), (error) => error.code === 'ARTICLE_REVIEW_FAILED' && /90%/.test(error.message));
  assert.equal(revisions, 2);
});

test('research retains only full source statements supported by the original material', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const request = JSON.parse(body);
    requests.push(request);
    return completion({ ...feedbackInput.researchBrief, suppliedFindings: [
      'Students found feedback more usable when it included one concrete example.',
      'Students felt low trust made feedback performative.',
      'feedback more usable when it included one concrete example.',
    ] });
  });
  const result = await createGenerator('fixture-only-key', 'nvidia/nemotron-3.5-super-vl:free')('research', feedbackInput);
  assert.deepEqual(result.researchBrief.suppliedFindings, ['Students found feedback more usable when it included one concrete example.']);
  assert.deepEqual(requests.map(({ reasoning, max_completion_tokens }) => [reasoning.max_tokens, max_completion_tokens]),
    [[640, 3440], [512, 3312]]);
});

test('a malformed completion is retried within the same pass before returning a result', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    requests.push(JSON.parse(body));
    if (requests.length === 1) {
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"text":' } }] });
    }
    return completion({ text: 'Use one concrete example.' });
  });
  const result = await createGenerator('fixture-only-key', 'fixture-model')('revise', {
    action: 'simplify', text: 'Offer feedback grounded in a specific observation.',
  });
  assert.deepEqual(result, { revision: { text: 'Use one concrete example.' } });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].max_completion_tokens, requests[1].max_completion_tokens);
  assert.match(requests[1].messages[0].content, /exactly one valid JSON object/);
});

test('a missing introductory paragraph or empty section cannot pass final review', async (t) => {
  const invalid = '# Useful study group feedback\n\n## Examples\n\n' +
    'A specific example gives the recipient an actionable starting point. '.repeat(49).trim() +
    '\n\n## Conclusion';
  const corrected = reviewDraft('Try statements such as “I noticed X” to point to a specific detail.');
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const request = JSON.parse(body);
    const input = JSON.parse(request.messages[1].content);
    if (request.response_format.json_schema.name === 'review') return completion({ verdict: 'pass', issues: [] });
    assert.match(input.issues.join(' '), /introductory paragraph/);
    assert.match(input.issues.join(' '), /Add substantive text under “Conclusion”/);
    return completion({ markdown: corrected });
  });
  assert.deepEqual(await createGenerator('fixture-only-key', 'fixture-model')('review', {
    ...feedbackInput, markdown: invalid,
  }), { article: { markdown: corrected } });
});

test('final review retries punctuation-only issues without starting an article rewrite', async (t) => {
  const article = { markdown: reviewDraft('Choose an example that the group can discuss.') };
  const stages = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    stages.push(JSON.parse(body).response_format.json_schema.name);
    if (stages.length === 1) {
      return completion({ verdict: 'revise', issues: [{ passage: '##', correction: '}, {' }] });
    }
    return completion({ verdict: 'pass', issues: [] });
  });
  assert.deepEqual(await createGenerator('fixture-only-key', 'fixture-model')('review', {
    ...feedbackInput, markdown: article.markdown,
  }), { article });
  assert.deepEqual(stages, ['review', 'review']);
});

test('a moderately short 800-word article is expanded without rewriting accepted sections', async (t) => {
  const markdown = reviewDraft('Choose an example that the group can discuss.').replace(
    '## Conclusion', 'Details stay intact. ' + 'Short examples can offer practical guidance. '.repeat(25) + '\n\n## Conclusion',
  );
  const stages = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const request = JSON.parse(body);
    const input = JSON.parse(request.messages[1].content);
    const stage = request.response_format.json_schema.name;
    stages.push(stage);
    if (stage === 'review') return completion({ verdict: 'pass', issues: [] });
    assert.equal(stage, 'expand');
    return completion({ sections: input.additions.map(({ words }) => ({
      paragraphs: ['A concise suggestion helps the group maintain focus. '.repeat(Math.round(words / 8)).trim()],
    })) });
  });
  const { article } = await createGenerator('fixture-only-key', 'fixture-model')('review', {
    ...feedbackInput, wordCount: 800, markdown,
  });
  assert.match(article.markdown, /Details stay intact/);
  assert.match(article.markdown, /A concise suggestion/);
  assert.deepEqual(stages, ['review', 'expand', 'review']);
});

test('a daily free-model limit is reported immediately without burning further attempts', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    error: { code: 429, message: 'Private provider error', metadata: { limit_source: 'openrouter_free_tier_daily' } },
  }, { status: 429 }));
  await assert.rejects(createGenerator('fixture-only-key', 'fixture-model')('research', { topic: 'Test topic' }), {
    code: 'OPENROUTER_RATE_LIMIT',
    status: 429,
    message: 'OpenRouter’s daily free-model limit was reached. Retry this stage after the daily reset at 00:00 UTC.',
  });
  assert.equal(fetch.mock.calls.length, 1);
});

test('a provider rate reset later than the stage deadline is never retried early', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { code: 429 } }, {
    status: 429, headers: { 'X-RateLimit-Reset': String(Date.now() + 120000) },
  }));
  await assert.rejects(createGenerator('fixture-only-key', 'fixture-model')('research', { topic: 'Test topic' }), {
    code: 'OPENROUTER_RATE_LIMIT',
    status: 429,
  });
  assert.equal(fetch.mock.calls.length, 1);
});

test('a review with one inexact passage still uses its anchored correction and reviews the revision', async (t) => {
  const original = reviewDraft('The example guarantees that everyone understands the feedback.');
  const corrected = reviewDraft('Ask whether the group can agree on the next step.');
  const stages = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const request = JSON.parse(body);
    const input = JSON.parse(request.messages[1].content);
    const stage = request.response_format.json_schema.name;
    stages.push(stage);
    if (stages.length === 1) return completion({
      verdict: 'revise',
      issues: [
        { passage: 'The example guarantees that everyone understands the feedback.', correction: 'Remove the unsupported guarantee.' },
        { passage: 'The example guarantees perfect feedback.', correction: 'Remove the inexact quote.' },
        { passage: 'Start with a helpful observation.', correction: 'Keep this opening; it is clear.' },
        { passage: 'Choose one next step that your group can try.', correction: 'Appropriately qualified; no change needed.' },
      ],
    });
    if (stage === 'polish') {
      assert.equal(input.issues.length, 1);
      assert.match(input.issues[0], /Remove the unsupported guarantee/);
      return completion({ markdown: corrected });
    }
    return completion({ verdict: 'pass', issues: [] });
  });
  const generate = createGenerator('fixture-only-key', 'fixture-model');
  assert.deepEqual(await generate('review', { ...feedbackInput, markdown: original }), { article: { markdown: corrected } });
  assert.deepEqual(stages, ['review', 'polish', 'review']);
});

test('grounding accepts contiguous exact sentences and rejects stitched or altered excerpts', async () => {
  const { defaultMarkdownParser } = await import('prosemirror-markdown');
  const { sourceIssues } = await import('../../server/source-grounding.js');
  const source = 'Workshop notes: Students gave short examples. The facilitator asked for a next step. The notes did not measure learning outcomes.';
  const issues = (text) => sourceIssues(defaultMarkdownParser.tokenizer.parse(text, {}), source);
  assert.deepEqual(issues('The supplied notes state: “Students gave short examples. The facilitator asked for a next step.”'), []);
  assert.deepEqual(issues('The workshop notes did not measure learning outcomes.'), []);
  assert.deepEqual(issues('Discuss one example. The supplied notes state: “Students gave short examples.” Try it at the next meeting.'), []);
  assert.ok(issues('Discuss one example. The supplied notes state: “Students gave short examples.” In the workshop notes, this prevented misunderstandings.').length);
  assert.deepEqual(issues('The supplied notes state: “Students gave short examples.”\nThe supplied notes state: “The facilitator asked for a next step.”'), []);
  assert.deepEqual(issues('Sample wording you could adapt: “Start with an example.”'), []);
  assert.deepEqual(issues('A step such as “mark one example” is small enough to try.'), []);
  assert.ok(issues('Sample wording: The workshop notes cautioned that trust was low.').length);
  assert.ok(issues('The supplied notes state: “Students gave short examples.”\nThe workshop notes cautioned that trust was low.').length);
  assert.ok(issues('The supplied notes state: “Students gave short examples. The notes did not measure learning outcomes.”').length);
  assert.ok(issues('The supplied notes state: “Students gave short examples. The facilitator warned that low trust made feedback feel performative.”').length);
  assert.ok(issues('The workshop notes cautioned that feedback feels performative when trust is low.').length);
  assert.ok(issues('In the workshop notes, restatement prevented misunderstandings.').length);
  assert.deepEqual(issues('Choose a next step. Sample wording: “Before Wednesday, list your claims.”'), []);
});
