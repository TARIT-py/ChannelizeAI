import { articleSchema, outlineSchema, researchSchema } from './prompts.js';

export class GatewayError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function matches(value, schema, textLimit = 2000) {
  if (schema.type === 'string') {
    return typeof value === 'string' && value.length <= textLimit && Boolean(value.trim());
  }
  if (schema.type === 'array') {
    return Array.isArray(value) && value.length <= 25 && value.every((item) => matches(item, schema.items, textLimit));
  }
  return isRecord(value) && Object.keys(value).length === schema.required.length &&
    schema.required.every((key) => Object.hasOwn(value, key) && matches(value[key], schema.properties[key], textLimit));
}

function validOutline(outline) {
  return matches(outline, outlineSchema) && outline.sections.length >= 2 &&
    outline.sections.every((section) => section.keyPoints.length > 0 &&
      section.subheadings.every((subheading) => subheading.keyPoints.length > 0));
}

export function validOutput(value, schema, stage) {
  if (stage === 'outline') return validOutline(value);
  if (stage === 'revise') return matches(value, schema, 8000) && !/[\r\n]/.test(value.text);
  if (stage === 'expand') {
    return matches(value, schema, 4000) && value.sections.length > 0 &&
      value.sections.every(({ paragraphs }) => paragraphs.length > 0 &&
        paragraphs.every((paragraph) => !/[\r\n]/.test(paragraph)));
  }
  if (stage === 'generate') {
    return matches(value, schema, 36000) && /^#\s+\S/.test(value.markdown.trim()) &&
      (value.markdown.match(/^##\s+\S/gm)?.length ?? 0) >= 2;
  }
  return matches(value, schema);
}

function invalid(message) {
  throw new GatewayError(400, 'VALIDATION_ERROR', message);
}

function readText(body, key, limit, required = false) {
  const value = Object.hasOwn(body, key) ? body[key] : '';
  if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) {
    invalid(`${key} must be ${required ? 'non-empty ' : ''}text of at most ${limit} characters.`);
  }
  return value.trim();
}

const tones = ['Professional', 'Conversational', 'Informative', 'Persuasive', 'Academic'];
const wordCounts = [500, 800, 1000, 1500, 2000];

export function validateInput(stage, body) {
  if (!isRecord(body)) invalid('Send a JSON object.');
  if (stage === 'revise') {
    const actions = ['improve', 'simplify', 'expand', 'shorten', 'tone'];
    if (!actions.includes(body.action)) invalid('Select a supported editing action.');
    const input = { text: readText(body, 'text', 4000, true), action: body.action };
    if (body.action === 'tone') {
      if (!tones.includes(body.tone)) invalid('Select a supported writing tone.');
      input.tone = body.tone;
    }
    return input;
  }
  const input = {
    topic: readText(body, 'topic', 250, true),
    audience: readText(body, 'audience', 500),
  };

  if (stage === 'research') {
    return { ...input, researchMaterial: readText(body, 'researchMaterial', 32000) };
  }
  if (!matches(body.researchBrief, researchSchema)) invalid('Provide a valid approved research brief.');
  if (stage === 'outline') return { ...input, researchBrief: body.researchBrief };

  if (!validOutline(body.outline)) invalid('Provide a valid approved outline.');
  if (!tones.includes(body.tone)) invalid('Select a supported writing tone.');
  if (!wordCounts.includes(body.wordCount)) invalid('Select a supported numeric word count.');
  const articleInput = { ...input, researchBrief: body.researchBrief, outline: body.outline, tone: body.tone, wordCount: body.wordCount };
  if (stage !== 'review') return articleInput;
  if (!validOutput({ markdown: body.markdown }, articleSchema, 'generate')) invalid('Provide a valid draft article.');
  return { ...articleInput, researchMaterial: readText(body, 'researchMaterial', 32000), markdown: body.markdown };
}
