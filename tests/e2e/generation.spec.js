import { expect, test } from '@playwright/test';
import { fillBrief, generationRequests, openMarkdown, openWorkspace, readDrafts } from '../helpers/workspace.js';

test('provider fault responses normalize without exposing the configured key', async ({ request }) => {
  for (const [topic, status, code] of [
    ['QA invalid provider key', 503, 'GEMINI_CREDENTIALS'],
    ['QA invalid provider model', 503, 'GEMINI_MODEL'],
    ['QA empty provider response', 502, 'GEMINI_OUTPUT'],
    ['QA malformed provider output', 502, 'GEMINI_OUTPUT'],
    ['QA wrong provider schema', 502, 'GEMINI_OUTPUT'],
  ]) {
    const response = await request.post('/api/research', { data: { topic } });
    expect(response.status()).toBe(status);
    expect(await response.json()).toMatchObject({ code });
    expect(await response.text()).not.toContain('fixture-only-key');
  }
});

test('a network interruption preserves the article and the same stage can be retried', async ({ page }) => {
  await openWorkspace(page);
  const source = await openMarkdown(page);
  await source.fill('# Existing article');
  const interrupter = (route) => route.abort('internetdisconnected');
  await page.route('**/api/research', interrupter, { times: 1 });
  await fillBrief(page, 'Recover from interruption');
  await page.getByRole('button', { name: 'Generate Research Brief' }).click();
  await expect(page.locator('#generation-status')).toContainText('Could not complete the request');
  await expect(source).toHaveValue('# Existing article');
  await page.getByRole('button', { name: 'Retry research brief' }).click();
  await expect(page.locator('#brief-content')).toBeVisible();
  await expect(await openMarkdown(page)).toHaveValue('# Existing article');
});

test('app reports liveness and validates requests before the provider', async ({ page, request }) => {
  const health = await request.get('/api/health');
  expect(await health.json()).toEqual({ status: 'ok', environment: 'development' });

  const response = await page.goto('/');
  expect(response.headers()['content-security-policy']).toContain("script-src 'self'");
  await expect(page.getByRole('heading', { name: 'Writing workspace' })).toBeVisible();
  for (const path of ['/.env', '/server/server.js', '/__dev/reload']) {
    expect((await request.get(path)).status()).toBe(404);
  }
  for (const path of ['/api/research', '/api/outline', '/api/generate', '/api/revise']) {
    expect((await request.post(path, { data: {} })).status()).toBe(400);
  }
  expect((await request.post('/api/research', { data: { topic: 'x'.repeat(270000) } })).status()).toBe(413);
});

test('one-click generation chains real API routes and saves all three outputs', async ({ page }) => {
  await openWorkspace(page);
  const requests = generationRequests(page);
  await fillBrief(page, 'One-click generation');
  await page.getByRole('button', { name: 'Generate Blog', exact: true }).click();

  await expect(page.locator('#article-preview h1')).toHaveText('One-click generation');
  await expect(page.locator('.workflow [data-state=complete]')).toHaveCount(4);
  expect(requests.map(({ path }) => path)).toEqual(['/api/research', '/api/outline', '/api/generate']);
  expect(requests[1].body.researchBrief.suppliedFindings).toEqual(['Workshop notes on student feedback.']);
  expect(requests[2].body.researchBrief).toEqual(requests[1].body.researchBrief);
  expect(requests[2].body.outline.sections).toHaveLength(2);

  await page.getByRole('button', { name: 'Save Draft' }).click();
  const [saved] = await readDrafts(page);
  expect(saved).toMatchObject({
    topic: 'One-click generation',
    researchMaterial: 'Workshop notes on student feedback.',
    researchBrief: requests[1].body.researchBrief,
    outline: requests[2].body.outline,
    generatedArticle: true,
  });
  await page.reload();
  await page.getByRole('button', { name: 'My Drafts' }).click();
  await page.getByRole('button', { name: 'Open One-click generation' }).click();
  await expect(page.locator('#article-preview h1')).toHaveText('One-click generation');
  await expect(page.locator('#article-save-state')).toHaveText('Saved locally');
});

