import { expect } from '@playwright/test';

export const draftStorageKey = 'draftforge.drafts.v1';

export async function openWorkspace(page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Writing workspace' })).toBeVisible();
}

export async function fillBrief(page, topic) {
  await page.getByLabel('Blog topic').fill(topic);
  await page.getByLabel('Target audience').fill('Undergraduate students');
  await page.getByLabel('Research material').fill('Workshop notes on student feedback.');
}

export async function openMarkdown(page) {
  await page.getByRole('tab', { name: 'Final Blog' }).click();
  await page.getByRole('button', { name: 'Markdown', exact: true }).click();
  return page.getByRole('textbox', { name: 'Article Markdown' });
}

export function generationRequests(page) {
  const requests = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && ['/api/research', '/api/outline', '/api/generate', '/api/review', '/api/revise'].includes(path)) {
      requests.push({ path, body: request.postDataJSON() });
    }
  });
  return requests;
}

export function readDrafts(page) {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]'), draftStorageKey);
}
