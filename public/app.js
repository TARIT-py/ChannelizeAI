import { createProjectLibrary } from './project-library.js';
import { cloudMode } from './cloud-projects.js';

const get = (id) => document.getElementById(id);
const form = get('blog-form');
const topic = get('topic');
const article = get('article');
let editor;
let editorLoading;
let articleReadOnly = false;
let resetRevision;
for (const button of document.querySelectorAll('[data-close-dialog]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}
const generate = get('generate');
const generationStatus = get('generation-status');
const generationFeedback = get('generation-feedback');
const outputFeedback = get('output-feedback');
const generationView = get('generation-view');
const generationHeading = get('generation-heading');
const workflow = get('workflow');
const cancelGeneration = get('cancel-generation');
const retryButton = get('retry-generation');
let generationRun;
const draftStatus = get('draft-status');
const tabs = [...document.querySelectorAll('[role="tab"]')];
const menu = document.querySelector('.menu-toggle');
const compactNavigation = window.matchMedia('(max-width: 52rem)');
const sidebarToggle = get('sidebar-toggle');
const settingsDialog = get('settings-dialog');
const settingsForm = get('settings-form');
const defaults = { tone: 'Professional', wordCount: '1000', theme: 'light' };
let docxDownloading = false;
const wordNumber = new Intl.NumberFormat(document.documentElement.lang);
const settingsKey = 'draftforge.settings.v1';

function readStorage(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

let preferences = { ...defaults, ...readStorage(settingsKey, {}) };
let activeDraft = null;
let saving = false;
let workspaceVersion = 0;
let savedSnapshot;
let pendingRequest;
let researchBrief = null;
let outline = null;
let generatedArticle = false;
let toastTimeout;

function showToast(message) {
  const toast = get('workspace-toast');
  clearTimeout(toastTimeout);
  toast.textContent = message;
  toast.hidden = false;
  toastTimeout = setTimeout(() => { toast.hidden = true; }, 3400);
}

function feedback(element, message, isError = false) {
  if (element === generationStatus) {
    generationFeedback.dataset.state = isError ? 'failed' : '';
    const text = document.createElement('span');
    text.textContent = message;
    element.replaceChildren(text);
  } else {
    element.textContent = message;
  }
  element.dataset.error = String(isError);
}

function openMarkdownFallback() {
  get('article-preview').hidden = true;
  get('markdown-panel').hidden = false;
  const feedback = get('editor-feedback');
  feedback.textContent = 'The rich editor could not load. You can still edit, save, and export Markdown.';
  feedback.hidden = false;
  for (const button of document.querySelectorAll('[data-editor-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.editorMode === 'markdown'));
  }
}

function loadEditor() {
  if (editorLoading) return editorLoading;
  editorLoading = Promise.all([import('./article-editor.js'), import('./paragraph-revision.js')])
    .then(([articleModule, revisionModule]) => {
      editor = articleModule.createArticleEditor(article);
      resetRevision = revisionModule.connectParagraphRevision(editor);
      editor.setReadOnly(articleReadOnly);
      for (const button of document.querySelectorAll('[data-editor-mode]')) button.disabled = false;
      updateActions();
    })
    .catch(() => openMarkdownFallback());
  return editorLoading;
}

function lockArticle(value) {
  articleReadOnly = value;
  article.readOnly = value;
  editor?.setReadOnly(value);
}

function selectTab(selected, focus = false) {
  for (const tab of tabs) {
    const active = tab === selected;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    get(tab.getAttribute('aria-controls')).hidden = !active;
  }
  const final = selected.id === 'final-tab';
  const footer = get('output-footer');
  const actions = final ? get('document-actions') : footer;
  const toolbar = get('draft-toolbar');
  if (toolbar.parentElement !== actions) actions.append(toolbar);
  footer.hidden = final;
  get('export-actions').hidden = !final;
  if (final) void loadEditor();
  if (focus) selected.focus();
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    const destinations = {
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    if (!Object.hasOwn(destinations, event.key)) return;
    event.preventDefault();
    selectTab(tabs[destinations[event.key]], true);
  });
}

function setMenu(open) {
  menu.setAttribute('aria-expanded', String(open));
  get('navigation').classList.toggle('is-open', open);
}

menu.addEventListener('click', () => setMenu(menu.getAttribute('aria-expanded') === 'false'));
compactNavigation.addEventListener('change', ({ matches }) => {
  const focusWasInNavigation = get('navigation').contains(document.activeElement);
  setMenu(false);
  if (matches && focusWasInNavigation) menu.focus();
});
function setSidebarCollapsed(collapsed) {
  document.querySelector('.layout').classList.toggle('sidebar-collapsed', collapsed);
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  sidebarToggle.setAttribute('aria-label', label);
  sidebarToggle.title = label;
}

sidebarToggle.addEventListener('click', () => {
  setSidebarCollapsed(sidebarToggle.getAttribute('aria-label') === 'Collapse sidebar');
});
get('open-recent').addEventListener('click', () => {
  setSidebarCollapsed(false);
  get('recent-heading').focus();
});
get('navigation').addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
    setMenu(false);
    menu.focus();
  }
});

