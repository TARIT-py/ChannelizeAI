const storageKey = 'draftforge.drafts.v1';
const collator = new Intl.Collator(document.documentElement.lang, { sensitivity: 'base', numeric: true });
const dateFormat = new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: 'medium', timeStyle: 'short' });

const get = (id) => document.getElementById(id);
const text = (value) => typeof value === 'string' ? value.trim() : '';
const titleOf = (project) => text(project.title) || text(project.topic) || 'Untitled blog';

function store() {
  const raw = localStorage.getItem(storageKey);
  if (raw === null) return [];
  const entries = JSON.parse(raw);
  if (!Array.isArray(entries)) throw new Error('Saved projects could not be read.');
  return entries;
}

function write(entries) {
  localStorage.setItem(storageKey, JSON.stringify(entries));
}

function projectsIn(entries) {
  return entries.filter((entry) => entry && typeof entry.id === 'string' && entry.id);
}

function modifiedTime(project) {
  const timestamp = typeof project.modifiedAt === 'string' ? Date.parse(project.modifiedAt) : NaN;
  return Number.isFinite(timestamp) ? timestamp : null;
}

function sortProjects(projects, order) {
  return [...projects].sort((left, right) => {
    if (order === 'alphabetical') return collator.compare(titleOf(left), titleOf(right));
    const a = modifiedTime(left);
    const b = modifiedTime(right);
    if (a === null || b === null) return Number(a === null) - Number(b === null);
    return order === 'oldest' ? a - b : b - a;
  });
}

function statusOf(project) {
  if (text(project.markdown)) return project.generatedArticle ? 'Article complete' : 'Article draft';
  if (project.outline) return 'Outline ready';
  if (project.researchBrief) return 'Research ready';
  return 'Brief saved';
}

function contentSignature(project) {
  return JSON.stringify([
    project.topic, project.audience, project.tone, project.wordCount, project.researchMaterial,
    project.researchBrief, project.outline, project.markdown, project.generatedArticle,
  ]);
}

function append(parent, tag, content, className) {
  const element = document.createElement(tag);
  element.textContent = content;
  if (className) element.className = className;
  parent.append(element);
  return element;
}

function action(parent, label, handler, className, project) {
  const button = append(parent, 'button', label, className);
  button.type = 'button';
  if (project) button.setAttribute('aria-label', label + ' ' + titleOf(project));
  button.addEventListener('click', handler);
  return button;
}

