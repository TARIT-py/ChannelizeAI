import { expect, test } from '@playwright/test';
import { draftStorageKey, openMarkdown, openWorkspace, readDrafts } from '../helpers/workspace.js';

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
  await page.getByRole('button', { name: 'New Project' }).click();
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