function readProject() {
  return {
    ...Object.fromEntries(new FormData(form)),
    markdown: article.value,
    researchBrief,
    outline,
    generatedArticle,
  };
}

function updateActions() {
  const hasArticle = Boolean(article.value.trim());
  const words = editor ? editor.wordCount() : article.value.trim().match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  const target = Number(get('word-count').value) || Number(defaults.wordCount);
  const minutes = Math.ceil(words / 225);
  const length = get('article-length-note');
  length.hidden = !generatedArticle || Math.abs(words - target) <= target * 0.1;
  length.textContent = length.hidden ? '' : 'The article is ' + (words < target ? 'below' : 'above') +
    ' the target length. Edit the draft or use paragraph revision to adjust it.';
  get('article-word-count').textContent = `${wordNumber.format(words)} / ${wordNumber.format(target)} words`;
  get('article-reading-time').textContent = `${wordNumber.format(minutes)} min read`;
  const dirty = hasProjectChanges();
  get('article-save-state').textContent = dirty ? 'Unsaved changes' : activeDraft ? (cloudMode ? 'Saved to account' : 'Saved locally') : 'No draft saved';
  editor?.sync();
  get('copy').disabled = !hasArticle;
  get('download').disabled = !hasArticle;
  get('download-docx').disabled = !hasArticle || docxDownloading;
  get('print-article-button').disabled = !hasArticle || !editor;
  get('save').disabled = saving || (!topic.value.trim() && !hasArticle);
  get('save-as-new').hidden = !activeDraft;
  get('save-as-new').disabled = get('save').disabled;
  get('new-blog').disabled = saving;
  get('new-draft-from-library').disabled = saving;
}

function hasProjectChanges() {
  const current = readProject();
  return !savedSnapshot || Object.keys(current).some((key) => current[key] !== savedSnapshot[key]);
}

function allowProjectChange() {
  return !saving && (!hasProjectChanges() ||
    window.confirm('Discard unsaved changes and switch projects?'));
}

function showProject(project = null, focus = true) {
  workspaceVersion++;
  pendingRequest?.abort();
  resetRevision?.();
  activeDraft = project;
  showProjectTitle(project);
  closeGenerationView();
  form.reset();
  topic.setCustomValidity('');
  for (const [name, value] of Object.entries(project ?? preferences)) {
    const field = form.elements.namedItem(name);
    if (field) field.value = value;
  }
  article.value = project?.markdown ?? '';
  editor?.reset();
  researchBrief = project?.researchBrief ?? null;
  outline = project?.outline ?? null;
  generatedArticle = Boolean(project?.generatedArticle && article.value.trim());
  renderWorkflow();
  savedSnapshot = readProject();
  form.append(generationFeedback);
  let message = 'Gemini researches, outlines, writes, and reviews the blog in one run.';
  if (generatedArticle) message = 'Completed draft reopened. Ready to edit or export.';
  else if (article.value.trim()) message = 'Draft article reopened. Ready to edit or export.';
  else if (outline || researchBrief) message = 'Generate Blog runs the complete workflow for this topic.';
  if (article.value.trim() || outline || researchBrief) outputFeedback.append(generationFeedback);
  feedback(generationStatus, message);
  if (article.value.trim() || outline || researchBrief) generationFeedback.dataset.state = 'complete';
  feedback(draftStatus, project ? 'Saved draft opened.' : cloudMode ? 'Projects are saved to your account.' : 'Drafts are saved in this browser.');
  selectTab(get('final-tab'));
  updateActions();
  setMenu(false);
  if (focus) {
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      get('workspace-title').animate([{ opacity: .55, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }],
        { duration: 200, easing: 'ease-out' });
    }
    (project?.markdown ? get('final-tab') : topic).focus();
  }
}

