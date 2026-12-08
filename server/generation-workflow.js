import { defaultMarkdownParser } from 'prosemirror-markdown';
import { GatewayError, validateInput, validOutput } from './validation.js';
import {
  articleSchema, editorialReviewSchema, expansionSchema, instructions,
  outlineSchema, researchSchema, revisionSchema,
} from './prompts.js';
import { sourceIssues, verifiedFindings } from './source-grounding.js';

const passes = {
  research: { schema: researchSchema, budget: 2800, ceiling: 6000 },
  verifyResearch: { schema: researchSchema, budget: 2800, ceiling: 6000 },
  outline: { schema: outlineSchema, budget: 2500, ceiling: 6000 },
  generate: { schema: articleSchema, budget: articleBudget, ceiling: 12000 },
  review: { schema: editorialReviewSchema, budget: 1400, ceiling: 6000 },
  polish: { schema: articleSchema, budget: articleBudget, ceiling: 12000 },
  expand: { schema: expansionSchema, budget: expansionBudget, ceiling: 10000 },
  revise: { schema: revisionSchema, budget: revisionBudget, ceiling: 4000 },
};

// Allow room for Markdown, JSON, and languages with denser tokenization.
function articleBudget({ wordCount }) {
  return 1024 + 4 * wordCount;
}

function expansionBudget({ additions }) {
  return 768 + 4 * additions.reduce((total, { words }) => total + words, 0);
}

function revisionBudget({ text, action }) {
  return 256 + Math.ceil(Buffer.byteLength(text) / (action === 'expand' ? 1 : 2));
}

const maxArticleRevisions = 2;
const stageTimeoutMs = 90000;

function writingBrief({ researchGaps, suggestedSources, ...brief }) {
  return brief;
}

function wordBudget({ wordCount, outline }) {
  const introWords = Math.round(wordCount * 0.1);
  const conclusionWords = introWords;
  const bodyWords = wordCount - introWords - conclusionWords;
  return {
    minWords: Math.ceil(wordCount * 0.9),
    maxWords: Math.floor(wordCount * 1.1),
    introWords, bodyWords, conclusionWords,
    wordsPerSection: Math.round(bodyWords / outline.sections.length),
  };
}

function anchoredReview(review, markdown) {
  if (review.verdict === 'pass') return review.issues.length === 0 ? review : null;
  if (review.verdict !== 'revise') return null;
  const draft = markdown.replace(/\s+/g, ' ');
  const issues = review.issues.filter(({ passage, correction }) => {
    const approvesPassage = /^(?:keep|retain|leave)\b|\b(?:can stand|no changes? needed|acceptable)\b/i.test(correction.trim()) &&
      !/(?:^|[.;!?])\s*(?:(?:also|instead|either)\s+|however,\s*)?(?:remove|replace|revise|qualify|add|shorten|rewrite|change)\b/i.test(correction);
    return !approvesPassage && /[\p{L}\p{N}]/u.test(passage) && /\p{L}/u.test(correction) &&
      draft.includes(passage.trim().replace(/\s+/g, ' '));
  });
  // A partially usable revision verdict still requires revision and a fresh review.
  return issues.length ? { ...review, issues } : null;
}

function articleWordCount(markdown) {
  const document = defaultMarkdownParser.parse(markdown);
  return document.textBetween(0, document.content.size, ' ', (leaf) => leaf.type.name === 'hard_break' ? ' ' : '')
    .match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
}

function articleStructure(tokens) {
  const sections = [];
  let titles = 0;
  let introduction = false;
  for (const [index, token] of tokens.entries()) {
    if (token.type === 'heading_open' && token.level === 0) {
      if (token.tag === 'h1') titles++;
      if (token.tag === 'h2') {
        sections.push({ line: token.map[0], heading: tokens[index + 1]?.content, populated: false });
      }
    } else if ((token.type === 'inline' && tokens[index - 1]?.type !== 'heading_open' && token.content.trim()) ||
               (['fence', 'code_block'].includes(token.type) && token.content.trim())) {
      if (sections.length) sections.at(-1).populated = true;
      else if (titles === 1) introduction = true;
    }
  }
  const issues = [];
  if (titles !== 1) issues.push('Use one top-level H1 title.');
  if (!introduction) issues.push('Write an introductory paragraph before the first H2 section.');
  if (sections.length < 2) issues.push('Provide at least two top-level H2 sections, including a conclusion.');
  for (const section of sections) {
    if (!section.populated) issues.push(`Add substantive text under “${section.heading}” or merge it with a related section.`);
  }
  return { issues, headings: sections.map(({ line }) => line) };
}

