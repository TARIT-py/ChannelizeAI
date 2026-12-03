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
  const stage = schema.overview ? (input.draftBrief ? 'verifyResearch' : 'research')
    : schema.sections ? 'outline' : schema.issues ? 'review' : schema.paragraphs ? 'expand'
      : schema.markdown ? (input.issues ? 'polish' : 'article') : 'revision';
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
  if (stage === 'review' && input.topic.startsWith('Retry final review') && attempt === 1) {
    return Response.json({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'Fixture rejection' } }, { status: 403 });
  }

  if (stage === 'article' && input.topic === 'One-click generation') {
    assert.equal(input.tone, 'Academic');
    assert.equal(input.wordCount, 800);
    assert.deepEqual(input.researchBrief.arguments, ['Compare approaches']);
    assert.deepEqual(input.researchBrief.supportingInformation, ['Checked against the workshop notes.']);
    assert.deepEqual(input.outline.sections[0].keyPoints, ['Set the context']);
    const instruction = request.systemInstruction.parts.map((part) => part.text).join(' ');
    assert.match(instruction, /selected tone and audience/);
    assert.match(instruction, /requested number of words/);
  }

  let output;
  if (stage === 'verifyResearch') {
    assert.match(input.draftBrief.overview, /^Research overview/);
    output = { ...input.draftBrief, supportingInformation: ['Checked against the workshop notes.'] };
  } else if (stage === 'research') {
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
  } else if (stage === 'article' || stage === 'polish') {
    assert.match(input.researchBrief.overview, /^Research overview/);
    assert.match(input.outline.title, /^Outline for/);
    if (stage === 'polish') {
      assert.deepEqual(input.issues, input.topic === 'Correct the word count' ? [] : ['Remove the unsupported statistic.']);
    }
    let lead = stage === 'polish' ? 'Use examples from the workshop.' : 'A clear article gives readers useful guidance.';
    if (input.topic === 'Second correction' && stage === 'polish' && attempt === 1) {
      lead = 'The workshop resolved every concern.';
    }
    const needsRevision = stage === 'article' && input.topic === 'One-click generation';
    let repeats = input.wordCount / 8;
    if (stage === 'article' && input.topic === 'Correct the word count') repeats = 1;
    if (stage === 'article' && input.topic === 'Expand the long article') repeats = 100;
    output = { markdown: '# ' + input.topic + '\n\n' + (needsRevision ? 'Attendance increased by 90%. ' : '') + lead +
      '\n\n## Background\n\n' + 'Specific examples help readers compare approaches in practice. '.repeat(repeats) +
      '\n\n## Conclusion\n\nReflect on the practical examples.' };
  } else if (stage === 'expand') {
    assert.equal(input.sectionHeading, '## Background');
    assert.ok(input.words >= 200 && input.words <= 400);
    output = { paragraphs: [
      `Consider ${input.angle}. ` +
        'These examples help readers compare approaches in practice. '.repeat(Math.floor(input.words / 8)),
    ] };
  } else if (stage === 'review') {
    assert.ok(input.measuredWords > 0);
    assert.ok(input.markdown.startsWith('# '));
    if (input.topic === 'One-click generation') {
      assert.equal(input.researchMaterial, 'Workshop notes on student feedback.');
      assert.equal(input.audience, 'Undergraduate students');
      assert.equal(input.wordCount, 800);
      assert.equal(input.tone, 'Academic');
    }
    output = { issues: input.markdown.includes('90%') || input.topic === 'Review cannot pass' ||
      (input.topic === 'Second correction' && !input.markdown.includes('Use examples from the workshop.'))
      ? ['Remove the unsupported statistic.'] : [] };
  } else {
    assert.ok(input.text);
    output = { text: 'A focused paragraph improves clarity.' };
  }

  return Response.json({
    candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: JSON.stringify(output) }] } }],
  });
};