function showProjectTitle(project) {
  const title = project ? projectLibrary.titleOf(project) : 'Writing workspace';
  get('workspace-title').textContent = title;
  document.title = `${title} · ChannelizeAI`;
}

const projectLibrary = createProjectLibrary({
  canOpen: allowProjectChange,
  onOpen: showProject,
  activeId: () => activeDraft?.id,
  onRefresh(project) {
    if (!activeDraft) return;
    if (project) {
      if (projectLibrary.sameContent(activeDraft, project)) activeDraft = project;
      showProjectTitle(project);
    } else {
      activeDraft = null;
      savedSnapshot = null;
      showProjectTitle(null);
      updateActions();
      feedback(draftStatus, 'This project was deleted. The open document is still here as an unsaved draft.');
    }
  },
});

function startNewDraft() {
  if (!allowProjectChange()) return;
  const library = get('drafts-dialog');
  if (library.open) library.close();
  showProject();
  void projectLibrary.refresh();
}

get('new-blog').addEventListener('click', startNewDraft);
get('new-draft-from-library').addEventListener('click', startNewDraft);

async function saveDraft(asNew = false) {
  if (get('save').disabled || (asNew && !activeDraft)) return;
  const content = readProject();
  const baseline = activeDraft;
  const version = workspaceVersion;
  saving = true;
  updateActions();

  try {
    const saveCopy = () => projectLibrary.save({
      ...content, title: projectLibrary.titleOf({ title: baseline.title, topic: content.topic }).slice(0, 243) + ' (copy)',
    }, null);
    let project = asNew ? await saveCopy() : await projectLibrary.save(content, baseline);
    if (version !== workspaceVersion) return void projectLibrary.refresh();
    const conflictCopy = !project;
    if (conflictCopy) {
      if (!window.confirm('This project changed elsewhere. Save your edits as a separate copy?')) return;
      project = await saveCopy();
      if (version !== workspaceVersion) return void projectLibrary.refresh();
    }
    activeDraft = project;
    savedSnapshot = content;
    showProjectTitle(project);
    await projectLibrary.refresh();
    if (version !== workspaceVersion) return;
    const message = asNew || conflictCopy ? 'Saved as a new draft.'
      : cloudMode ? 'Draft saved to your account.' : 'Draft saved in this browser.';
    feedback(draftStatus, message);
    showToast(message);
  } catch (error) {
    if (version === workspaceVersion) feedback(draftStatus, cloudMode
      ? error.message : 'Could not save the draft. Check browser storage and try again.', true);
  } finally {
    saving = false;
    updateActions();
  }
}

for (const [id, asNew] of [['save', false], ['save-as-new', true]]) {
  get(id).addEventListener('click', (event) => {
    if (event.detail <= 1) void saveDraft(asNew);
  });
}

get('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(article.value);
    feedback(draftStatus, 'Article copied to clipboard.');
    showToast('Article copied to clipboard.');
  } catch {
    feedback(draftStatus, 'Clipboard access is unavailable. Select and copy the article manually.', true);
    await loadEditor();
    if (editor) editor.setMode('markdown');
    else openMarkdownFallback();
    article.focus();
    article.select();
  }
});

function downloadArticle(blob, extension) {
  const name = topic.value.trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${Array.from(name).slice(0, 48).join('') || 'channelizeai-blog'}.${extension}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

get('download').addEventListener('click', () => {
  downloadArticle(new Blob([article.value], { type: 'text/markdown;charset=utf-8' }), 'md');
  feedback(draftStatus, 'Markdown download started.');
  showToast('Markdown download started.');
});

get('download-docx').addEventListener('click', async () => {
  if (docxDownloading) return;
  docxDownloading = true;
  updateActions();
  try {
    const response = await fetch('/api/export/docx', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markdown: article.value }), signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error((await response.json()).error || 'Could not export DOCX.');
    downloadArticle(await response.blob(), 'docx');
    feedback(draftStatus, 'DOCX download started.');
    showToast('DOCX download started.');
  } catch (error) {
    feedback(draftStatus, error.message, true);
  } finally {
    docxDownloading = false;
    updateActions();
  }
});

