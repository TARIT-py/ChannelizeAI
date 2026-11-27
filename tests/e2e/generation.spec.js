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
  await expect(page.locator('.workflow [data-state=complete] .step-label')).toHaveText([
    'Research brief', 'Article outline', 'Draft article',
  ]);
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

test('mobile progress follows each request and resumes a cancelled outline without repeating research', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await openWorkspace(page);
  const requests = generationRequests(page);
  const routes = Object.fromEntries(['research', 'outline', 'generate'].map((stage) => [stage, Promise.withResolvers()]));
  for (const [stage, deferred] of Object.entries(routes)) {
    await page.route(`**/api/${stage}`, (route) => { deferred.resolve(route); }, { times: 1 });
  }

  await fillBrief(page, 'Track project progress');
  await page.getByRole('button', { name: 'Generate Blog', exact: true }).click();
  const progress = page.getByRole('region', { name: 'Creating your project' });
  const stageStates = progress.locator('.step-state');
  await expect(progress.getByText('ChannelizeAI')).toBeVisible();
  await expect(progress.getByRole('heading')).toBeFocused();
  await expect(stageStates).toHaveText(['In progress', 'Pending', 'Pending']);
  await expect(progress.locator('[aria-current="step"]')).toHaveAttribute('id', 'research-stage');
  expect(await progress.locator('#research-stage .step-track').evaluate((track) =>
    getComputedStyle(track, '::after').animationName)).toBe('generation-sweep');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await (await routes.research.promise).continue();

  const outline = await routes.outline.promise;
  await expect(stageStates).toHaveText(['Complete', 'In progress', 'Pending']);
  await expect(page.locator('#generation-status')).toContainText('Organising the research brief');
  await progress.getByRole('button', { name: 'Cancel generation' }).click();
  await expect(page.getByRole('heading', { name: 'Generation cancelled' })).toBeVisible();
  await expect(page.locator('#generation-view .step-state')).toHaveText(['Complete', 'Cancelled', 'Pending']);
  await expect(page.locator('#brief-content')).toBeVisible();
  await outline.abort();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: 'Resume generation' }).click();
  const article = await routes.generate.promise;
  await expect(stageStates).toHaveText(['Complete', 'Complete', 'In progress']);
  expect(await progress.locator('#writing-stage .step-track').evaluate((track) =>
    getComputedStyle(track, '::after').animationName)).toBe('none');
  await article.continue();
  await expect(progress).toBeHidden();
  await expect(page.getByRole('tab', { name: 'Final Blog' })).toBeFocused();
  await expect(page.locator('#article-preview h1')).toHaveText('Track project progress');
  expect(requests.map(({ path }) => path)).toEqual(['/api/research', '/api/outline', '/api/outline', '/api/generate']);
});

test('a client deadline offers a retry and keeps the brief inputs', async ({ page }) => {
  await openWorkspace(page);
  await page.evaluate(() => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (milliseconds) => {
      AbortSignal.timeout = timeout;
      return timeout(milliseconds === 100000 ? 50 : milliseconds);
    };
  });
  const held = Promise.withResolvers();
  await page.route('**/api/research', (route) => { held.resolve(route); }, { times: 1 });
  await fillBrief(page, 'Keep brief after timeout');
  await page.getByRole('button', { name: 'Generate Research Brief' }).click();
  await expect(page.locator('#generation-status')).toContainText('The request timed out.');
  await expect(page.getByLabel('Blog topic')).toHaveValue('Keep brief after timeout');
  await (await held.promise).abort();
  await page.getByRole('button', { name: 'Retry research brief' }).click();
  await expect(page.locator('#brief-content')).toBeVisible();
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
  await expect(page.locator('#approve-brief')).toBeDisabled();
  await expect(outline).toBeHidden();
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
