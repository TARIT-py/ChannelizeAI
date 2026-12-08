import { setTimeout as wait } from 'node:timers/promises';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { createWorkflow } from './generation-workflow.js';
import { GatewayError } from './validation.js';

function thinkingConfig(model) {
  const family = model.replace(/^models\//, '');
  if (/^gemini-3(?:\.1-flash-lite|\.5-flash(?:-lite)?|\.6-flash|-flash)(?:$|-preview|-latest)/.test(family)) {
    return { thinkingLevel: ThinkingLevel.MINIMAL };
  }
  if (/^gemini-(?:3(?:\.1-pro|\.[78]-flash|-pro)|4-(?:carbon|argon|neon|hydrogen))(?:$|-preview|-latest)/.test(family)) {
    return { thinkingLevel: ThinkingLevel.LOW };
  }
}

function parseRetryDelay(value) {
  return typeof value === 'string' && /^\d+(?:\.\d+)?s$/.test(value) ? Number(value.slice(0, -1)) * 1000 : 0;
}

function retryAfterMs(value) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}

function readProviderError(error, httpStatus) {
  let payload;
  try {
    payload = JSON.parse(error.message)?.error;
  } catch {
    // The SDK also throws plain errors for network and timeout failures.
  }

  const status = Number(error.status ?? payload?.code ?? httpStatus);
  const details = Array.isArray(payload?.details) ? payload.details : [];
  const reason = details.find((detail) => detail?.['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo')?.reason;
  const code = [reason, payload?.status, payload?.code, error.cause?.code, error.code, error.name]
    .find((value) => value != null && /^([A-Za-z][A-Za-z_0-9]{0,79}|[1-5][0-9]{2})$/.test(String(value)));
  return {
    status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
    code: code == null ? null : String(code),
    message: typeof payload?.message === 'string' ? payload.message : payload ? null : error.message,
    reason,
    retryDelayMs: parseRetryDelay(details.find((detail) => detail?.['@type'] === 'type.googleapis.com/google.rpc.RetryInfo')?.retryDelay),
  };
}

function providerError({ status, code, message, reason }, timedOut) {
  if (timedOut || status === 408 || status === 504) {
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
export const defaultGeminiModel = 'gemini-3.5-flash-lite';
const fallbackModel = 'gemini-3.1-flash-lite';

function isPermanent({ code, message }) {
  return /API_KEY_|API key not valid|INVALID_ARGUMENT|PERMISSION_DENIED|UNAUTHENTICATED|FAILED_PRECONDITION|BILLING_DISABLED/i
    .test(`${code ?? ''} ${message ?? ''}`);
}

async function generateWithRetry(client, request, stage, { onRetry, signal, deadline, deadlineAt }) {
  const abortSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let lastStatus = null;
  let activeModel = request.model;
  let consecutiveUnavailable = 0;

  try {
    for (let attempt = 0; ; attempt++) {
      abortSignal.throwIfAborted();
      let httpStatus = null;
      let retryAfter = 0;
      try {
        const response = await client.models.generateContent({
          ...request,
          model: activeModel,
          config: {
            ...request.config,
            abortSignal,
            thinkingConfig: thinkingConfig(activeModel),
            httpOptions: {
              // Capture the header before the SDK turns the response into an ApiError.
              async fetch(url, init) {
                const wire = await fetch(url, { ...init, redirect: 'error' });
                httpStatus = wire.status;
                retryAfter = retryAfterMs(wire.headers.get('Retry-After'));
                return wire;
              },
            },
          },
        });
        return { response, model: activeModel };
      } catch (error) {
        abortSignal.throwIfAborted();
        if (error instanceof SyntaxError && httpStatus === 200) return { response: null, model: activeModel };
        const diagnostic = readProviderError(error, httpStatus);
        lastStatus = diagnostic.status;
        if (attempt === retryDelays.length || !retryableStatuses.has(lastStatus) || isPermanent(diagnostic)) {
          throw providerError(diagnostic);
        }

        const backoff = Math.round(retryDelays[attempt] * (0.9 + Math.random() * 0.2));
        const delayMs = Math.max(backoff, retryAfter, diagnostic.retryDelayMs);
        if (performance.now() + delayMs >= deadlineAt) throw providerError(diagnostic);

        consecutiveUnavailable = lastStatus === 503 ? consecutiveUnavailable + 1 : 0;
        if (consecutiveUnavailable === 2 && activeModel.replace(/^models\//, '') === defaultGeminiModel) {
          activeModel = fallbackModel;
          console.warn('Gemini model fallback scheduled', { stage, fallbackModel });
        }
        const retry = { attempt: attempt + 1, maxRetries: retryDelays.length, delayMs, httpStatus: lastStatus };
        console.warn('Gemini API retry scheduled', { stage, ...retry });
        onRetry?.(retry);
        await wait(delayMs, undefined, { signal: abortSignal });
      }
    }
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted();
    const failure = deadline.aborted ? providerError({ status: lastStatus }, true) : error;
    console.error('Gemini API request failed', { stage, httpStatus: lastStatus, code: failure.code });
    throw failure;
  }
}

const filteredReasons = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY']);

function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function createGenerator(apiKey, configuredModel = defaultGeminiModel) {
  const client = apiKey ? new GoogleGenAI({ apiKey, vertexai: false }) : null;
  return createWorkflow({
    provider: 'Gemini',
    errorPrefix: 'GEMINI',
    requestPass: client ? requestPass : null,
    configurationError: () => new GatewayError(503, 'GEMINI_NOT_CONFIGURED',
      'Configure GEMINI_API_KEY on the server and restart ChannelizeAI.'),
  });

  async function requestPass(stage, input, pass, options) {
    const { schema, systemInstruction, maxOutputTokens } = pass;
    const { response, model } = await generateWithRetry(client, {
      model: pass.model ?? configuredModel,
      contents: JSON.stringify(input),
      config: { systemInstruction, responseMimeType: 'application/json', responseJsonSchema: schema, maxOutputTokens },
    }, stage, options);
    // Reuse a successful fallback model if this pass needs an output retry.
    pass.model = model;
    const finishReason = response?.candidates?.[0]?.finishReason;
    const blockReason = response?.promptFeedback?.blockReason;
    const usage = response?.usageMetadata;
    console.info('Gemini token usage', {
      stage,
      model: /^(?:models\/)?gemini-[a-z0-9.-]+$/.test(model) ? model : undefined,
      maxOutputTokens,
      finishReason: typeof finishReason === 'string' && /^[A-Z_]{1,40}$/.test(finishReason) ? finishReason : undefined,
      inputTokens: tokenCount(usage?.promptTokenCount),
      outputTokens: tokenCount(usage?.candidatesTokenCount),
      thinkingTokens: tokenCount(usage?.thoughtsTokenCount),
      cachedInputTokens: tokenCount(usage?.cachedContentTokenCount),
      totalTokens: tokenCount(usage?.totalTokenCount),
    });
    return {
      complete: finishReason === 'STOP',
      truncated: finishReason === 'MAX_TOKENS',
      filtered: filteredReasons.has(finishReason) || Boolean(blockReason && blockReason !== 'BLOCKED_REASON_UNSPECIFIED'),
      text: finishReason === 'STOP' ? response.text : undefined,
    };
  }
}
