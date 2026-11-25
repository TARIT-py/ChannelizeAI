import { AlignmentType, Document, ExternalHyperlink, HeadingLevel, LevelFormat, Packer, Paragraph, TextRun } from 'docx';
import { defaultMarkdownParser } from 'prosemirror-markdown';
import { GatewayError } from './validation.js';

function runs(node) {
  const result = [];
  node.forEach((child) => {
    if (child.type.name === 'hard_break') return result.push(new TextRun({ break: 1 }));
    const formats = new Map(child.marks.map((mark) => [mark.type.name, mark.attrs]));
    const text = child.text ?? child.attrs.alt ?? '';
    const href = formats.get('link')?.href;
    const external = /^https?:\/\/|^mailto:/i.test(href ?? '');
    const run = new TextRun({ text, bold: formats.has('strong'), italics: formats.has('em'),
      ...(formats.has('code') ? { font: 'Consolas' } : {}),
      ...(external ? { style: 'Hyperlink' } : {}) });
    result.push(external ? new ExternalHyperlink({ link: href, children: [run] }) : run);
  });
  return result;
}

const headings = [null, HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

export async function exportDocx(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim() || markdown.length > 100000) {
    throw new GatewayError(400, 'INVALID_ARTICLE', 'Provide an article up to 100,000 characters.');
  }
  const numbering = [];
  const paragraphs = [];

  function render(node, context = {}) {
    const type = node.type.name;
    if (type === 'ordered_list' || type === 'bullet_list') {
      const level = Math.min((context.list?.level ?? -1) + 1, 8);
      const list = { level };
      if (type === 'ordered_list') {
        list.reference = 'list-' + numbering.length;
        numbering.push({ reference: list.reference, levels: [{
          level, start: node.attrs.order || 1, format: LevelFormat.DECIMAL, text: '%' + (level + 1) + '.',
          alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540 + level * 360, hanging: 280 } } },
        }] });
      }
      node.forEach((item) => {
        item.forEach((child, _offset, index) => render(child, { ...context, list, marker: index === 0 }));
      });
      return;
    }
    if (type === 'doc' || type === 'blockquote') {
      node.forEach((child) => render(child, { ...context, quote: context.quote || type === 'blockquote' }));
      return;
    }

    const children = type === 'code_block'
      ? node.textContent.split('\n').map((text, index) => new TextRun({ text, font: 'Consolas', break: index ? 1 : 0 }))
      : runs(node);
    const paragraph = { children };
    if (type === 'heading') paragraph.heading = headings[node.attrs.level];
    if (context.quote) {
      paragraph.indent = { left: 480 };
      paragraph.border = { left: { style: 'single', size: 8, color: '96B2DC', space: 8 } };
    }
    if (context.marker && context.list?.reference) paragraph.numbering = context.list;
    else if (context.marker && context.list) paragraph.bullet = { level: context.list.level };
    else if (context.list) paragraph.indent = { left: 540 + context.list.level * 360 };
    paragraphs.push(new Paragraph(paragraph));
  }

  render(defaultMarkdownParser.parse(markdown));
  return Packer.toBuffer(new Document({ numbering: { config: numbering }, sections: [{ children: paragraphs }] }));
}
