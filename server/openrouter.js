import { setTimeout as wait } from 'node:timers/promises';
import { GatewayError } from './validation.js';

const endpoint = 'https://openrouter.ai/api/v1/chat/completions';
const retryDelays = [2000, 4000, 8000];
const retryableStatuses = new Set([429, 500, 502, 503, 504]);

function providerError(status, limitSource) {
  switch (status) {
    case 408:
    case 504:
      return new GatewayError(504, 'OPENROUTER_TIMEOUT', 'OpenRouter took too long to respond. Retry this stage.');
    case 429:
      if (limitSource === 'openrouter_free_tier_daily') {
        return new GatewayError(429, 'OPENROUTER_RATE_LIMIT', 'OpenRouter’s daily free-model limit was reached. Retry this stage after the daily reset at 00:00 UTC.');
      }
      return new GatewayError(429, 'OPENROUTER_RATE_LIMIT', 'OpenRouter’s rate limit was reached. Wait and retry this stage.');
    case 401:
      return new GatewayError(503, 'OPENROUTER_CREDENTIALS', 'OpenRouter rejected the server API key. Check that the server key is valid and active.');
    case 402:
      return new GatewayError(503, 'OPENROUTER_CREDITS', 'OpenRouter reported a payment or credit limit. Check the account balance and key spending limit.');
    case 403:
      return new GatewayError(503, 'OPENROUTER_ACCESS', 'OpenRouter denied permission for this request. Check the key permissions and model access.');
    case 404:
      return new GatewayError(503, 'OPENROUTER_MODEL', 'OpenRouter could not find a compatible endpoint. Check OPENROUTER_MODEL and its structured output support.');
    case 400:
    case 422:
      return new GatewayError(502, 'OPENROUTER_REQUEST_REJECTED', 'OpenRouter rejected the request. Check that the configured model supports structured outputs and the requested length.');
    case null:
      return new GatewayError(502, 'OPENROUTER_CONNECTION', 'ChannelizeAI could not reach OpenRouter. Check the connection and retry this stage.');
    default:
      return status >= 500
        ? new GatewayError(503, 'OPENROUTER_UNAVAILABLE', 'OpenRouter or its model provider is temporarily unavailable. Retry this stage shortly.')
        : new GatewayError(502, 'OPENROUTER_ERROR', 'OpenRouter could not complete the request. Retry this stage.');
  }
}

function retryAfterMs(header) {
  if (!header) return 0;
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}

export async function requestCompletion(apiKey, request, stage, { onRetry, signal, deadline, deadlineAt }) {
  const abortSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let httpStatus = null;
  try {
    for (let attempt = 0; ; attempt++) {
      abortSignal.throwIfAborted();
      httpStatus = null;
      let retryAfter = 0;
      let limitSource;
      let payload;
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
          redirect: 'error',
          signal: abortSignal,
        });
        if (response.ok) {
          payload = await response.json().catch((error) => {
            if (!(error instanceof SyntaxError)) throw error;
            return null;
          });
          const error = payload?.error ?? payload?.choices?.[0]?.error;
          if (!error) return payload;
          const code = Number(error.code);
          httpStatus = Number.isInteger(code) && code >= 400 && code <= 599 ? code : 502;
          limitSource = error.metadata?.limit_source;
        } else {
          httpStatus = response.status;
          if (httpStatus === 429) {
            // Inspect only the limit classification. Provider error text may contain private data.
            const result = await response.json().catch(() => null);
            limitSource = result?.error?.metadata?.limit_source;
          } else if (response.body) {
            await response.body.cancel().catch(() => {});
          }
        }
        retryAfter = retryAfterMs(response.headers.get('Retry-After'));
        if (httpStatus === 429) {
          const resetAt = Number(response.headers.get('X-RateLimit-Reset'));
          if (Number.isSafeInteger(resetAt)) retryAfter = Math.max(retryAfter, resetAt - Date.now());
        }
      } catch {
        abortSignal.throwIfAborted();
      }

      const backoff = retryDelays[attempt];
      if (limitSource === 'openrouter_free_tier_daily' || backoff === undefined || !retryableStatuses.has(httpStatus)) {
        throw providerError(httpStatus, limitSource);
      }
      const delayMs = Math.max(retryAfter, Math.round(backoff * (0.9 + Math.random() * 0.2)));
      if (performance.now() + delayMs >= deadlineAt) throw providerError(httpStatus);
      const retry = { attempt: attempt + 1, maxRetries: retryDelays.length, delayMs, httpStatus };
      console.warn('OpenRouter API retry scheduled', { stage, ...retry });
      onRetry?.(retry);
      await wait(delayMs, undefined, { signal: abortSignal });
    }
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted();
    const failure = deadline.aborted ? providerError(504) : error;
    console.error('OpenRouter API request failed', { stage, httpStatus, code: failure.code });
    throw failure;
  }
}