export function createWorkflow({ requestPass, provider, errorPrefix, configurationError, reasoningBudget = () => 0 }) {
  async function runPass(stage, input, options) {
    const { schema, budget, ceiling } = passes[stage];
    const visibleBudget = typeof budget === 'function' ? budget(input) : budget;
    const maxOutputTokens = Math.min(ceiling, visibleBudget + reasoningBudget(stage));
    const request = { schema, systemInstruction: instructions[stage], maxOutputTokens };
    for (let attempt = 0; ; attempt++) {
      const result = await requestPass(stage, input, request, options);
      if (result.filtered) {
        throw new GatewayError(502, errorPrefix + '_FILTERED', 'The configured model declined to complete this stage. Review the brief or supplied material and try again.');
      }
      if (result.truncated) {
        if (attempt > 0 || maxOutputTokens >= ceiling) {
          throw new GatewayError(502, errorPrefix + '_TRUNCATED', provider + ' reached the output token limit before completing this stage. Retry this stage.');
        }
        request.maxOutputTokens = ceiling;
        continue;
      }
      let problem = 'missing text or stop reason';
      if (result.complete && typeof result.text === 'string') {
        try {
          const output = JSON.parse(result.text);
          if (validOutput(output, schema, stage === 'polish' ? 'generate' : stage) &&
              (stage !== 'expand' || output.sections.length === input.additions.length)) {
            const checked = stage === 'review' ? anchoredReview(output, input.markdown) : output;
            if (checked) return checked;
          }
          problem = 'schema or article structure';
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          problem = 'invalid JSON';
        }
      }
      console.warn(provider + ' API response unusable', { stage, httpStatus: 200, problem, retrying: attempt === 0 });
      if (attempt > 0) {
        throw new GatewayError(502, errorPrefix + '_OUTPUT', provider + ' returned an empty, malformed, or incomplete result. Retry this stage.');
      }
      request.systemInstruction += '\nReturn exactly one valid JSON object matching the response schema, without any wrapping text.\n';
      if (stage === 'review') {
        request.systemInstruction += 'List only passages that need a change. If all passages can stay as written, use verdict pass and no issues.\n';
      }
    }
  }

  async function expandArticle(draft, headings, wordsToAdd, run) {
    const lines = draft.markdown.split(/\r?\n/);
    const bodySections = headings.length - 1;
    const angles = ['an illustrative scenario', 'practical questions', 'a tradeoff', 'preparing for the next step'];
    const blocks = Math.min(angles.length, Math.ceil(wordsToAdd / 300));
    const words = Math.ceil(wordsToAdd / blocks);
    const additions = angles.slice(0, blocks).map((angle, index) => {
      const section = Math.floor(index * bodySections / blocks);
      return { sectionHeading: lines[headings[section]], angle, words };
    });
    const { topic, audience, tone, markdown } = draft;
    const { sections } = await runPass('expand', { topic, audience, tone, markdown, additions }, run);

    for (let index = sections.length - 1; index >= 0; index--) {
      const section = Math.floor(index * bodySections / blocks);
      const line = headings[section + 1];
      const { paragraphs } = sections[index];
      lines.splice(line, 0, '', paragraphs.join('\n\n'), '');
    }
    return { markdown: lines.join('\n') };
  }

  return async (stage, body, options = {}) => {
    const input = validateInput(stage, body);
    if (!requestPass) throw configurationError();

    const run = {
      ...options,
      deadlineAt: performance.now() + stageTimeoutMs,
      deadline: AbortSignal.timeout(stageTimeoutMs),
    };
    if (stage === 'research') {
      const draftBrief = await runPass('research', input, run);
      const researchBrief = input.researchMaterial
        ? await runPass('verifyResearch', { ...input, draftBrief }, run)
        : draftBrief;
      return { researchBrief: {
        ...researchBrief, suppliedFindings: verifiedFindings(researchBrief.suppliedFindings, input.researchMaterial),
      } };
    }
    if (stage === 'outline' || stage === 'generate') {
      const writingInput = { ...input, researchBrief: writingBrief(input.researchBrief) };
      if (stage === 'generate') writingInput.wordBudget = wordBudget(input);
      const output = await runPass(stage, writingInput, run);
      return stage === 'outline' ? { outline: output } : { article: output };
    }
    if (stage === 'revise') return { revision: await runPass(stage, input, run) };

    const minWords = Math.ceil(input.wordCount * 0.9);
    const maxWords = Math.floor(input.wordCount * 1.1);
    const { topic, audience, outline, tone, wordCount, researchMaterial } = input;
    const editorInput = { topic, audience, outline, tone, wordCount, researchMaterial };
    let article = { markdown: input.markdown };
    for (let revision = 0; ; revision++) {
      const measuredWords = articleWordCount(article.markdown);
      const draft = { ...editorInput, markdown: article.markdown, measuredWords };
      const tokens = defaultMarkdownParser.tokenizer.parse(article.markdown, {});
      const groundingIssues = sourceIssues(tokens, input.researchMaterial);
      const { issues: structureIssues, headings } = articleStructure(tokens);
      const { issues: editorialIssues } = await runPass('review', draft, run);
      const corrections = editorialIssues.map(({ passage, correction }) => `In “${passage}”, ${correction}`);
      const issues = [...new Set([...groundingIssues, ...structureIssues, ...corrections])];
      const lengthMatches = measuredWords >= minWords && measuredWords <= maxWords;
      if (issues.length === 0 && lengthMatches) return { article };

      console.info('Article review needs changes', {
        revision, measuredWords, targetWords: input.wordCount, editorialIssues: issues.length,
      });
      if (revision === maxArticleRevisions) {
        const reasons = [];
        if (issues.length > 0) {
          reasons.push('The revised draft still has unresolved editorial issues.');
          reasons.push(...issues.slice(0, 3).map((issue) => issue.slice(0, 350)));
        }
        if (!lengthMatches) {
          reasons.push(`The revised draft has ${measuredWords} words. The accepted range is ${minWords}–${maxWords}.`);
        }
        throw new GatewayError(502, 'ARTICLE_REVIEW_FAILED', reasons.join(' '));
      }
      const wordsToAdd = input.wordCount - measuredWords;
      const shouldExpand = measuredWords < minWords && issues.length === 0 && headings.length >= 2 &&
        (wordCount >= 1500 || measuredWords >= wordCount / 2);
      article = shouldExpand
        ? await expandArticle(draft, headings, wordsToAdd, run)
        : await runPass('polish', {
          ...draft, issues, minWords, maxWords, wordsToAdd, wordBudget: wordBudget(input),
        }, run);
    }
  };
}
