// Loaded only by the isolated regression server. An unmatched fetch fails closed.
import assert from 'node:assert/strict';

const attempts = new Map();

globalThis.fetch = async (resource, options) => {
  const url = new URL(resource instanceof Request ? resource.url : resource);
  assert.equal(url.hostname, 'generativelanguage.googleapis.com', 'Unexpected outbound request');
  assert.match(url.pathname, /:generateContent$/);
  const headers = new Headers(options?.headers ?? resource.headers);
  assert.equal(headers.get('x-goog-api-key'), 'fixture-only-key');
  const request = JSON.parse(options?.body ?? await resource.text());
  const input = JSON.parse(request.contents[0].parts[0].text);
  const schema = request.generationConfig.responseJsonSchema.properties;
  const stage = schema.overview ? 'research' : schema.sections ? 'outline' : schema.markdown ? 'article' : 'revision';
  const key = JSON.stringify([input.topic, stage]);
  const attempt = (attempts.get(key) ?? 0) + 1;
  attempts.set(key, attempt);

  if (stage === 'research' && input.topic === 'QA invalid provider key') {
    return Response.json({ error: {
      code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid: fixture-only-key',
    } }, { status: 400 });
  }
  if (stage === 'research' && input.topic === 'QA invalid provider model') {
    return Response.json({ error: { code: 404, status: 'NOT_FOUND', message: 'Fixture model not found' } }, { status: 404 });
  }
  if (stage === 'research' && input.topic === 'QA empty provider response') return Response.json({ candidates: [] });
  if (stage === 'research' && ['QA malformed provider output', 'QA wrong provider schema'].includes(input.topic)) {
    const text = input.topic.includes('malformed') ? '{' : '{"overview":"Incomplete"}';
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text }] } }] });
  }
  if (stage === 'outline' && input.topic.startsWith('Temporary outage') && attempt <= 2) {
    const status = attempt === 1 ? 429 : 503;
    return Response.json({ error: {
      code: status, status: status === 429 ? 'RESOURCE_EXHAUSTED' : 'UNAVAILABLE', message: 'Fixture outage',
    } }, { status });
  }
  if (stage === 'article' && input.topic.startsWith('Retry article') && attempt === 1) {
    return Response.json({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'Fixture rejection' } }, { status: 403 });
  }

  if (stage === 'article' && input.topic === 'Reviewed research') {
    assert.equal(input.tone, 'Academic');
    assert.equal(input.wordCount, 800);
    assert.deepEqual(input.researchBrief.arguments, ['Reviewed argument']);
    assert.deepEqual(input.outline.sections[0].keyPoints, ['Reviewed point']);
    const instruction = request.systemInstruction.parts.map((part) => part.text).join(' ');
    assert.match(instruction, /selected tone and audience/);
    assert.match(instruction, /requested number of words/);
  }

  let output;
  if (stage === 'research') {
    output = {
      overview: 'Research overview for ' + input.topic,
      suppliedFindings: input.researchMaterial ? [input.researchMaterial] : [],
      keyConcepts: ['Feedback'], arguments: ['Compare approaches'],
      supportingInformation: ['Workshop observations'], researchGaps: ['Long-term outcomes'],
      suggestedSources: ['University teaching centers'],
    };
  } else if (stage === 'outline') {
    assert.match(input.researchBrief.overview, /^Research overview/);
    output = {
      title: 'Outline for ' + input.topic, introduction: 'Introduce the topic.',
      sections: [
        { heading: 'Background', keyPoints: ['Set the context'], subheadings: [{ heading: 'Example', keyPoints: ['Show the comparison'] }] },
        { heading: 'Practical guidance', keyPoints: ['Explain the next step'], subheadings: [] },
      ],
      conclusion: 'Summarize the takeaways.',
    };
  } else if (stage === 'article') {
    assert.match(input.researchBrief.overview, /^Research overview/);
    assert.match(input.outline.title, /^Outline for/);
    output = { markdown: '# ' + input.topic +
      '\n\nA **clear** article gives readers useful guidance.\n\n## Background\n\n- First example\n- Second example\n\n> Specific feedback helps.\n\n## Conclusion\n\nRead the [guide](https://example.com/guide).' };
  } else {
    assert.ok(input.text);
    output = { text: 'A focused paragraph improves clarity.' };
  }

  return Response.json({
    candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: JSON.stringify(output) }] } }],
  });
};
