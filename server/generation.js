import { setTimeout as wait } from 'node:timers/promises';
import { GoogleGenAI } from '@google/genai';
import { GatewayError, validateInput, validOutput } from './validation.js';
import { articleSchema, instructions, outlineSchema, researchSchema, revisionSchema } from './prompts.js';

const stages = {
  research: { key: 'researchBrief', schema: researchSchema },
  outline: { key: 'outline', schema: outlineSchema },
  generate: { key: 'article', schema: articleSchema },
  revise: { key: 'revision', schema: revisionSchema },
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

function redactMessage(message, apiKey) {
  if (typeof message !== 'string') return null;

  let safe = message;
  const secrets = new Set([apiKey, ...Object.entries(process.env)
    .filter(([name]) => /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTHORIZATION|COOKIE|CONNECTION_STRING|PRIVATE|DATABASE_URL/i.test(name))
    .map(([, value]) => value)]);
  for (const secret of secrets) {
    if (secret) safe = safe.replaceAll(secret, '[redacted]');
  }
  return safe
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted URL]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\b(api[-_ ]?key|authorization|access[-_ ]?token|password|client[-_ ]?secret)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[redacted]')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .slice(0, 1600);
}

function providerError({ status, code, message, reason }, timedOut) {
  if (timedOut || status === 504) {
    return new GatewayError(504, 'GEMINI_TIMEOUT', 'Gemini took too long to respond. Try again.');
  }
  if (status === 429 || code === 'RESOURCE_EXHAUSTED') {
    return new GatewayError(429, 'GEMINI_RATE_LIMIT', 'Gemini’s quota or rate limit was reached. Wait and retry this stage, or check the Gemini project’s quota if this continues.');
  }
  if (status === 401 || code === 'UNAUTHENTICATED' || /API_KEY_(INVALID|EXPIRED|SERVICE_BLOCKED)|API key not valid/i.test(`${reason ?? ''} ${message ?? ''}`)) {
    return new GatewayError(503, 'GEMINI_CREDENTIALS', 'Gemini rejected the server API key. Check that the key in .env is valid and active.');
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
    return new GatewayError(502, 'GEMINI_CONNECTION', 'DraftForge could not reach Gemini. Check the server’s internet connection and try again.');
  }
  return new GatewayError(502, 'GEMINI_ERROR', 'Gemini could not complete this request. Check the server logs if it continues.');
}

const retryDelays = [2000, 4000, 8000];
const retryableStatuses = new Set([429, 500, 502, 503, 504]);

function isPermanent({ code, message }) {
  return /API_KEY_|API key not valid|INVALID_ARGUMENT|PERMISSION_DENIED|UNAUTHENTICATED|FAILED_PRECONDITION|BILLING_DISABLED/i
    .test(`${code ?? ''} ${message ?? ''}`);
}

async function generateWithRetry(client, request, stage, apiKey, { onRetry, signal }) {
  const deadline = AbortSignal.timeout(90000);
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
          console.error('Gemini API request failed', {
            stage,
            httpStatus: lastStatus,
            geminiCode: redactMessage(diagnostic.code, apiKey),
            message: redactMessage(diagnostic.message, apiKey),
          });
          const gatewayError = providerError(diagnostic, deadline.aborted);
          gatewayError.cause = error;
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

  return async (stage, body, options = {}) => {
    const input = validateInput(stage, body);
    if (!client) {
      throw new GatewayError(503, 'GEMINI_NOT_CONFIGURED', 'Add a Gemini API key to the server .env file and restart DraftForge.');
    }

    const { key, schema } = stages[stage];
    const stageName = stage === 'generate' ? 'article' : stage;
    const result = await generateWithRetry(client, {
      model,
      contents: JSON.stringify(input),
      config: {
        systemInstruction: instructions[stage],
        responseMimeType: 'application/json',
        responseJsonSchema: schema,
        maxOutputTokens: stage === 'generate' ? 12000 : stage === 'revise' ? 4000 : 6000,
      },
    }, stageName, apiKey, options);

    const finishReason = result.candidates?.[0]?.finishReason ?? result.promptFeedback?.blockReason;
    try {
      if (finishReason !== 'STOP') throw new Error();
      const output = JSON.parse(result.text);
      if (!validOutput(output, schema, stage)) throw new Error();
      if (stage === 'research' && !input.researchMaterial) output.suppliedFindings = [];
      return { [key]: output };
    } catch {
      console.error('Gemini API response unusable', {
        stage: stageName,
        httpStatus: 200,
        geminiCode: redactMessage(finishReason, apiKey),
        message: 'Generation did not finish normally or the response did not match the expected schema.',
      });
      throw new GatewayError(502, 'GEMINI_OUTPUT', 'Gemini returned an incomplete or unusable result. Try again.');
    }
  };
}