const signOut = get('sign-out');
signOut.hidden = !cloudMode;
signOut.addEventListener('click', async () => {
  if (!allowProjectChange()) return;
  signOut.disabled = true;
  try {
    const response = await fetch('/auth/logout', { method: 'POST', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error();
    location.replace('/account');
  } catch {
    feedback(draftStatus, 'Could not sign out. Try again.', true);
  } finally {
    signOut.disabled = false;
  }
});

get('print-article-button').addEventListener('click', () => {
  if (!editor || !article.value.trim() || document.body.classList.contains('printing-article')) return;
  const printable = get('print-article');
  const previousTitle = document.title;
  editor.renderDocument(printable);
  document.title = activeDraft ? projectLibrary.titleOf(activeDraft) : topic.value.trim() || 'ChannelizeAI Article';
  document.body.classList.add('printing-article');

  const cleanup = () => {
    document.body.classList.remove('printing-article');
    printable.replaceChildren();
    document.title = previousTitle;
  };
  window.addEventListener('afterprint', cleanup, { once: true });
  try {
    window.print();
  } catch {
    window.removeEventListener('afterprint', cleanup);
    cleanup();
    feedback(draftStatus, 'Could not open the print dialog.', true);
  }
});

for (const name of ['tone', 'wordCount']) {
  const field = settingsForm.elements.namedItem(name);
  field.replaceChildren(...Array.from(form.elements.namedItem(name).options, (option) => option.cloneNode(true)));
}

get('open-settings').addEventListener('click', () => {
  for (const name of Object.keys(defaults)) {
    const select = settingsForm.elements.namedItem(name);
    const value = preferences[name];
    select.value = Array.from(select.options).some((option) => option.value === value) ? value : defaults[name];
  }
  feedback(get('settings-status'), '');
  settingsDialog.showModal();
});

settingsDialog.addEventListener('close', () => get('open-settings').focus({ preventScroll: true }));

settingsForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const updated = Object.fromEntries(new FormData(settingsForm));

  try {
    localStorage.setItem(settingsKey, JSON.stringify(updated));
    preferences = updated;
    window.dispatchEvent(new Event('draftforge:theme-change'));
    feedback(get('settings-status'), 'Settings saved in this browser.');
  } catch {
    feedback(get('settings-status'), 'Could not save settings to browser storage.', true);
  }
});

const generationStages = {
  research: {
    stage: 'research-stage',
    key: 'researchBrief', name: 'Research brief',
    busy: 'Developing and checking the research brief against any material you supplied.',
  },
  outline: {
    stage: 'outline-stage',
    key: 'outline', name: 'Blog outline',
    busy: 'Organising the research brief into sections and key points.',
  },
  generate: {
    stage: 'writing-stage',
    key: 'article', name: 'Article draft',
    busy: 'Writing the article from the brief and outline using your selected tone and length.',
  },
  review: {
    stage: 'review-stage',
    key: 'article', name: 'Final review',
    busy: 'Checking claims, audience, tone, structure, and word count, then revising if needed.',
  },
};
const generationOrder = Object.keys(generationStages);

function appendText(container, tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  container.append(element);
  return element;
}

function appendPoints(container, items) {
  if (!items.length) return;
  const list = document.createElement('ul');
  for (const item of items) appendText(list, 'li', item);
  container.append(list);
}

function reviewNavigation(container, label) {
  const navigation = document.createElement('nav');
  navigation.className = 'review-navigation';
  navigation.setAttribute('aria-label', label);
  const list = document.createElement('ul');
  navigation.append(list);
  container.append(navigation);
  return list;
}

function addReviewLink(list, label, target) {
  const item = document.createElement('li');
  const link = appendText(item, 'a', label);
  link.href = `#${target.id}`;
  link.addEventListener('click', (event) => {
    event.preventDefault();
    const section = target.closest('details');
    if (section) section.open = true;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'start' });
  });
  list.append(item);
}

function reviewSection(container, list, id, title, open = false) {
  const details = document.createElement('details');
  details.className = 'review-section';
  details.open = open;
  const summary = document.createElement('summary');
  summary.id = id;
  appendText(summary, 'h4', title);
  details.append(summary);

  const content = document.createElement('div');
  content.className = 'review-section-content';
  details.append(content);
  container.append(details);
  addReviewLink(list, title, summary);
  return content;
}

