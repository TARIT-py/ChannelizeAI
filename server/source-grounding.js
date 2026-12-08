const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const sourceLabel = /^(?:(?:supplied|provided|user[- ]provided|original|synthetic) )*(?:(?:workshop|research|interview|meeting|field|class|study) )?(?:notes?|material|excerpt|transcript|observations?)\s*:\s*/i;
const quotedSource = /^(?:the )?(?:supplied|provided) (?:notes|material|excerpt) (?:state|states|say|says):\s*"([^"]+)"[.!?]?$/i;
const inlineSourceQuote = /(^|[.!?] )(?:the )?(?:supplied|provided) (?:notes|material|excerpt) (?:state|states|say|says):\s*"([^"]+)"([.!?])?(?= |$)/gi;
const source = /(?:notes?|sources?|material|excerpts?|transcripts?|reports?|surveys?|stud(?:y|ies)|research|data|evidence|observations?|publications?|authors?|participants?|workshops?|facilitators?|interviewees?|institutes?|universit(?:y|ies)|experts?)/;
const reporting = /(?:say|says|said|state[sd]?|show(?:s|ed)?|found|finds?|suggest(?:s|ed)?|confirm(?:s|ed)?|warn(?:s|ed)?|caution(?:s|ed)?|report(?:s|ed)?|recommend(?:s|ed)?|observ(?:e[sd]?)|describ(?:e[sd]?)|emphasiz(?:e[sd]?)|noted?|notes(?= (?:that|how|why)\b)|document(?:s|ed)?|conclud(?:e[sd]?)|identif(?:y|ies|ied)|propos(?:e[sd]?))/;
const directAttribution = new RegExp([
  String.raw`\baccording to\b(?!\s+(?:your|their|its|each|how|what)\b)`,
  String.raw`\bas (?:reported|noted|stated|documented|shown) (?:by|in)\b`,
  String.raw`\b(?:in|from) (?:the |these |our )?(?:(?:supplied|provided|original|workshop|research) )+(?:notes|material|report|excerpt|transcript)\b\s*,`,
  String.raw`\b${source.source} (?:also |directly |explicitly |specifically |consistently )?${reporting.source}\b`,
  String.raw`\b(?:come[s]?|came|drawn|derived) from (?:the |our |these |supplied |provided |original |workshop )*${source.source}\b`,
].join('|'), 'i');
const references = /\[\d+(?:\s*[,–-]\s*\d+)*\]|\([^()]{1,100},?\s+(?:19|20)\d{2}[a-z]?\)|\b(?:doi|isbn|issn)\s*:|\bet al\.|^\s*(?:references|bibliography|works cited)\s*$/i;
const statistic = /\b\d[\d.,]*\s*(?:%|percent(?:age points?)?\b)|\b\d+\s+(?:in|out of)\s+\d+\b|\b(?:a sample of|a total of|surveyed|polled)\s+\d[\d,.]*\b/i;
const hypothetical = /\b(?:hypothetical(?:ly)?|illustrative (?:example|scenario)|imagine|suppose)\b/i;
const example = /\b(?:for example|for instance|you (?:could|might|can) (?:say|ask|write)|(?:comments?|phrases?|wording|feedback|questions?|impressions?|statements?|steps?) (?:such as|like))\b|\bsample wording(?: you (?:can|could|might) (?:use|adapt|try))?\s*:|^(?:example|general|specific|next step|instead|try|avoid)\s*:/i;

function normalize(text) {
  return text.replace(/[“”]/g, '"').replace(/’/g, "'").replace(/\s+/g, ' ').trim();
}

function sourcePassages(material) {
  return material.split(/\r?\n/).map((line) => {
    const text = line.replace(/^\s*(?:[-*+]\s+|>\s*)/, '').trim();
    return Array.from(sentences.segment(text.replace(sourceLabel, '')), ({ segment }) => normalize(segment));
  });
}

export function verifiedFindings(findings, material) {
  const statements = new Set(sourcePassages(material).flat().filter((statement) => !/^(?:https?:\/\/|www\.)\S+$/i.test(statement)));
  return findings.filter((finding) => statements.has(normalize(finding)));
}

function containsVerbatimPassage(passages, excerpt) {
  const quoted = Array.from(sentences.segment(normalize(excerpt)), ({ segment }) => normalize(segment));
  if (!quoted.length || quoted.some((part) => /^(?:https?:\/\/|www\.)\S+$/i.test(part))) return false;
  return passages.some((passage) => passage.some((_, start) => quoted.every((part, offset) => part === passage[start + offset])));
}

// An explicit attribution is accepted only when the server can match the full
// quoted statement to the original material. Generated planning text is never evidence.
export function sourceIssues(tokens, material) {
  const passages = sourcePassages(material);
  const suppliedLinks = new Set((material.match(/https?:\/\/[^\s<>()]+/gi) ?? []).map((url) => url.replace(/[.,;]$/, '')));
  const issues = [];
  for (const token of tokens) {
    if (token.type !== 'inline') continue;
    const rendered = token.children.map(({ type, content }) => {
      if (type === 'softbreak' || type === 'hardbreak') return '\n';
      return type === 'text' || type === 'code_inline' ? content : '';
    }).join('');
    const isVerifiedQuote = (line) => {
      const excerpt = line.match(quotedSource)?.[1];
      return excerpt && containsVerbatimPassage(passages, excerpt);
    };
    const missingLink = token.children.some((child) => {
      const href = child.type === 'link_open' && child.attrGet('href');
      return href && !suppliedLinks.has(href);
    }) || (rendered.match(/https?:\/\/[^\s<>()]+/gi) ?? []).some((url) => !suppliedLinks.has(url.replace(/[.,;]$/, '')));
    if (!missingLink && isVerifiedQuote(normalize(rendered))) continue;
    const lines = rendered.split('\n').map((line) => normalize(line).replace(inlineSourceQuote,
      (match, boundary, excerpt, punctuation, offset, text) => {
        const following = text.slice(offset + match.length).trimStart();
        const endsSentence = !following || ((punctuation || /[.!?]$/.test(excerpt)) && /^[\p{Lu}\d]/u.test(following));
        return endsSentence && containsVerbatimPassage(passages, excerpt) ? boundary : match;
      }));
    const text = lines.join(' ').trim();
    if (!text && !missingLink) continue;
    const excerpt = text.match(quotedSource)?.[1];
    const attribution = [...sentences.segment(text)].find(({ segment }) => directAttribution.test(segment))?.segment.trim();
    let issue;
    let passage = text || normalize(rendered);
    if (missingLink || references.test(text) || lines.some((line) => references.test(line))) {
      issue = 'Remove the unsupported source reference or link.';
    } else if (attribution || excerpt) {
      passage = attribution || text;
      issue = 'Remove the attribution and any unsupported claim, or quote a full statement verbatim from the original material in its own paragraph.';
    } else if (statistic.test(text) && !hypothetical.test(text)) {
      issue = 'Remove the unsupported statistic or quote its full statement verbatim from the original material.';
    } else if (/"[^"]{2,}"/.test(text) && !hypothetical.test(text) && !example.test(text)) {
      issue = 'Remove the unverified quotation or label it clearly as hypothetical sample wording.';
    }
    if (issue) issues.push(`In “${passage.slice(0, 180)}”, ${issue[0].toLowerCase() + issue.slice(1)}`);
  }
  return issues;
}
