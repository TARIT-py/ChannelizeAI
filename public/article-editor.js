import {
  DOMSerializer, EditorState, EditorView, baseKeymap, defaultMarkdownParser,
  defaultMarkdownSerializer, history, keymap, lift, liftListItem, redo, schema,
  setBlockType, sinkListItem, splitListItem, toggleMark, undo, wrapIn, wrapInList,
} from './vendor/editor.js';

const { nodes, marks } = schema;
const serializer = DOMSerializer.fromSchema(schema);
const markdown = defaultMarkdownSerializer;
const plainText = (doc) => doc.textBetween(0, doc.content.size, ' ');

function safeLink(value) {
  try {
    const url = new URL(value, window.location.origin);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function cleanPastedHTML(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const element of template.content.querySelectorAll('[href], [src]')) {
    for (const attribute of ['href', 'src']) {
      if (element.hasAttribute(attribute) && !safeLink(element.getAttribute(attribute))) {
        element.removeAttribute(attribute);
      }
    }
  }
  return template.innerHTML;
}

function containsBlock(selection, type) {
  const { $from, $to } = selection;
  for (let depth = $from.sharedDepth($to.pos); depth > 0; depth--) {
    if ($from.node(depth).type === type) return true;
  }
  return false;
}

function toggleBlock(type, wrap, unwrap) {
  return (state, dispatch) => (containsBlock(state.selection, type) ? unwrap : wrap)(state, dispatch);
}

const commands = {
  bold: toggleMark(marks.strong),
  italic: toggleMark(marks.em),
  bullet_list: toggleBlock(nodes.bullet_list, wrapInList(nodes.bullet_list), liftListItem(nodes.list_item)),
  ordered_list: toggleBlock(nodes.ordered_list, wrapInList(nodes.ordered_list), liftListItem(nodes.list_item)),
  blockquote: toggleBlock(nodes.blockquote, wrapIn(nodes.blockquote), lift),
};

export function createArticleEditor(source) {
  const preview = document.getElementById('article-preview');
  const rich = document.getElementById('rich-editor-panel');
  const sourcePanel = document.getElementById('markdown-panel');
  const formatBar = document.getElementById('format-bar');
  const blockStyle = document.getElementById('block-style');
  const modeButtons = document.querySelectorAll('[data-editor-mode]');
  const revise = document.getElementById('revise-paragraph');
  const feedback = document.getElementById('editor-feedback');
  const linkDialog = document.getElementById('article-link-dialog');
  const linkInput = document.getElementById('article-link-url');
  const removeLink = document.getElementById('remove-article-link');
  let mode = 'preview';
  let readOnly = false;
  let richSource;
  let previewSource;
  let parsedSource;
  let parsedDoc;
  let linkRange;

  function parseSource() {
    if (parsedSource !== source.value) {
      parsedDoc = defaultMarkdownParser.parse(source.value);
      parsedSource = source.value;
    }
    return parsedDoc;
  }

  function plugins() {
    return [
      history(),
      keymap({
        'Mod-z': undo, 'Mod-Shift-z': redo, 'Mod-y': redo,
        'Mod-b': commands.bold, 'Mod-i': commands.italic,
        Enter: splitListItem(nodes.list_item),
        'Alt-ArrowRight': sinkListItem(nodes.list_item),
        'Alt-ArrowLeft': liftListItem(nodes.list_item),
      }),
      keymap(baseKeymap),
    ];
  }

  const view = new EditorView(document.getElementById('rich-editor'), {
    state: EditorState.create({ doc: parseSource(), plugins: plugins() }),
    editable: () => !readOnly,
    attributes: { role: 'textbox', 'aria-label': 'Article editor', 'aria-multiline': 'true' },
    transformPastedHTML: cleanPastedHTML,
    dispatchTransaction(transaction) {
      const state = view.state.apply(transaction);
      view.updateState(state);
      if (transaction.docChanged) {
        source.value = markdown.serialize(state.doc);
        richSource = source.value;
        parsedSource = source.value;
        parsedDoc = state.doc;
        source.dispatchEvent(new Event('input', { bubbles: true }));
      }
      updateToolbar();
    },
  });
  richSource = source.value;

  function updateToolbar() {
    const { state } = view;
    const { empty, from, to, $from } = state.selection;
    blockStyle.value = $from.parent.type === nodes.heading ?
      String(Math.min($from.parent.attrs.level, 3)) : '0';
    blockStyle.disabled = readOnly;
    for (const button of formatBar.querySelectorAll('button')) {
      const format = button.dataset.format;
      const mark = { bold: marks.strong, italic: marks.em, link: marks.link }[format];
      const active = mark
        ? (empty ? mark.isInSet(state.storedMarks ?? $from.marks()) : state.doc.rangeHasMark(from, to, mark))
        : containsBlock(state.selection, nodes[format]);
      button.disabled = readOnly;
      button.setAttribute('aria-pressed', String(Boolean(active)));
    }
  }

  function sync() {
    if (mode === 'preview' && previewSource !== source.value) {
      const doc = parseSource();
      if (source.value.trim()) {
        preview.replaceChildren(serializer.serializeFragment(doc.content));
      } else {
        const placeholder = document.createElement('p');
        placeholder.className = 'document-placeholder';
        placeholder.textContent = 'Your article will appear here. Choose Edit or Markdown to start writing.';
        preview.replaceChildren(placeholder);
      }
      previewSource = source.value;
    }
    if (mode === 'edit' && richSource !== source.value) {
      view.updateState(EditorState.create({ doc: parseSource(), plugins: plugins() }));
      richSource = source.value;
    }
    revise.hidden = mode === 'preview';
    revise.disabled = readOnly || !source.value.trim();
    updateToolbar();
  }

  function setMode(next) {
    mode = next;
    preview.hidden = mode !== 'preview';
    rich.hidden = mode !== 'edit';
    sourcePanel.hidden = mode !== 'markdown';
    for (const button of modeButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.editorMode === mode));
    }
    showFeedback('');
    sync();
  }

  function showFeedback(message) {
    feedback.textContent = message;
    feedback.hidden = !message;
  }

  function applyCommand(command) {
    if (!readOnly) command(view.state, view.dispatch, view);
    view.focus();
  }

  function openLinkDialog() {
    const { from, to, empty, $from } = view.state.selection;
    let start = from;
    let end = to;
    const active = marks.link.isInSet($from.marks());
    if (empty && active) {
      $from.parent.forEach((node, offset) => {
        const position = $from.start() + offset;
        if (position <= end && position + node.nodeSize >= start && active.isInSet(node.marks)) {
          start = Math.min(start, position);
          end = Math.max(end, position + node.nodeSize);
        }
      });
    }
    if (start === end) {
      showFeedback('Select the text you want to link.');
      return;
    }

    linkRange = { start, end };
    linkInput.value = active?.attrs.href ?? '';
    linkInput.setCustomValidity('');
    removeLink.hidden = !view.state.doc.rangeHasMark(start, end, marks.link);
    linkDialog.showModal();
  }

  function applyLink(url) {
    if (!readOnly && linkRange) {
      const { start, end } = linkRange;
      const transaction = view.state.tr.removeMark(start, end, marks.link);
      if (url) transaction.addMark(start, end, marks.link.create({ href: url }));
      view.dispatch(transaction);
    }
    linkDialog.close();
    view.focus();
  }

  for (const button of modeButtons) {
    button.addEventListener('click', () => setMode(button.dataset.editorMode));
  }
  formatBar.addEventListener('mousedown', (event) => {
    if (event.target.closest('button')) event.preventDefault();
  });
  formatBar.addEventListener('click', (event) => {
    const button = event.target.closest('[data-format]');
    if (!button || readOnly) return;
    showFeedback('');
    if (button.dataset.format === 'link') openLinkDialog();
    else applyCommand(commands[button.dataset.format]);
  });
  blockStyle.addEventListener('change', () => {
    const level = Number(blockStyle.value);
    applyCommand(level ? setBlockType(nodes.heading, { level }) : setBlockType(nodes.paragraph));
  });
  document.getElementById('article-link-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const url = linkInput.value.trim();
    if (!url || !safeLink(url)) {
      linkInput.setCustomValidity('Enter a valid web, email, or relative link.');
      linkInput.reportValidity();
      return;
    }
    applyLink(url);
  });
  linkInput.addEventListener('input', () => linkInput.setCustomValidity(''));
  removeLink.addEventListener('click', () => applyLink(''));
  linkDialog.addEventListener('close', () => { linkRange = null; });

  function markdownParagraph() {
    const value = source.value;
    const { selectionStart, selectionEnd } = source;
    const boundaries = [...value.matchAll(/\r?\n[ \t]*\r?\n(?:[ \t]*\r?\n)*/g)];
    let start = 0;
    for (const match of [...boundaries, { index: value.length, 0: '' }]) {
      const end = match.index;
      if (start <= selectionStart && selectionEnd <= end) {
        const doc = defaultMarkdownParser.parse(value.slice(start, end));
        if (doc.childCount !== 1 || doc.firstChild.type !== nodes.paragraph || !doc.textContent.trim()) return null;
        return {
          text: plainText(doc),
          apply(text) {
            const paragraph = nodes.paragraph.create(null, schema.text(text));
            const replacement = markdown.serialize(nodes.doc.create(null, paragraph));
            source.setRangeText(replacement, start, end, 'select');
            source.dispatchEvent(new Event('input', { bubbles: true }));
          },
        };
      }
      start = end + match[0].length;
    }
    return null;
  }

  function richParagraph() {
    const { $from, $to } = view.state.selection;
    if (!$from.sameParent($to) || $from.parent.type !== nodes.paragraph || !$from.parent.textContent.trim()) return null;
    const start = $from.start();
    const end = $from.end();
    return {
      text: $from.parent.textContent,
      apply(text) {
        view.dispatch(view.state.tr.replaceWith(start, end, schema.text(text)));
      },
    };
  }

  function captureParagraph() {
    if (readOnly || mode === 'preview') return null;
    const paragraph = mode === 'edit' ? richParagraph() : markdownParagraph();
    if (!paragraph) return null;
    const snapshot = source.value;
    const initialMode = mode;
    return {
      text: paragraph.text,
      apply(text) {
        if (readOnly || mode !== initialMode || source.value !== snapshot) return false;
        paragraph.apply(text);
        return true;
      },
    };
  }

  return {
    sync,
    setMode,
    showFeedback,
    captureParagraph,
    reset() {
      richSource = undefined;
      setMode('preview');
    },
    renderDocument(target) {
      target.replaceChildren(serializer.serializeFragment(parseSource().content));
    },
    wordCount() {
      const document = parseSource();
      const text = document.textBetween(0, document.content.size, ' ', (leaf) => leaf.type === nodes.hard_break ? ' ' : '');
      return text.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
    },
    setReadOnly(value) {
      readOnly = value;
      source.readOnly = value;
      view.setProps({ editable: () => !readOnly });
      sync();
    },
  };
}