function reviewPoints(container, title, points, emptyMessage = 'None identified.') {
  appendText(container, 'h5', title);
  if (points.length) appendPoints(container, points);
  else appendText(container, 'p', emptyMessage).className = 'review-note';
}

function suppliedLinks(material) {
  const links = new Set();
  for (const match of material.matchAll(/https?:\/\/[^\s<>"\x60]+/gi)) {
    let text = match[0].replace(/[.,;!?]+$/, '');
    while (text.endsWith(')') && text.split(')').length > text.split('(').length) {
      text = text.slice(0, -1);
    }

    try {
      const url = new URL(text);
      if (!url.username && !url.password) links.add(url.href);
    } catch {
      // The original pasted text remains available even when a link is malformed.
    }
  }
  return links;
}

function renderBrief(container) {
  appendText(container, 'h3', 'Research brief review');
  appendText(container, 'p', 'Gemini uses this brief to plan the article.').className = 'review-note';
  const navigation = reviewNavigation(container, 'Research brief sections');

  const supplied = reviewSection(container, navigation, 'brief-supplied', 'Supplied research', true);
  const material = get('research').value.trim();
  appendText(supplied, 'p', material
    ? 'Material you provided. The findings below were summarized by AI.'
    : 'No research material was supplied.').className = 'review-note';
  reviewPoints(supplied, 'Key findings from your material', researchBrief.suppliedFindings, 'No findings were extracted.');

  const links = suppliedLinks(material);
  if (links.size) {
    appendText(supplied, 'h5', 'Links you supplied');
    appendText(supplied, 'p', 'These links were provided as text. Their contents were not retrieved or verified.').className = 'review-note';
    const list = document.createElement('ul');
    for (const url of links) {
      const item = document.createElement('li');
      const link = appendText(item, 'a', url);
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('aria-label', `${url} (opens in a new tab)`);
      list.append(item);
    }
    supplied.append(list);
  }
  if (material) {
    const original = document.createElement('details');
    original.className = 'original-material';
    appendText(original, 'summary', 'View original material');
    appendText(original, 'p', material);
    supplied.append(original);
  }

  const analysis = reviewSection(container, navigation, 'brief-analysis', 'AI interpretation', true);
  appendText(analysis, 'p', 'AI-generated analysis. Its claims have not been independently verified.').className = 'review-note';
  appendText(analysis, 'h5', 'Topic overview');
  appendText(analysis, 'p', researchBrief.overview);
  reviewPoints(analysis, 'Key concepts', researchBrief.keyConcepts);
  reviewPoints(analysis, 'Arguments to consider', researchBrief.arguments);

  const evidence = reviewSection(container, navigation, 'brief-evidence', 'Potential supporting evidence');
  appendText(evidence, 'p', 'AI suggestions for evidence to look for. Check each item against a source before relying on it.').className = 'review-note';
  reviewPoints(evidence, 'Supporting information to check', researchBrief.supportingInformation);

  const followUp = reviewSection(container, navigation, 'brief-follow-up', 'Gaps and source leads');
  appendText(followUp, 'p', 'AI-generated research leads for further investigation.').className = 'review-note';
  reviewPoints(followUp, 'Research gaps', researchBrief.researchGaps);
  reviewPoints(followUp, 'Suggested sources and source types', researchBrief.suggestedSources);
}

function renderOutline(container) {
  appendText(container, 'h3', outline.title);
  const navigation = reviewNavigation(container, 'Outline sections');
  for (const [id, title, copy] of [
    ['outline-introduction', 'Introduction', outline.introduction],
    ...outline.sections.map((section, index) => [`outline-section-${index}`, section.heading, section]),
    ['outline-conclusion', 'Conclusion', outline.conclusion],
  ]) {
    const content = reviewSection(container, navigation, id, title, id === 'outline-introduction');
    if (typeof copy === 'string') {
      appendText(content, 'p', copy);
      continue;
    }
    reviewPoints(content, 'Main points', copy.keyPoints);
    for (const subheading of copy.subheadings) {
      const section = document.createElement('section');
      section.className = 'outline-subsection';
      reviewPoints(section, subheading.heading, subheading.keyPoints);
      content.append(section);
    }
  }
}

const renderedOutput = new WeakMap();

function renderWorkflow() {
  for (const [name, data, render] of [['brief', researchBrief, renderBrief], ['outline', outline, renderOutline]]) {
    const container = get(`${name}-content`);
    if (renderedOutput.get(container) !== data) {
      container.replaceChildren();
      if (data) render(container);
      renderedOutput.set(container, data);
    }
    container.hidden = !data;
    get(`${name}-empty`).hidden = Boolean(data);
  }

  renderProgress();
}

function renderProgress() {
  const labels = { pending: 'Pending', active: 'In progress', complete: 'Complete', failed: 'Failed', cancelled: 'Cancelled' };
  const results = { research: researchBrief, outline, generate: generatedArticle, review: generatedArticle };
  for (const [stage, details] of Object.entries(generationStages)) {
    const step = get(details.stage);
    const complete = results[stage];
    let state = complete ? 'complete' : 'pending';
    if (generationRun) {
      const index = generationOrder.indexOf(stage);
      state = 'pending';
      if (index >= 0 && index < generationRun.index) state = 'complete';
      if (index === generationRun.index) state = generationRun.state;
    }
    if (state === 'active') step.setAttribute('aria-current', 'step');
    else step.removeAttribute('aria-current');
    step.dataset.state = state;
    step.querySelector('.step-state').textContent = labels[state];
  }
}

function closeGenerationView() {
  generationRun = null;
  generationView.hidden = true;
  generationView.parentElement.removeAttribute('data-generating');
  outputFeedback.before(workflow);
}

async function readStageResponse(response, name, signal) {
  if (!response.headers.get('content-type')?.includes('application/x-ndjson')) {
    return response.json();
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) throw new Error('The generation connection ended before a result arrived. Try again.');
      buffer += value;
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const event = JSON.parse(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (event.type === 'retry') {
          const seconds = Math.round(event.delayMs / 1000);
          const reason = event.httpStatus === 429 ? 'Gemini rate limit reached' : 'Gemini is temporarily unavailable';
          feedback(generationStatus, `${name}: ${reason}. Retry ${event.attempt} of ${event.maxRetries} in about ${seconds} seconds…`);
          generationFeedback.dataset.state = 'busy';
        } else if (event.type === 'error') {
          throw new Error(event.error);
        } else if (event.type === 'result') {
          return event.data;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function requestStage(stage, input, signal) {
  const { key, name } = generationStages[stage];
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(cloudMode ? 130000 : 100000)]);
  try {
    const response = await fetch(`/api/${stage}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson, application/json;q=0.9' },
      body: JSON.stringify(input),
      signal: requestSignal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new Error(typeof data?.error === 'string' ? data.error : `Server returned HTTP ${response.status}.`);
    }
    const data = await readStageResponse(response, name, requestSignal);
    requestSignal.throwIfAborted();
    const result = data?.[key];
    if (!result || typeof result !== 'object' || Array.isArray(result) ||
        (key === 'article' && (typeof result.markdown !== 'string' || !result.markdown.trim()))) {
      throw new Error('The server returned an incomplete result. Try again.');
    }
    return result;
  } catch (error) {
    requestSignal.throwIfAborted();
    throw error;
  }
}

async function runWorkflow(run) {
  if (pendingRequest) return;
  const { context, researchMaterial, settings, index } = run;
  const controller = new AbortController();
  run.state = 'active';
  run.markdown = article.value;
  generationRun = run;
  pendingRequest = controller;

  generate.disabled = true;
  lockArticle(true);
  get('generation-steps').append(workflow);
  get('generation-detail').append(generationFeedback);
  get('generation-topic').textContent = context.topic;
  generationHeading.textContent = 'Creating your project';
  generationView.hidden = false;
  generationView.parentElement.setAttribute('data-generating', '');
  cancelGeneration.hidden = false;
  retryButton.hidden = true;

  let current;
  try {
    for (; run.index < generationOrder.length; run.index++) {
      const stage = generationOrder[run.index];
      current = generationStages[stage];
      feedback(generationStatus, current.busy);
      generationFeedback.dataset.state = 'busy';
      renderProgress();
      if (run.index === index) {
        generationView.scrollIntoView({ block: 'nearest' });
        generationHeading.focus({ preventScroll: true });
      }
      if (stage === 'research') {
        researchBrief = await requestStage(stage, { ...context, researchMaterial }, controller.signal);
        outline = null;
      } else if (stage === 'outline') {
        outline = await requestStage(stage, { ...context, researchBrief }, controller.signal);
      } else {
        const input = { ...context, researchBrief, outline, ...settings };
        if (stage === 'generate') {
          const draft = await requestStage(stage, input, controller.signal);
          run.draftMarkdown = draft.markdown;
        } else {
          const result = await requestStage(stage, {
            ...input, researchMaterial, markdown: run.draftMarkdown,
          }, controller.signal);
          article.value = result.markdown;
          generatedArticle = true;
        }
      }
      renderWorkflow();
      updateActions();
    }

    const focusOutput = generationView.contains(document.activeElement) || document.activeElement === document.body;
    closeGenerationView();
    selectTab(get('final-tab'));
    outputFeedback.append(generationFeedback);
    feedback(generationStatus, 'Gemini reviewed the final blog. It’s ready to edit, save, or export.');
    generationFeedback.dataset.state = 'complete';
    if (focusOutput) get('final-tab').focus();
  } catch (error) {
    if (generationRun !== run) return;
    const focusRetry = generationView.contains(document.activeElement) || document.activeElement === document.body;
    const cancelled = controller.signal.aborted;
    run.state = cancelled ? 'cancelled' : 'failed';
    generationHeading.textContent = cancelled ? 'Generation cancelled' : 'Generation paused';
    let message = error.message;
    if (error.name === 'TimeoutError') message = 'The request timed out. Try again.';
    if (error instanceof TypeError) message = 'Could not complete the request. Check your connection and try again.';
    if (error instanceof SyntaxError) message = 'The server returned an unreadable result. Try again.';
    feedback(generationStatus, cancelled ? 'You can resume from this stage.' : `${current.name} failed. ${message}`, !cancelled);
    retryButton.textContent = cancelled ? 'Resume generation' : `Retry ${current.name.toLowerCase()}`;
    cancelGeneration.hidden = true;
    retryButton.hidden = false;
    generationView.parentElement.removeAttribute('data-generating');
    if (focusRetry) retryButton.focus();
  } finally {
    pendingRequest = null;
    generate.disabled = false;
    lockArticle(false);
    renderProgress();
  }
}

get('word-count').addEventListener('change', updateActions);

form.addEventListener('input', (event) => {
  if (event.target === topic) topic.setCustomValidity('');
  if (['topic', 'audience', 'researchMaterial'].includes(event.target.name) && (pendingRequest || generationRun || researchBrief)) {
    pendingRequest?.abort();
    closeGenerationView();
    researchBrief = null;
    outline = null;
    generatedArticle = false;
    renderWorkflow();
    form.append(generationFeedback);
    feedback(generationStatus, 'The blog brief changed. Generate Blog to use the new brief.');
  } else if (['tone', 'wordCount'].includes(event.target.name) && generationRun) {
    pendingRequest?.abort();
    closeGenerationView();
    form.append(generationFeedback);
    feedback(generationStatus, 'Writing settings changed. Run generation again to use the new settings.');
  }
  updateActions();
  renderProgress();
});

article.addEventListener('input', () => {
  if (!article.value.trim() && generatedArticle) {
    generatedArticle = false;
    renderWorkflow();
  }
  updateActions();
});

function mayReplaceArticle() {
  return !article.value.trim() || window.confirm('Replace the current article if generation succeeds?');
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (pendingRequest) return;
  if (!topic.value.trim()) {
    topic.setCustomValidity('Enter a blog topic.');
    topic.reportValidity();
    return;
  }

  if (!mayReplaceArticle()) return;
  runWorkflow({
    index: 0,
    context: { topic: topic.value.trim(), audience: get('audience').value.trim() },
    researchMaterial: get('research').value,
    settings: { tone: get('tone').value, wordCount: Number(get('word-count').value) },
  });
});

cancelGeneration.addEventListener('click', () => pendingRequest?.abort());
retryButton.addEventListener('click', () => {
  if (!generationRun || pendingRequest) return;
  if (article.value !== generationRun.markdown && !mayReplaceArticle()) return;
  runWorkflow(generationRun);
});

showProject(null, false);
projectLibrary.refresh();
