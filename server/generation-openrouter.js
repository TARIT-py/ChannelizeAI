import { createWorkflow } from './generation-workflow.js';
import { requestCompletion } from './openrouter.js';
import { GatewayError } from './validation.js';

const reasoningLimits = {
  research: 640, verifyResearch: 512, outline: 640, generate: 1536,
  review: 640, polish: 1280, expand: 768, revise: 256,
};

function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function createGenerator(apiKey, model) {
  const reasoningBudget = (stage) => model === 'nvidia/nemotron-3.5-super-vl:free' ? reasoningLimits[stage] : 0;
  return createWorkflow({
    provider: 'OpenRouter',
    errorPrefix: 'OPENROUTER',
    reasoningBudget,
    requestPass: apiKey && model ? requestPass : null,
    configurationError: () => new GatewayError(503, 'OPENROUTER_NOT_CONFIGURED',
      'Configure OPENROUTER_API_KEY and OPENROUTER_MODEL on the server and restart ChannelizeAI.'),
  });

  async function requestPass(stage, input, { schema, systemInstruction, maxOutputTokens }, options) {
    const request = {
      model,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: JSON.stringify(input) },
      ],
      provider: { require_parameters: true },
      response_format: { type: 'json_schema', json_schema: { name: stage, strict: true, schema } },
      max_completion_tokens: maxOutputTokens,
    };
    const reasoning = reasoningBudget(stage);
    if (reasoning) request.reasoning = { max_tokens: reasoning };
    const response = await requestCompletion(apiKey, request, stage, options);
    const choice = response?.choices?.[0];
    const { finish_reason: finishReason, message } = choice ?? {};
    const usage = response?.usage;
    console.info('OpenRouter token usage', {
      stage,
      maxOutputTokens,
      reasoningBudget: request.reasoning?.max_tokens,
      finishReason: ['stop', 'length', 'content_filter', 'tool_calls', 'error'].includes(finishReason) ? finishReason : undefined,
      inputTokens: tokenCount(usage?.prompt_tokens),
      outputTokens: tokenCount(usage?.completion_tokens),
      reasoningTokens: tokenCount(usage?.completion_tokens_details?.reasoning_tokens),
      cachedInputTokens: tokenCount(usage?.prompt_tokens_details?.cached_tokens),
      totalTokens: tokenCount(usage?.total_tokens),
    });
    return {
      complete: finishReason === 'stop',
      truncated: finishReason === 'length',
      filtered: finishReason === 'content_filter' || Boolean(message?.refusal),
      text: message?.content,
    };
  }
}
