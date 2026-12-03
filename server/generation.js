import { setTimeout as wait } from 'node:timers/promises';
import { GoogleGenAI } from '@google/genai';
import { defaultMarkdownParser } from 'prosemirror-markdown';
import { GatewayError, validateInput, validOutput } from './validation.js';
import { articleSchema, expansionSchema, instructions, outlineSchema, researchSchema, reviewSchema, revisionSchema } from './prompts.js';

const passes = {
  research: { schema: researchSchema },
  verifyResearch: { schema: researchSchema },
  outline: { schema: outlineSchema },
  generate: { schema: articleSchema, maxOutputTokens: 12000 },
  review: { schema: reviewSchema },
  polish: { schema: articleSchema, maxOutputTokens: 12000 },
  expand: { schema: expansionSchema },
  revise: { schema: revisionSchema, maxOutputTokens: 4000 },
};

function readProviderError(error) {
  let payload;
  try {
    payload = JSON.parse(error.message)?.error;
  } catch {
    // The SDK also throws plain errors for network and timeout failures.
  }

  const status = Number(error.status ?? payload?.code);
  const details = Array.isArray(payload?.details) ? payload.details : [];
  const reason = details.find((detail) => detail?.['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo')?.reason;
  const code = [reason, payload?.status, payload?.code, error.cause?.code, error.code, error.name]
    .find((value) => value != null && /^([A-Za-z][A-Za-z_0-9]{0,79}|[1-5][0-9]{2})$/.test(String(value)));
  return {
    status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
    code: code == null ? null : String(code),
    message: typeof payload?.message === 'string' ? payload.message : payload ? null : error.message,
    reason,
  };
}

function providerError({ status, code, message, reason }, timedOut) {
  if (timedOut || status === 504) {
    return new GatewayError(504, 'GEMINI_TIMEOUT', 'Gemini took too long to respond. Try again.');
  }
  if (status === 429 || code === 'RESOURCE_EXHAUSTED') {
    return new GatewayError(429, 'GEMINI_RATE_LIMIT', 'Gemini’s quota or rate limit was reached. Wait and retry this stage, or check the Gemini project’s quota if this continues.');
  }
  if (status === 401 || code === 'UNAUTHENTICATED' || /API_KEY_(INVALID|EXPIRED|SERVICE_BLOCKED)|API key not valid/i.test(`${reason ?? ''} ${message ?? ''}`)) {
    return new GatewayError(503, 'GEMINI_CREDENTIALS', 'Gemini rejected the server API key. Check that the server key is valid and active.');
  }
  if (status === 403 || code === 'PERMISSION_DENIED') {
    return new GatewayError(503, 'GEMINI_ACCESS', 'The server’s Gemini project does not have permission to make this request. Check the project and API key restrictions.');
  }
  if (status === 404) {
    return new GatewayError(503, 'GEMINI_MODEL', 'The configured Gemini model is unavailable for this project.');
  }
  if (status === 400 || status === 422 || code === 'INVALID_ARGUMENT') {
    return new GatewayError(502, 'GEMINI_REQUEST_REJECTED', 'Gemini rejected the generation request. Try simplifying the brief. If it continues, check the server logs.');
  }
  if (status >= 500) {
    return new GatewayError(503, 'GEMINI_UNAVAILABLE', 'Gemini returned a service error. Try again shortly.');
  }
  if (status === null) {
    return new GatewayError(502, 'GEMINI_CONNECTION', 'ChannelizeAI could not reach Gemini. Check the server’s internet connection and try again.');
  }
  return new GatewayError(502, 'GEMINI_ERROR', 'Gemini could not complete this request. Check the server logs if it continues.');
}

const retryDelays = [2000, 4000, 8000];
const retryableStatuses = new Set([429, 500, 502, 503, 504]);
const maxArticleRevisions = 2;

function isPermanent({ code, message }) {
  return /API_KEY_|API key not valid|INVALID_ARGUMENT|PERMISSION_DENIED|UNAUTHENTICATED|FAILED_PRECONDITION|BILLING_DISABLED/i
    .test(`${code ?? ''} ${message ?? ''}`);
}

function articleWordCount(markdown) {
  const document = defaultMarkdownParser.parse(markdown);
  return document.textBetween(0, document.content.size, ' ')
    .match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
}

function articleHeadings(markdown) {
  return defaultMarkdownParser.tokenizer.parse(markdown, {})
    .filter((token) => token.type === 'heading_open' && token.tag === 'h2' && token.level === 0)
    .map((token) => token.map[0]);
}

async function generateWithRetry(client, request, stage, { onRetry, signal, deadline }) {
  const abortSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let lastStatus = null;

  try {
    for (let attempt = 0; ; attempt++) {
      abortSignal.throwIfAborted();
      try {
        const result = await client.models.generateContent({
          ...request,
          config: { ...request.config, abortSignal },
        });
        lastStatus = 200;
        return result;
      } catch (error) {
        const diagnostic = readProviderError(error);
        lastStatus = diagnostic.status;
        if (abortSignal.aborted || attempt === retryDelays.length ||
            !retryableStatuses.has(lastStatus) || isPermanent(diagnostic)) {
          const gatewayError = providerError(diagnostic, deadline.aborted);
          console.error('Gemini API request failed', { stage, httpStatus: lastStatus, code: gatewayError.code });
          throw gatewayError;
        }

        const delayMs = Math.round(retryDelays[attempt] * (0.9 + Math.random() * 0.2));
        const retry = { attempt: attempt + 1, maxRetries: retryDelays.length, delayMs, httpStatus: lastStatus };
        console.warn('Gemini API retry scheduled', { stage, ...retry });
        onRetry?.(retry);
        await wait(delayMs, undefined, { signal: abortSignal });
      }
    }
  } catch (error) {
    if (deadline.aborted && !(error instanceof GatewayError)) {
      throw providerError({ status: lastStatus }, true);
    }
    throw error;
  } finally {
    console.info('Gemini API request finished', { stage, httpStatus: lastStatus });
  }
}

export function createGenerator(apiKey, model) {
  const client = apiKey ? new GoogleGenAI({ apiKey, vertexai: false }) : null;

  async function runPass(stage, input, options) {
    const { schema, maxOutputTokens = 6000 } = passes[stage];
    const result = await generateWithRetry(client, {
      model,
      contents: JSON.stringify(input),
      config: {
        systemInstruction: instructions[stage],
        responseMimeType: 'application/json',
        responseJsonSchema: schema,
        maxOutputTokens,
      },
    }, stage, options);

    const finishReason = result.candidates?.[0]?.finishReason ?? result.promptFeedback?.blockReason;
    try {
      if (finishReason !== 'STOP') throw new Error();
      const output = JSON.parse(result.text);
      if (!validOutput(output, schema, stage === 'polish' ? 'generate' : stage)) throw new Error();
      return output;
    } catch {
      console.error('Gemini API response unusable', {
        stage,
        httpStatus: 200,
        code: 'GEMINI_OUTPUT',
      });
      throw new GatewayError(502, 'GEMINI_OUTPUT', 'Gemini returned an incomplete or unusable result. Try again.');
    }
  }

  async function expandArticle(draft, headings, wordsToAdd, run) {
    const lines = draft.markdown.split(/\r?\n/);
    const bodySections = headings.length - 1;
    const angles = ['an illustrative scenario', 'practical questions', 'a tradeoff', 'preparing for the next step'];
    const blocks = Math.min(angles.length, Math.ceil(wordsToAdd / 300));
    const words = Math.ceil(wordsToAdd / blocks);
    const additions = await Promise.all(angles.slice(0, blocks).map(async (angle, index) => {
      const section = Math.floor(index * bodySections / blocks);
      const { paragraphs } = await runPass('expand', {
        ...draft, sectionHeading: lines[headings[section]], angle, words,
      }, run);
      return { line: headings[section + 1], paragraphs };
    }));

    for (const { line, paragraphs } of additions.reverse()) {
      lines.splice(line, 0, '', paragraphs.join('\n\n'), '');
    }
    return { markdown: lines.join('\n') };
  }

  return async (stage, body, options = {}) => {
    const input = validateInput(stage, body);
    if (!client) {
      throw new GatewayError(503, 'GEMINI_NOT_CONFIGURED', 'Configure a server-side Gemini API key and restart ChannelizeAI.');
    }

    const run = { ...options, deadline: AbortSignal.timeout(90000) };
    if (stage === 'research') {
      const draftBrief = await runPass('research', input, run);
      const researchBrief = await runPass('verifyResearch', { ...input, draftBrief }, run);
      if (!input.researchMaterial) researchBrief.suppliedFindings = [];
      return { researchBrief };
    }
    if (stage === 'outline') return { outline: await runPass(stage, input, run) };
    if (stage === 'generate') return { article: await runPass(stage, input, run) };
    if (stage === 'revise') return { revision: await runPass(stage, input, run) };

    const minWords = Math.ceil(input.wordCount * 0.9);
    const maxWords = Math.floor(input.wordCount * 1.1);
    let article = { markdown: input.markdown };
    for (let revision = 0; ; revision++) {
      const measuredWords = articleWordCount(article.markdown);
      const draft = { ...input, markdown: article.markdown, measuredWords };
      const { issues } = await runPass('review', draft, run);
      if (issues.length === 0 && measuredWords >= minWords && measuredWords <= maxWords) return { article };

      console.info('Article review needs changes', {
        revision, measuredWords, targetWords: input.wordCount, editorialIssues: issues.length,
      });
      if (revision === maxArticleRevisions) break;
      const wordsToAdd = input.wordCount - measuredWords;
      const headings = input.wordCount >= 1500 && wordsToAdd >= 400 && issues.length === 0
        ? articleHeadings(article.markdown) : [];
      article = headings.length >= 2
        ? await expandArticle(draft, headings, wordsToAdd, run)
        : await runPass('polish', { ...draft, issues, minWords, maxWords, wordsToAdd }, run);
    }
    throw new GatewayError(502, 'ARTICLE_REVIEW_FAILED', 'Gemini’s revised article still missed the editorial or length checks. Try again.');
  };
}
