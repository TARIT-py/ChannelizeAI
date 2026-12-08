import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createGenerator, defaultGeminiModel } from '../../server/generation.js';

test('Gemini passes the original model override and native schema to the Developer API', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1/models/gemini-3.1-flash-lite:generateContent');
    const headers = new Headers(options.headers);
    assert.equal(headers.get('x-goog-api-key'), 'fixture-only-key');
    const request = JSON.parse(options.body);
    assert.equal(request.generationConfig.responseMimeType, 'application/json');
    assert.deepEqual(request.generationConfig.responseJsonSchema.required, ['text']);
    assert.equal(request.generationConfig.responseJsonSchema.additionalProperties, false);
    assert.equal(request.generationConfig.thinkingConfig.thinkingLevel, 'MINIMAL');
    return Response.json({ candidates: [{ finishReason: 'STOP',
      content: { parts: [{ thought: true, text: 'Discard thinking.' }, { text: '{"text":"Name a specific example."}' }] } }] });
  });
  const generate = createGenerator('fixture-only-key', 'gemini-3.1-flash-lite');
  assert.deepEqual(await generate('revise', { action: 'simplify', text: 'Provide a concrete example.' }),
    { revision: { text: 'Name a specific example.' } });
  assert.equal(fetch.mock.calls.length, 1);
});

test('Gemini honors HTTP Retry-After and RetryInfo beyond the stage deadline', async (t) => {
  for (const { headers, details } of [
    { headers: { 'Retry-After': '120' }, details: [] },
    { headers: {}, details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '120.250s' }] },
  ]) {
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
      error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'private provider details', details },
    }, { status: 429, headers }));
    const generate = createGenerator('fixture-only-key', defaultGeminiModel);
    await assert.rejects(generate('research', { topic: 'Student feedback' }), {
      status: 429, code: 'GEMINI_RATE_LIMIT',
    });
    assert.equal(fetch.mock.calls.length, 1);
    fetch.mock.restore();
  }
});

test('the Gemini stage deadline aborts the upstream response body', async (t) => {
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms) => realTimeout(ms === 90000 ? 30 : ms));
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    const response = Response.json({ candidates: [] });
    response.json = async () => {
      await wait(1000, undefined, { signal });
      assert.fail('The provider body should have been cancelled');
    };
    return response;
  });
  await assert.rejects(createGenerator('fixture-only-key')('research', { topic: 'Student feedback' }), {
    status: 504, code: 'GEMINI_TIMEOUT',
  });
});

test('Gemini reports a filtered completion without retrying it', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ candidates: [{ finishReason: 'SAFETY' }] }));
  await assert.rejects(createGenerator('fixture-only-key')('research', { topic: 'Student feedback' }), {
    status: 502, code: 'GEMINI_FILTERED',
  });
  assert.equal(fetch.mock.calls.length, 1);
});

test('an otherwise valid Gemini response marked MAX_TOKENS is rejected after one larger attempt', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"text":"An otherwise complete sentence."}' }] } }],
  }));
  await assert.rejects(createGenerator('fixture-only-key')('revise', { action: 'simplify', text: 'Use an example.' }), {
    status: 502, code: 'GEMINI_TRUNCATED',
  });
  assert.equal(fetch.mock.calls.length, 2);
  const limits = fetch.mock.calls.map(({ arguments: [, { body }] }) => JSON.parse(body).generationConfig.maxOutputTokens);
  assert.ok(limits[0] < limits[1]);
  assert.equal(limits[1], 4000);
});