test('review edits reach downstream stages and Generate Blog reuses them', async ({ page }) => {
  await openWorkspace(page);
  const requests = generationRequests(page);
  await fillBrief(page, 'Reviewed research');
  await page.getByRole('button', { name: 'Generate Research Brief' }).click();
  await page.getByText('Edit research brief', { exact: true }).click();
  await page.getByLabel('Arguments (one per line)', { exact: true }).fill('Reviewed argument');
  await page.getByRole('button', { name: 'Apply changes' }).click();
  await page.getByRole('button', { name: 'Approve Brief & Generate Outline' }).click();
  await page.getByText('Edit outline', { exact: true }).click();
  await page.getByLabel('Section 1 Key points (one per line)', { exact: true }).fill('Reviewed point');
  await page.getByRole('button', { name: 'Apply changes' }).click();
  await page.locator('#tone').selectOption('Academic');
  await page.locator('#word-count').selectOption('800');
  await page.getByRole('button', { name: 'Generate Blog', exact: true }).click();
  await expect(page.locator('#article-preview h1')).toHaveText('Reviewed research');
  expect(requests.map(({ path }) => path)).toEqual(['/api/research', '/api/outline', '/api/generate']);
  expect(requests[1].body.researchBrief.arguments).toEqual(['Reviewed argument']);
  expect(requests[2].body).toMatchObject({
    researchBrief: { arguments: ['Reviewed argument'] },
    outline: { sections: [expect.objectContaining({ keyPoints: ['Reviewed point'] }), expect.any(Object)] },
    tone: 'Academic', wordCount: 800,
  });
  await page.getByRole('button', { name: 'Save Draft' }).click();
  const [saved] = await readDrafts(page);
  expect(saved.researchBrief).toEqual(requests[2].body.researchBrief);
  expect(saved.outline).toEqual(requests[2].body.outline);
});

test('rate limit and service retries stay within a single browser request', async ({ page }, testInfo) => {
  await openWorkspace(page);
  const requests = generationRequests(page);
  await fillBrief(page, 'Temporary outage ' + testInfo.project.name + ' ' + testInfo.repeatEachIndex + ' ' + testInfo.retry);
  await page.getByRole('button', { name: 'Generate Research Brief' }).click();
  await expect(page.locator('#brief-content')).toBeVisible();

  const outline = page.getByRole('button', { name: 'Approve Brief & Generate Outline' });
  await outline.click();
  await expect(page.locator('#generation-status')).toContainText(/rate limit reached.*Retry 1 of 3/);
  await expect(outline).toBeDisabled();
  await expect(page.locator('#generation-status')).toContainText(/temporarily unavailable.*Retry 2 of 3/);
  await expect(page.locator('#outline-content')).toBeVisible({ timeout: 10000 });
  expect(requests.map(({ path }) => path)).toEqual(['/api/research', '/api/outline']);
});

test('manual article retry preserves the brief, outline, and existing edits', async ({ page }, testInfo) => {
  await openWorkspace(page);
  const requests = generationRequests(page);
  await fillBrief(page, 'Retry article ' + testInfo.project.name + ' ' + testInfo.repeatEachIndex + ' ' + testInfo.retry);
  await page.getByRole('button', { name: 'Generate Research Brief' }).click();
  await expect(page.locator('#brief-content')).toBeVisible();
  await page.getByRole('button', { name: 'Approve Brief & Generate Outline' }).click();
  await expect(page.locator('#outline-content')).toBeVisible();

  const markdown = await openMarkdown(page);
  await markdown.fill('# Existing article\n\nUnsaved work worth keeping.');
  await page.getByRole('tab', { name: 'Blog Outline' }).click();
  page.once('dialog', async (dialog) => { await dialog.accept(); });
  await page.getByRole('button', { name: 'Approve Outline & Generate Blog' }).click();
  await expect(page.locator('#generation-status')).toContainText(/Final blog failed.*permission/);
  await expect(page.locator('#writing-stage')).toHaveAttribute('data-state', 'failed');
  await expect(page.locator('#article')).toHaveValue('# Existing article\n\nUnsaved work worth keeping.');

  await page.getByRole('button', { name: 'Retry final blog' }).click();
  await expect(page.locator('#writing-stage')).toHaveAttribute('data-state', 'complete');
  expect(requests.map(({ path }) => path)).toEqual(['/api/research', '/api/outline', '/api/generate', '/api/generate']);
  expect(requests[3].body).toEqual(requests[2].body);
  await expect(markdown).toHaveValue(/^# Retry article/);
});
