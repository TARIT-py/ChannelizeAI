import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { draftStorageKey, openMarkdown, openWorkspace, readDrafts } from '../helpers/workspace.js';

test('five independently edited drafts survive a refresh', async ({ page }) => {
  await openWorkspace(page);
  const titles = Array.from({ length: 5 }, (_, index) => 'QA independent draft ' + (index + 1));
  const save = page.getByRole('button', { name: 'Save Draft', exact: true });
  async function open(title) {
    await page.getByRole('button', { name: 'My Drafts' }).click();
    await page.getByRole('button', { name: 'Open ' + title, exact: true }).click();
    return openMarkdown(page);
  }
  for (const [index, title] of titles.entries()) {
    await page.getByRole('button', { name: 'New Draft', exact: true }).click();
    await page.getByLabel('Blog topic').fill(title);
    if (index < 3) {
      await page.getByRole('button', { name: 'Generate Blog', exact: true }).click();
      await expect(page.locator('#article-preview h1')).toHaveText(title);
    } else {
      await (await openMarkdown(page)).fill('# ' + title);
    }
    await save.click();
  }
  const saved = await readDrafts(page);
  const ids = new Map(saved.map((draft) => [draft.topic, draft.id]));
  expect(new Set(ids.values()).size).toBe(5);
  for (const title of titles.toReversed()) {
    const markdown = await open(title);
    await expect(markdown).toHaveValue(saved.find((draft) => draft.topic === title).markdown);
    await markdown.fill('# Revised ' + title);
    await save.click();
  }
  await page.reload();
  for (const title of titles) await expect(await open(title)).toHaveValue('# Revised ' + title);
  expect(new Map((await readDrafts(page)).map((draft) => [draft.topic, draft.id]))).toEqual(ids);
});

test('creates three drafts, updates one, saves a separate copy, and deletes independently', async ({ page }) => {
  await openWorkspace(page);
  const save = page.getByRole('button', { name: 'Save Draft', exact: true });
  const openLibrary = () => page.getByRole('button', { name: 'My Drafts' }).click();
  for (const title of ['First draft', 'Second draft', 'Third draft']) {
    await page.getByRole('button', { name: 'New Draft', exact: true }).click();
    await expect(page.getByLabel('Blog topic')).toHaveValue('');
    await expect(page.getByLabel('Research material')).toHaveValue('');
    await page.getByLabel('Blog topic').fill(title);
    const source = await openMarkdown(page);
    await expect(source).toHaveValue('');
    await source.fill('# ' + title);
    await save.dblclick();
    await expect(page.locator('#draft-status')).toHaveText('Draft saved in this browser.');
  }
  const original = await readDrafts(page);
  expect(original).toHaveLength(3);
  expect(new Set(original.map(({ id }) => id)).size).toBe(3);
  for (const { id, createdAt } of original) {
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number.isFinite(Date.parse(createdAt))).toBe(true);
  }
  await page.reload();
  for (const { topic, markdown } of original) {
    await openLibrary();
    const open = page.getByRole('button', { name: 'Open ' + topic, exact: true });
    await expect(open.locator('xpath=../..').locator('time')).toHaveAttribute('datetime', /T/);
    await open.click();
    await expect(await openMarkdown(page)).toHaveValue(markdown);
  }
  await openLibrary();
  await page.getByRole('button', { name: 'Open First draft', exact: true }).click();
  const first = original.find(({ topic }) => topic === 'First draft');
  const source = await openMarkdown(page);
  await source.fill('# First draft revised');
  await save.click();
  const updated = await readDrafts(page);
  expect(updated[0]).toMatchObject({ id: first.id, createdAt: first.createdAt, markdown: '# First draft revised' });
  expect(updated.filter(({ id }) => id !== first.id)).toEqual(original.filter(({ id }) => id !== first.id));

  await source.fill('# Separate copy');
  await page.getByRole('button', { name: 'Save As New Draft' }).dblclick();
  await expect(page.locator('#draft-status')).toHaveText('Saved as a new draft.');
  const withCopy = await readDrafts(page);
  expect(withCopy).toHaveLength(4);
  expect(withCopy[0]).toMatchObject({ title: 'First draft (copy)', markdown: '# Separate copy' });
  expect(withCopy[0].id).not.toBe(first.id);
  expect(withCopy.slice(1)).toEqual(updated);
  await openLibrary();
  await page.getByRole('button', { name: 'Rename Third draft' }).click();
  await page.getByLabel('Project title').fill('Renamed third draft');
  await page.getByRole('button', { name: 'Save Name' }).click();
  await expect(page.getByRole('button', { name: 'Open Renamed third draft' })).toBeVisible();
  const beforeDelete = await readDrafts(page);
  expect(beforeDelete.find(({ topic }) => topic === 'Third draft')).toMatchObject({
    id: original.find(({ topic }) => topic === 'Third draft').id, markdown: '# Third draft', title: 'Renamed third draft',
  });
  page.once('dialog', (confirmation) => confirmation.accept());
  await page.getByRole('button', { name: 'Delete Second draft' }).click();
  await expect(page.getByRole('button', { name: 'Open Second draft' })).toHaveCount(0);
  expect(await readDrafts(page)).toEqual(beforeDelete.filter(({ topic }) => topic !== 'Second draft'));
});

