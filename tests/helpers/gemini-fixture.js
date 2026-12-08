// Loaded only by the isolated regression server. An unmatched fetch fails closed.
import assert from 'node:assert/strict';

const attempts = new Map();

globalThis.fetch = async (resource, options) => {
  const url = new URL(resource instanceof Request ? resource.url : resource);
  assert.equal(url.origin, 'https://generativelanguage.googleapis.com', 'Unexpected outbound request');
  assert.match(url.pathname, /\/models\/gemini-3\.(?:5|1)-flash-lite:generateContent$/);
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  const headers = new Headers(options.headers);
  assert.equal(headers.get('x-goog-api-key'), 'fixture-only-key');
  assert.equal(headers.get('content-type'), 'application/json');
  const request = JSON.parse(options.body);
  const input = JSON.parse(request.contents[0].parts[0].text);
  const { responseJsonSchema: schema, responseMimeType, maxOutputTokens, thinkingConfig } = request.generationConfig;
  assert.equal(responseMimeType, 'application/json');
  assert.equal(thinkingConfig.thinkingLevel, 'MINIMAL');
  assert.equal(schema.additionalProperties, false);
  const stage = schema.properties.overview ? (input.draftBrief ? 'verifyResearch' : 'research')
    : input.additions ? 'expand' : schema.properties.sections ? 'outline' : schema.properties.issues ? 'review'
      : schema.properties.markdown ? (input.issues ? 'polish' : 'article') : 'revision';
  const key = JSON.stringify([input.topic, stage]);
  const attempt = (attempts.get(key) ?? 0) + 1;
  attempts.set(key, attempt);

  if (stage === 'article' && input.topic === 'Correct the word count' && maxOutputTokens < 12000) {
    return Response.json({ candidates: [{ finishReason: 'MAX_TOKENS' }] });
  }

  if (stage === 'research' && input.topic === 'QA invalid provider key') {
    return Response.json({ error: {
      code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid: fixture-only-key',
    } }, { status: 400 });
  }
  if (stage === 'research' && input.topic === 'QA invalid provider model') {
    return Response.json({ error: { code: 404, message: 'Fixture model not found' } }, { status: 404 });
  }
  if (stage === 'research' && input.topic === 'QA empty provider response') return Response.json({ candidates: [] });
  if (stage === 'research' && input.topic === 'QA malformed provider envelope') return new Response('{');
  if (stage === 'research' && ['QA malformed provider output', 'QA wrong provider schema'].includes(input.topic)) {
    const text = input.topic.includes('malformed') ? '{' : '{"overview":"Incomplete"}';
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text }] } }] });
  }
  if (stage === 'outline' && input.topic.startsWith('Temporary outage') && attempt <= 2) {
    const status = attempt === 1 ? 429 : 503;
    return Response.json({ error: {
      code: status, message: 'Fixture outage',
    } }, { status, headers: status === 429 ? { 'Retry-After': '3' } : {} });
  }
  if (stage === 'review' && input.topic.startsWith('Retry final review') && attempt === 1) {
    return Response.json({ error: { code: 403, message: 'Fixture rejection' } }, { status: 403 });
  }
  if (stage === 'expand' && input.topic === 'Understanding AI in healthcare' && url.pathname.endsWith('/gemini-3.5-flash-lite:generateContent')) {
    return Response.json({ error: { code: 503, message: 'Fixture provider capacity outage' } }, { status: 503 });
  }

  if (stage === 'article' && input.topic === 'One-click generation') {
    assert.equal(input.tone, 'Academic');
    assert.equal(input.wordCount, 800);
    assert.deepEqual(input.researchBrief.arguments, ['Compare approaches']);
    assert.deepEqual(input.researchBrief.supportingInformation, ['Checked against the workshop notes.']);
    assert.deepEqual(input.outline.sections[0].keyPoints, ['Set the context']);
    const instruction = request.systemInstruction.parts.map(({ text }) => text).join(' ');
    assert.match(instruction, /selected tone and audience/);
    assert.match(instruction, /requested number of words/);
  }

  let output;
  if (stage === 'verifyResearch') {
    assert.ok(input.researchMaterial);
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
    assert.equal(input.researchBrief.researchGaps, undefined);
    assert.equal(input.researchBrief.suggestedSources, undefined);
    output = {
      title: 'Outline for ' + input.topic, introduction: 'Introduce the topic.',
      sections: [
        { heading: 'Background', keyPoints: ['Set the context'], subheadings: [{ heading: 'Example', keyPoints: ['Show the comparison'] }] },
        { heading: 'Practical guidance', keyPoints: ['Explain the next step'], subheadings: [] },
      ],
      conclusion: 'Summarize the takeaways.',
    };
  } else if (stage === 'article' || stage === 'polish') {
    assert.match(input.outline.title, /^Outline for/);
    if (stage === 'article') {
      assert.match(input.researchBrief.overview, /^Research overview/);
    } else {
      assert.equal(input.researchBrief, undefined);
      assert.equal(input.minWords, Math.ceil(input.wordCount * 0.9));
      assert.equal(input.maxWords, Math.floor(input.wordCount * 1.1));
      assert.equal(input.wordsToAdd, input.wordCount - input.measuredWords);
      if (['Correct the word count', 'Check length feedback'].includes(input.topic)) assert.deepEqual(input.issues, []);
      else assert.ok(input.issues.some((issue) => issue.includes('Remove the unsupported statistic.')));
    }
    let lead = stage === 'polish' ? 'Use examples from the workshop.' : 'A clear article gives readers useful guidance.';
    if (input.topic === 'Second correction' && stage === 'polish' && attempt === 1) {
      lead = 'The workshop resolved every concern.';
    }
    const needsRevision = stage === 'article' && input.topic === 'One-click generation';
    let repeats = input.wordCount / 8;
    if (stage === 'article' && input.topic === 'Correct the word count') repeats = 1;
    if (stage === 'article' && input.topic === 'Expand the long article') repeats = 100;
    if (stage === 'article' && input.topic === 'Understanding AI in healthcare') repeats = 160;
    if (input.topic === 'Check length feedback') repeats = 1;
    if (input.topic === 'Markdown word count') {
      return Response.json({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: JSON.stringify({
        markdown: '# Markdown word count\n\nIntroduction.\n\n## Background\n\n' +
          Array(222).fill('Clear guidance').join('  \n') +
          '\n\n## Conclusion\n\nTakeaway.',
      }) }] } }] });
    }
    output = { markdown: '# ' + input.topic + '\n\n' + (needsRevision ? 'Attendance increased by 90%. ' : '') + lead +
      '\n\n## Background\n\n' + 'Specific examples help readers compare approaches in practice. '.repeat(repeats) +
      '\n\n## Conclusion\n\nReflect on the practical examples.' };
  } else if (stage === 'expand') {
    const moderateShortfall = input.topic === 'Understanding AI in healthcare';
    if (moderateShortfall) assert.match(url.pathname, /\/gemini-3\.1-flash-lite:generateContent$/);
    assert.equal(input.additions.length, moderateShortfall ? 1 : 4);
    assert.equal(input.outline, undefined);
    assert.equal(input.researchBrief, undefined);
    assert.equal(input.researchMaterial, undefined);
    output = { sections: input.additions.map(({ sectionHeading, angle, words }) => {
      assert.equal(sectionHeading, '## Background');
      assert.ok(words >= (moderateShortfall ? 150 : 200) && words <= 400);
      return { paragraphs: [
        `Consider ${angle}. ` +
          'These examples help readers compare approaches in practice. '.repeat(Math.floor(words / 8)),
      ] };
    }) };
  } else if (stage === 'review') {
    assert.ok(input.measuredWords > 0);
    assert.equal(input.researchBrief, undefined);
    if (input.topic === 'Markdown word count') assert.equal(input.measuredWords, 451);
    assert.ok(input.markdown.startsWith('# '));
    if (input.topic === 'Expand the long article' && input.markdown.includes('Consider an illustrative scenario.')) {
      const background = input.markdown.slice(0, input.markdown.indexOf('## Conclusion'));
      assert.match(background, /illustrative scenario[\s\S]*practical questions[\s\S]*a tradeoff[\s\S]*preparing for the next step/);
    }
    if (input.topic === 'One-click generation') {
      assert.equal(input.researchMaterial, 'Workshop notes on student feedback.');
      assert.equal(input.audience, 'Undergraduate students');
      assert.equal(input.wordCount, 800);
      assert.equal(input.tone, 'Academic');
    }
    const needsReview = input.markdown.includes('90%') || input.topic === 'Review cannot pass' ||
      (input.topic === 'Second correction' && !input.markdown.includes('Use examples from the workshop.'));
    output = needsReview
      ? { verdict: 'revise', issues: [{ passage: 'Background', correction: 'Remove the unsupported statistic.' }] }
      : { verdict: 'pass', issues: [] };
  } else {
    assert.ok(input.text);
    output = { text: 'A focused paragraph improves clarity.' };
  }

  return Response.json({
    candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: JSON.stringify(output) }] } }],
  });
};
