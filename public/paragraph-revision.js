import { cloudMode } from './cloud-projects.js';

export function connectParagraphRevision(editor) {
  const dialog = document.getElementById('revision-dialog');
  const form = document.getElementById('revision-form');
  const action = document.getElementById('revision-action');
  const tone = document.getElementById('revision-tone');
  const toneField = document.getElementById('revision-tone-field');
  const result = document.getElementById('revision-result');
  const suggestion = document.getElementById('revision-text');
  const submit = document.getElementById('request-revision');
  const apply = document.getElementById('apply-revision');
  const status = document.getElementById('revision-status');
  let paragraph;
  let request;

  function report(message, error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
  }

  function clearSuggestion() {
    result.hidden = true;
    apply.hidden = true;
    suggestion.value = '';
  }

  function updateAction() {
    toneField.hidden = action.value !== 'tone';
    clearSuggestion();
    report('');
  }

  document.getElementById('revise-paragraph').addEventListener('click', () => {
    paragraph = editor.captureParagraph();
    if (!paragraph) {
      editor.showFeedback('Place the cursor in a single paragraph of body text.');
      return;
    }
    if (paragraph.text.length > 4000) {
      editor.showFeedback('Choose a paragraph with 4,000 characters or fewer.');
      return;
    }
    editor.showFeedback('');
    form.reset();
    tone.value = document.getElementById('tone').value;
    updateAction();
    document.getElementById('revision-original').textContent = paragraph.text;
    dialog.showModal();
  });

  action.addEventListener('change', updateAction);
  tone.addEventListener('change', updateAction);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (request || !paragraph) return;
    clearSuggestion();
    const controller = new AbortController();
    request = controller;
    for (const element of [submit, action, tone]) element.disabled = true;
    report('Requesting a suggestion from Gemini…');

    try {
      const input = { text: paragraph.text, action: action.value };
      if (action.value === 'tone') input.tone = tone.value;
      const response = await fetch('/api/revise', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(cloudMode ? 130000 : 100000)]),
      });
      const data = await response.json();
      if (request !== controller) return;
      if (!response.ok) throw new Error(data.error ?? 'Could not revise this paragraph.');
      if (!data.revision?.text) throw new Error('Gemini returned an empty suggestion.');
      suggestion.value = data.revision.text;
      result.hidden = false;
      apply.hidden = false;
      report('Review the suggestion before applying it.');
      suggestion.focus();
    } catch (error) {
      if (request !== controller) return;
      report(error.name === 'TimeoutError' ? 'The request timed out. Try again.' :
        error instanceof TypeError ? 'Could not reach the server. Try again.' : error.message, true);
    } finally {
      if (request === controller) {
        request = null;
        for (const element of [submit, action, tone]) element.disabled = false;
      }
    }
  });

  apply.addEventListener('click', () => {
    const text = suggestion.value.trim().replace(/\r?\n\s*/g, ' ');
    if (!text) {
      report('Enter a revision before applying it.', true);
      return;
    }
    if (!paragraph?.apply(text)) {
      report('The article changed. Reopen the revision tool for this paragraph.', true);
      return;
    }
    dialog.close();
    editor.showFeedback('Paragraph updated.');
  });

  function reset() {
    request?.abort();
    request = null;
    paragraph = null;
    for (const element of [submit, action, tone]) element.disabled = false;
    if (dialog.open) dialog.close();
  }

  dialog.addEventListener('close', reset);
  return reset;
}