test('creates, reopens, duplicates and deletes projects without changing legacy drafts', async ({ page }) => {
  const legacy = {
    id: 'legacy-project', topic: 'Legacy project', audience: '', tone: 'Professional',
    wordCount: '1000', researchMaterial: 'Saved notes', markdown: '# Legacy draft',
    researchBrief: null, outline: null, generatedArticle: false,
  };
  await page.addInitScript(({ key, record }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify([record]));
  }, { key: draftStorageKey, record: legacy });
  await openWorkspace(page);
  await page.getByRole('button', { name: 'New Draft' }).click();
  await page.getByLabel('Blog topic').fill('Field notes');
  const markdown = await openMarkdown(page);
  await markdown.fill('# Field notes\n\nOriginal content.');
  await page.getByRole('button', { name: 'Save Draft' }).click();

  await page.reload();
  await page.getByRole('button', { name: 'My Drafts' }).click();
  await page.getByRole('button', { name: 'Open Legacy project' }).click();
  await expect(page.locator('#article-preview h1')).toHaveText('Legacy draft');
  await page.getByRole('button', { name: 'My Drafts' }).click();
  await page.getByRole('button', { name: 'Duplicate Field notes', exact: true }).click();
  await page.getByRole('button', { name: 'Open Field notes (copy)' }).click();
  const copy = await openMarkdown(page);
  await expect(copy).toHaveValue('# Field notes\n\nOriginal content.');
  await copy.fill('# Copy\n\nDifferent content.');
  await page.getByRole('button', { name: 'Save Draft' }).click();
  const beforeDelete = await readDrafts(page);
  const original = beforeDelete.find((record) => record.topic === 'Field notes' && !record.title);
  expect(original.markdown).toBe('# Field notes\n\nOriginal content.');

  await page.getByRole('button', { name: 'My Drafts' }).click();
  const deleteCopy = page.getByRole('button', { name: 'Delete Field notes (copy)' });
  page.once('dialog', async (dialog) => { await dialog.dismiss(); });
  await deleteCopy.click();
  await expect(deleteCopy).toBeVisible();
  page.once('dialog', async (dialog) => { await dialog.accept(); });
  await deleteCopy.click();
  await expect(deleteCopy).toHaveCount(0);
  expect(await readDrafts(page)).toEqual([original, legacy]);
  await expect(copy).toHaveValue('# Copy\n\nDifferent content.');
});

test('backups preserve the saved draft and project controls fit on mobile', async ({ page }) => {
  await openWorkspace(page);
  await page.getByLabel('Blog topic').fill('Keep a backup');
  await page.getByRole('button', { name: 'Save Draft' }).click();
  await expect(page.locator('#draft-status')).toHaveText('Draft saved in this browser.');
  const [saved] = await readDrafts(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('button', { name: 'My Drafts' }).click();
  await expect(page.getByRole('dialog', { name: 'My Drafts' })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Back Up Projects' }).click();
  const file = await download;
  expect(JSON.parse(await readFile(await file.path(), 'utf8'))).toEqual({ format: 'draftforge-backup-v1', projects: [saved] });
  for (const width of [320, 390, 820, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.locator('#drafts-dialog').evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1)).toBe(true);
  }
  expect(await readDrafts(page)).toEqual([saved]);
});
