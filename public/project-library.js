import { cloudMode, cloudRequest } from './cloud-projects.js';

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
  button.addEventListener('click', async () => {
    const pending = handler();
    if (!pending?.then) return;
    button.disabled = true;
    try {
      await pending;
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

export function createProjectLibrary({ canOpen, onOpen, onRefresh, activeId }) {
  const dialog = get('drafts-dialog');
  const historyDialog = get('project-history-dialog');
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
  let refreshSequence = 0;
  let importing = false;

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

  async function duplicate(project) {
    try {
      const entries = cloudMode ? null : store();
      const original = (cloudMode ? available : projectsIn(entries)).find((entry) => entry.id === project.id);
      if (!original) throw new Error();
      const copy = structuredClone(original);
      copy.id = crypto.randomUUID();
      copy.title = titleOf(original).slice(0, 243) + ' (copy)';
      copy.modifiedAt = new Date().toISOString();
      if (cloudMode) {
        const saved = await cloudRequest('', { method: 'POST', body: { project: copy } });
        copy.id = saved.project.id;
      } else write([copy, ...entries]);
      await refresh();
      report('Project duplicated.');
      const openButton = [...all.querySelectorAll('.project-open')].find((button) => button.dataset.id === copy.id);
      (openButton ?? search).focus();
    } catch {
      report('Could not duplicate this project. Check that it still exists and browser storage is available.', true);
    }
  }

  async function remove(project) {
    if (!window.confirm('Delete “' + titleOf(project) + '”? This also removes its saved history. You can back it up first.')) return;
    try {
      if (cloudMode) {
        await cloudRequest('/' + project.id + '?version=' + project.version, { method: 'DELETE' });
      } else {
        const entries = store();
        const index = entries.findIndex((entry) => entry?.id === project.id);
        if (index === -1) throw new Error();
        entries.splice(index, 1);
        write(entries);
      }
      await refresh();
      report('Project deleted.');
      search.focus();
    } catch (error) {
      if (error.status === 409) await refresh();
      report(error.status === 409 ? error.message : 'Could not delete this project. Check that it still exists and browser storage is available.', true);
    }
  }

  async function showHistory(project) {
    const status = get('project-history-feedback');
    const list = get('project-versions');
    list.replaceChildren();
    report('Loading saved versions…', false, status);
    historyDialog.showModal();
    try {
      const { versions } = await cloudRequest('/' + project.id + '/versions');
      if (!historyDialog.open) return;
      report('Restore a previous version as a new save.', false, status);
      for (const version of versions) {
        const row = append(list, 'li', '', 'project-row');
        const label = 'Version ' + version.version;
        const info = append(row, 'div', '', 'project-info');
        append(info, 'h3', label);
        append(info, 'p', dateFormat.format(new Date(version.created_at)), 'project-meta');
        if (version.version === project.version) append(info, 'span', 'Current version', 'project-status');
        else action(row, 'Restore ' + label.toLowerCase(), async () => {
          if (!canOpen() || !window.confirm('Restore ' + label.toLowerCase() + ' as a new saved version?')) return;
          try {
            const saved = await cloudRequest('/' + project.id, {
              method: 'PATCH', body: { project: version.document, version: project.version },
            });
            historyDialog.close();
            dialog.close();
            onOpen(saved.project);
            await refresh();
          } catch (error) {
            report(error.status === 409 ? 'Project changed. Close history and reopen it before restoring.' : error.message, true, status);
          }
        }, 'button secondary');
      }
    } catch (error) {
      if (historyDialog.open) report(error.message, true, status);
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
      if (cloudMode) action(actions, 'History', () => showHistory(project), 'button secondary', project);
      action(actions, 'Delete', () => remove(project), 'button project-delete', project);
    }
    get('recent-empty').hidden = available.length > 0;
    get('drafts-empty').hidden = storageError || available.length > 0;
    get('drafts-no-results').hidden = storageError || !available.length || filtered.length > 0;
  }

  async function refresh() {
    const sequence = ++refreshSequence;
    try {
      const next = cloudMode ? (await cloudRequest('')).projects : projectsIn(store());
      if (sequence !== refreshSequence) return;
      available = next;
      if (storageError) report('');
      storageError = false;
    } catch (error) {
      if (sequence !== refreshSequence) return;
      storageError = true;
      report(error.status === 401 ? 'Your session expired. Sign in again in another tab to keep unsaved edits.'
        : 'Saved projects could not be read. Try again before making further changes.', true);
    }
    render();
    if (!storageError) onRefresh(available.find((project) => project.id === activeId()));
  }

  renameForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = name.value.trim();
    if (!title) {
      name.setCustomValidity('Enter a project title.');
      name.reportValidity();
      return;
    }
    try {
      if (cloudMode) {
        const current = available.find((entry) => entry.id === renameId);
        if (!current) throw new Error();
        await cloudRequest('/' + current.id, {
          method: 'PATCH', body: { version: current.version, project: { ...current, title } },
        });
      } else {
        const entries = store();
        const index = entries.findIndex((entry) => entry?.id === renameId);
        if (index === -1) throw new Error();
        entries[index] = { ...entries[index], title, modifiedAt: new Date().toISOString() };
        write(entries);
      }
      renameDialog.close();
      await refresh();
      report('Project renamed.');
      const renamedButton = [...all.querySelectorAll('.project-open')].find((button) => button.dataset.id === renameId);
      (renamedButton ?? search).focus();
    } catch (error) {
      if (error.status === 409) await refresh();
      report(error.status === 409 ? error.message : 'Could not rename this project. Check that it still exists and browser storage is available.', true, get('rename-project-feedback'));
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
  get('my-drafts').addEventListener('click', async () => {
    const loading = 'Loading projects…';
    report(cloudMode ? loading : '');
    dialog.showModal();
    await refresh();
    if (get('project-feedback').textContent === loading) report('');
  });
  const importInput = get('project-import-file');
  get('import-projects').hidden = !cloudMode;
  get('backup-local-projects').hidden = !cloudMode;
  function downloadBackup(projects, filename) {
    const blob = new Blob([JSON.stringify({ format: 'draftforge-backup-v1', projects }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  get('backup-projects').addEventListener('click', async () => {
    try {
      const projects = cloudMode ? (await cloudRequest('')).projects : store();
      downloadBackup(projects, 'draftforge-projects.json');
      report('Project backup downloaded.');
    } catch {
      report('Could not download the project backup.', true);
    }
  });
  get('backup-local-projects').addEventListener('click', () => {
    try {
      downloadBackup(store(), 'draftforge-browser-drafts.json');
      report('Browser drafts backed up.');
    } catch {
      report('Could not read browser drafts.', true);
    }
  });
  get('import-projects').addEventListener('click', () => { if (!importing) importInput.click(); });
  importInput.addEventListener('change', async () => {
    const file = importInput.files[0];
    importInput.value = '';
    if (!cloudMode || importing || !file) return;
    importing = true;
    get('import-projects').disabled = true;
    try {
      if (file.size > 20000000) throw new Error('Choose a backup under 20 MB.');
      const backup = JSON.parse(await file.text());
      const projects = Array.isArray(backup) ? backup : backup?.format === 'draftforge-backup-v1' ? backup.projects : null;
      if (!Array.isArray(projects) || !projects.length || projects.length > 500 ||
          projects.some((project) => typeof project?.id !== 'string' || !project.id || project.id.length > 250)) {
        throw new Error('Choose a DraftForge backup containing 1 to 500 saved drafts with valid IDs.');
      }
      if (!window.confirm('Import ' + projects.length + ' projects into your account? Original drafts remain in the backup.')) return;
      let added = 0;
      let skipped = 0;
      let failures = 0;
      for (const project of projects) {
        report('Importing backup… ' + (added + skipped + failures) + ' of ' + projects.length + ' processed.');
        try {
          const result = await cloudRequest('', { method: 'POST', body: { project, legacyId: project.id } });
          if (result.imported) added++;
          else skipped++;
        } catch {
          failures++;
        }
      }
      await refresh();
      report(added + ' imported · ' + skipped + ' already present · ' + failures + ' failed. Keep the backup for any failed entries.', failures > 0);
    } catch (error) {
      report(error instanceof SyntaxError ? 'Choose a valid JSON backup.' : error.message, true);
    } finally {
      importing = false;
      get('import-projects').disabled = false;
    }
  });
  if (cloudMode) window.addEventListener('focus', () => void refresh());
  window.addEventListener('storage', (event) => {
    if (event.key === storageKey || event.key === null) refresh();
  });

  return {
    refresh,
    titleOf,
    sameContent: (left, right) => contentSignature(left) === contentSignature(right),
    async save(content, baseline) {
      if (cloudMode) {
        try {
          const path = baseline ? '/' + baseline.id : '';
          const project = { ...(baseline?.title ? { title: baseline.title } : {}), ...content };
          const result = await cloudRequest(path, {
            method: baseline ? 'PATCH' : 'POST', body: { project, version: baseline?.version },
          });
          return result.project;
        } catch (error) {
          if (error.status === 409 || (baseline && error.status === 404)) return null;
          throw error;
        }
      }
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