export function createProjectLibrary({ canOpen, onOpen, onRefresh, activeId }) {
  const dialog = get('drafts-dialog');
  const renameDialog = get('rename-project-dialog');
  const renameForm = get('rename-project-form');
  const name = get('project-title');
  const search = get('project-search');
  const sort = get('project-sort');
  const all = get('all-drafts');
  const recent = get('recent-list');
  let available = [];
  let storageError = false;
  let renameId;

  function report(message, isError = false, element = get('project-feedback')) {
    element.textContent = message;
    element.hidden = !message;
    element.dataset.error = String(isError);
  }

  function open(id) {
    const project = available.find((entry) => entry.id === id);
    if (!project || !canOpen()) return;
    if (dialog.open) dialog.close();
    onOpen(structuredClone(project));
    render();
  }

  function rename(project) {
    renameId = project.id;
    name.value = titleOf(project);
    name.setCustomValidity('');
    report('', false, get('rename-project-feedback'));
    renameDialog.showModal();
    name.select();
  }

  function duplicate(project) {
    try {
      const entries = store();
      const original = projectsIn(entries).find((entry) => entry.id === project.id);
      if (!original) throw new Error();
      const copy = structuredClone(original);
      copy.id = crypto.randomUUID();
      copy.title = titleOf(original).slice(0, 243) + ' (copy)';
      copy.modifiedAt = new Date().toISOString();
      write([copy, ...entries]);
      refresh();
      report('Project duplicated.');
      const openButton = [...all.querySelectorAll('.project-open')].find((button) => button.dataset.id === copy.id);
      (openButton ?? search).focus();
    } catch {
      report('Could not duplicate this project. Check that it still exists and browser storage is available.', true);
    }
  }

  function remove(project) {
    if (!window.confirm('Delete “' + titleOf(project) + '” from this browser? This cannot be undone.')) return;
    try {
      const entries = store();
      const index = entries.findIndex((entry) => entry?.id === project.id);
      if (index === -1) throw new Error();
      entries.splice(index, 1);
      write(entries);
      refresh();
      report('Project deleted.');
      search.focus();
    } catch {
      report('Could not delete this project. Check that it still exists and browser storage is available.', true);
    }
  }

  function render() {
    const query = search.value.trim().toLocaleLowerCase();
    const filtered = sortProjects(available.filter((project) =>
      [titleOf(project), text(project.topic)].some((value) => value.toLocaleLowerCase().includes(query))), sort.value);
    all.replaceChildren();
    recent.replaceChildren();
    for (const project of sortProjects(available, 'recent').slice(0, 4)) {
      const row = append(recent, 'li', '');
      const button = action(row, titleOf(project), () => open(project.id));
      if (project.id === activeId()) button.setAttribute('aria-current', 'true');
    }
    for (const project of filtered) {
      const row = append(all, 'li', '', 'project-row');
      const info = append(row, 'div', '', 'project-info');
      append(info, 'h3', titleOf(project));
      const topic = text(project.topic);
      if (topic && topic !== titleOf(project)) append(info, 'p', topic, 'project-topic');

      const meta = append(info, 'div', '', 'project-meta');
      const status = append(meta, 'span', statusOf(project), 'project-status');
      if (project.generatedArticle && text(project.markdown)) status.dataset.complete = 'true';
      const timestamp = modifiedTime(project);
      if (timestamp === null) {
        append(meta, 'span', 'Modified date unavailable');
      } else {
        const date = append(meta, 'time', dateFormat.format(timestamp));
        date.dateTime = new Date(timestamp).toISOString();
        date.setAttribute('aria-label', 'Last modified ' + date.textContent);
      }
      const actions = append(row, 'div', '', 'project-actions');
      const openButton = action(actions, 'Open', () => open(project.id), 'button primary project-open', project);
      openButton.dataset.id = project.id;
      action(actions, 'Rename', () => rename(project), 'button secondary', project);
      action(actions, 'Duplicate', () => duplicate(project), 'button secondary', project);
      action(actions, 'Delete', () => remove(project), 'button project-delete', project);
    }
    get('recent-empty').hidden = available.length > 0;
    get('drafts-empty').hidden = storageError || available.length > 0;
    get('drafts-no-results').hidden = storageError || !available.length || filtered.length > 0;
  }

  function refresh() {
    try {
      available = projectsIn(store());
      if (storageError) report('');
      storageError = false;
    } catch {
      storageError = true;
      report('Saved projects could not be read. Check browser storage before making further changes.', true);
    }
    render();
    if (!storageError) onRefresh(available.find((project) => project.id === activeId()));
  }

  renameForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const title = name.value.trim();
    if (!title) {
      name.setCustomValidity('Enter a project title.');
      name.reportValidity();
      return;
    }
    try {
      const entries = store();
      const index = entries.findIndex((entry) => entry?.id === renameId);
      if (index === -1) throw new Error();
      entries[index] = { ...entries[index], title, modifiedAt: new Date().toISOString() };
      write(entries);
      renameDialog.close();
      refresh();
      report('Project renamed.');
      const renamedButton = [...all.querySelectorAll('.project-open')].find((button) => button.dataset.id === renameId);
      (renamedButton ?? search).focus();
    } catch {
      report('Could not rename this project. Check that it still exists and browser storage is available.', true, get('rename-project-feedback'));
    }
  });
  name.addEventListener('input', () => name.setCustomValidity(''));
  search.addEventListener('input', render);
  sort.addEventListener('change', render);
  get('clear-project-search').addEventListener('click', () => {
    search.value = '';
    render();
    search.focus();
  });
  get('my-drafts').addEventListener('click', () => {
    report('');
    refresh();
    dialog.showModal();
  });
  window.addEventListener('storage', (event) => {
    if (event.key === storageKey || event.key === null) refresh();
  });

  return {
    refresh,
    titleOf,
    save(content, baseline) {
      const entries = store();
      const current = baseline && projectsIn(entries).find((project) => project.id === baseline.id);
      if (baseline && (!current || contentSignature(current) !== contentSignature(baseline))) {
        return null;
      }

      const project = {
        ...current,
        ...content,
        id: current?.id ?? crypto.randomUUID(),
        modifiedAt: new Date().toISOString(),
      };
      write([project, ...entries.filter((entry) => entry?.id !== project.id)]);
      return project;
    },
  };
}
