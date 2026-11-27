import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { openMarkdown, openWorkspace } from '../helpers/workspace.js';

test('rich editing keeps Preview, Markdown, clipboard and file export in sync', async ({ browserName, context, page }) => {
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openWorkspace(page);
  const markdown = await openMarkdown(page);
  const original = '# Feedback\n\nA clear example.\n\n- First item\n\n> Quotes stay quoted.\n\n[Source](https://example.com/guide)';
  await markdown.fill(original);

  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  const preview = page.locator('#article-preview');
  await expect(preview.getByRole('heading', { name: 'Feedback' })).toBeVisible();
  await expect(preview.getByRole('listitem')).toHaveText('First item');
  await expect(preview.locator('blockquote')).toHaveText('Quotes stay quoted.');
  await expect(preview.getByRole('link', { name: 'Source' })).toHaveAttribute('href', 'https://example.com/guide');

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const paragraph = page.getByRole('textbox', { name: 'Article editor' }).locator('p').first();
  await paragraph.click();
  await paragraph.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.insertText('Added words. ');
  await expect(paragraph).toHaveText('Added words. A clear example.');
  await page.getByRole('button', { name: 'Markdown', exact: true }).click();
  await expect(markdown).toHaveValue(/Added words\. A clear example\./);
  const latest = await markdown.inputValue();

  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(preview).toContainText('Added words.');
  if (browserName === 'chromium') {
    await page.getByRole('button', { name: 'Copy Markdown' }).click();
    await expect(page.locator('#draft-status')).toHaveText('Article copied to clipboard.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(latest);
  }

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download Markdown' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('channelizeai-blog.md');
  expect(await readFile(await download.path(), 'utf8')).toBe(latest);

  const docxDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download DOCX' }).click();
  const docx = await docxDownload;
  expect(docx.suggestedFilename()).toBe('channelizeai-blog.docx');
  expect((await readFile(await docx.path())).subarray(0, 2).toString()).toBe('PK');

  if (browserName !== 'chromium') return;
  // Produce a real Chromium PDF without opening the native print dialog.
  await page.evaluate(() => { window.print = () => {}; });
  await page.getByRole('button', { name: 'Print / Save PDF' }).click();
  await expect(page.locator('#print-article h1')).toHaveText('Feedback');
  const pdf = await page.pdf();
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.toString('latin1')).toContain('https://example.com/guide');
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect(page.locator('#print-article')).toBeEmpty();
  await expect(preview.getByRole('heading', { name: 'Feedback' })).toBeVisible();
});

test('paragraph revision waits for approval and updates only the chosen paragraph', async ({ page }) => {
  await openWorkspace(page);
  const markdown = await openMarkdown(page);
  const original = '# Feedback\n\nA wordy paragraph might need revision.\n\nKeep this paragraph unchanged.';
  await markdown.fill(original);
  await markdown.evaluate((field) => field.setSelectionRange(13, 13));
  await page.getByRole('button', { name: 'Revise paragraph' }).click();
  await page.getByLabel('Editing action').selectOption('shorten');
  await page.getByRole('button', { name: 'Get Suggestion' }).click();
  await expect(page.getByLabel('Suggested revision')).toHaveValue('A focused paragraph improves clarity.');
  await expect(markdown).toHaveValue(original);
  await page.getByRole('button', { name: 'Apply Revision' }).click();
  const revised = '# Feedback\n\nA focused paragraph improves clarity.\n\nKeep this paragraph unchanged.';
  await expect(markdown).toHaveValue(revised);
  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  await page.reload();
  await page.getByRole('button', { name: 'My Drafts' }).click();
  await page.getByRole('button', { name: 'Open Untitled blog' }).click();
  await expect(await openMarkdown(page)).toHaveValue(revised);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Markdown' }).click();
  expect(await readFile(await (await download).path(), 'utf8')).toBe(revised);
});
