import { expect, test } from '@playwright/test';
import { fillBrief, generationRequests, openMarkdown, openWorkspace, readDrafts } from '../helpers/workspace.js';

test('provider fault responses normalize without exposing the configured key', async ({ request }) => {
  for (const [topic, status, code] of [
    ['QA invalid provider key', 503, 'GEMINI_CREDENTIALS'],
    ['QA invalid provider model', 503, 'GEMINI_MODEL'],
    ['QA empty provider response', 502, 'GEMINI_OUTPUT'],
    ['QA malformed provider envelope', 502, 'GEMINI_OUTPUT'],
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
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Generate Blog' }).click();
  await expect(page.locator('#generation-status')).toContainText('Could not complete the request');
  await expect(source).toHaveValue('# Existing article');
  await page.getByRole('button', { name: 'Retry research brief' }).click();
  await expect(source).toHaveValue(/^# Recover from interruption/);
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
  for (const path of ['/api/research', '/api/outline', '/api/generate', '/api/review', '/api/revise']) {
    expect((await request.post(path, { data: {} })).status()).toBe(400);
  }
  expect((await request.post('/api/research', { data: { topic: 'x'.repeat(270000) } })).status()).toBe(413);
});

test('one-click generation checks the research and revises the article before showing it', async ({ page }) => {
  await openWorkspace(page);
  const requests = generationRequests(page);
  await fillBrief(page, 'One-click generation');
  await page.getByLabel('Writing tone').selectOption('Academic');
  await page.getByLabel('Word count', { exact: true }).selectOption('800');
  await page.getByRole('button', { name: 'Generate Blog', exact: true }).click();

  await expect(page.locator('#article-preview h1')).toHaveText('One-click generation');
  await expect(page.locator('#article-preview')).toContainText('Use examples from the workshop.');
  await expect(page.locator('.workflow [data-state=complete] .step-label')).toHaveText([
    'Research brief', 'Article outline', 'Draft article', 'Final blog',
  ]);
  expect(requests.map(({ path }) => path)).toEqual(['/api/research', '/api/outline', '/api/generate', '/api/review']);
  expect(requests[1].body.researchBrief.suppliedFindings).toEqual(['Workshop notes on student feedback.']);
  expect(requests[2].body.researchBrief).toEqual(requests[1].body.researchBrief);
  expect(requests[2].body.outline.sections).toHaveLength(2);
  expect(requests[3].body.markdown).toContain('90%');
  expect(requests[3].body.researchMaterial).toBe('Workshop notes on student feedback.');

  await page.getByRole('button', { name: 'Save Draft' }).click();
  const [saved] = await readDrafts(page);
  expect(saved).toMatchObject({
    topic: 'One-click generation',
    researchMaterial: 'Workshop notes on student feedback.',
    researchBrief: requests[1].body.researchBrief,
    outline: requests[2].body.outline,
    generatedArticle: true,
    markdown: expect.stringContaining('Use examples from the workshop.'),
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
  const routes = Object.fromEntries(['research', 'outline', 'generate', 'review'].map((stage) => [stage, Promise.withResolvers()]));
  for (const [stage, deferred] of Object.entries(routes)) {
    await page.route(`**/api/${stage}`, (route) => { deferred.resolve(route); }, { times: 1 });
  }

  await fillBrief(page, 'Track project progress');
  await page.getByRole('button', { name: 'Generate Blog', exact: true }).click();
  const progress = page.getByRole('region', { name: 'Creating your project' });
  const stageStates = progress.locator('.step-state');
  await expect(progress.getByText('ChannelizeAI')).toBeVisible();
  await expect(progress.getByRole('heading')).toBeFocused();
  await expect(stageStates).toHaveText(['In progress', 'Pending', 'Pending', 'Pending']);
  await expect(progress.locator('[aria-current="step"]')).toHaveAttribute('id', 'research-stage');
  expect(await progress.locator('#research-stage .step-track').evaluate((track) =>
    getComputedStyle(track, '::after').animationName)).toBe('generation-sweep');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await (await routes.research.promise).continue();

  const outline = await routes.outline.promise;
  await expect(stageStates).toHaveText(['Complete', 'In progress', 'Pending', 'Pending']);
  await expect(page.locator('#generation-status')).toContainText('Organising the research brief');
  await progress.getByRole('button', { name: 'Cancel generation' }).click();
  await expect(page.getByRole('heading', { name: 'Generation cancelled' })).toBeVisible();
  await expect(page.locator('#generation-view .step-state')).toHaveText(['Complete', 'Cancelled', 'Pending', 'Pending']);
  await outline.abort();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: 'Resume generation' }).click();
  const article = await routes.generate.promise;
  await expect(stageStates).toHaveText(['Complete', 'Complete', 'In progress', 'Pending']);
  expect(await progress.locator('#writing-stage .step-track').evaluate((track) =>
    getComputedStyle(track, '::after').animationName)).toBe('none');
  await article.continue();
  const review = await routes.review.promise;
  await expect(stageStates).toHaveText(['Complete', 'Complete', 'Complete', 'In progress']);
  await expect(page.locator('#article')).toHaveValue('');
  await review.continue();
  await expect(progress).toBeHidden();
  await expect(page.getByRole('tab', { name: 'Final Blog' })).toBeFocused();
  await expect(page.locator('#article-preview h1')).toHaveText('Track project progress');
  expect(requests.map(({ path }) => path)).toEqual(['/api/research', '/api/outline', '/api/outline', '/api/generate', '/api/review']);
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
  await page.getByRole('button', { name: 'Generate Blog' }).click();
  await expect(page.locator('#generation-status')).toContainText('The request timed out.');
  await expect(page.getByLabel('Blog topic')).toHaveValue('Keep brief after timeout');
  await (await held.promise).abort();
  await page.getByRole('button', { name: 'Retry research brief' }).click();
  await expect(page.locator('#article-preview h1')).toHaveText('Keep brief after timeout');
});

test('provider retries stay within one stage request', async ({ page }, testInfo) => {
  await openWorkspace(page);
  const requests = generationRequests(page);
  const topic = 'Temporary outage ' + testInfo.project.name + ' ' + testInfo.repeatEachIndex + ' ' + testInfo.retry;
  await fillBrief(page, topic);
  await page.getByRole('button', { name: 'Generate Blog' }).click();
  await expect(page.locator('#generation-status')).toContainText(/rate limit reached.*Retry 1 of 3 in about 3 seconds/);
  await expect(page.locator('#generation-status')).toContainText(/temporarily unavailable.*Retry 2 of 3/);
  await expect(page.locator('#article-preview h1')).toHaveText(topic, { timeout: 10000 });
  expect(requests.map(({ path }) => path)).toEqual(['/api/research', '/api/outline', '/api/generate', '/api/review']);
});

test('review failure preserves the existing article and retries only the review', async ({ page }, testInfo) => {
  await openWorkspace(page);
  const requests = generationRequests(page);
  const topic = 'Retry final review ' + testInfo.project.name + ' ' + testInfo.repeatEachIndex + ' ' + testInfo.retry;
  await fillBrief(page, topic);
  const markdown = await openMarkdown(page);
  const previous = '# Existing article\n\nUnsaved work worth keeping.';
  await markdown.fill(previous);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Generate Blog' }).click();
  await expect(page.locator('#generation-status')).toContainText(/Final review failed.*permission/);
  await expect(page.locator('#review-stage')).toHaveAttribute('data-state', 'failed');
  await expect(page.locator('#article')).toHaveValue(previous);

  await page.getByRole('button', { name: 'Retry final review' }).click();
  await expect(page.locator('#review-stage')).toHaveAttribute('data-state', 'complete');
  expect(requests.map(({ path }) => path)).toEqual(['/api/research', '/api/outline', '/api/generate', '/api/review', '/api/review']);
  expect(requests[4].body).toEqual(requests[3].body);
  await expect(markdown).toHaveValue(/^# Retry final review/);
});

test('an article that still fails after automatic corrections stays out of the final editor', async ({ page }) => {
  await openWorkspace(page);
  await fillBrief(page, 'Review cannot pass');
  await page.getByRole('button', { name: 'Generate Blog' }).click();
  await expect(page.locator('#generation-status')).toContainText('still has unresolved editorial issues');
  await expect(page.locator('#article')).toHaveValue('');
});

test('final review reports the measured length when corrections remain too short', async ({ page }) => {
  await openWorkspace(page);
  await page.getByLabel('Blog topic').fill('Check length feedback');
  await page.getByLabel('Word count', { exact: true }).selectOption('500');
  await page.getByRole('button', { name: 'Generate Blog' }).click();
  await expect(page.locator('#generation-status')).toHaveText(
    /Final review failed\. The revised draft has \d+ words\. The accepted range is 450–550\./,
  );
  await expect(page.getByRole('button', { name: 'Retry final review' })).toBeVisible();
  await expect(page.locator('#article')).toHaveValue('');
});

test('one click keeps the workflow running when the first correction still needs edits', async ({ page }) => {
  await openWorkspace(page);
  const requests = generationRequests(page);
  await fillBrief(page, 'Second correction');
  await page.getByLabel('Word count', { exact: true }).selectOption('2000');
  await page.getByRole('button', { name: 'Generate Blog', exact: true }).click();
  await expect(page.locator('#article-preview')).toContainText('Use examples from the workshop.');
  await expect(page.getByRole('tab', { name: 'Final Blog' })).toBeFocused();
  expect(requests.map(({ path }) => path)).toEqual(['/api/research', '/api/outline', '/api/generate', '/api/review']);
});

test('the measured word count triggers a revision even when the model reports no issues', async ({ page }) => {
  await openWorkspace(page);
  await page.getByLabel('Blog topic').fill('Correct the word count');
  await page.getByLabel('Word count', { exact: true }).selectOption('500');
  await page.getByRole('button', { name: 'Generate Blog' }).click();
  await expect(page.locator('#article-preview')).toContainText('Use examples from the workshop.');
  await expect(page.locator('#article-word-count')).toHaveText(/^5\d{2} \/ 500 words$/);
  await expect(page.locator('#article-length-note')).toBeHidden();
});

test('final review and the editor count words across Markdown hard breaks', async ({ page }) => {
  await openWorkspace(page);
  await fillBrief(page, 'Markdown word count');
  await page.getByLabel('Word count', { exact: true }).selectOption('500');
  await page.getByRole('button', { name: 'Generate Blog', exact: true }).click();
  await expect(page.locator('#article-preview h1')).toHaveText('Markdown word count');
  await expect(page.locator('#article-word-count')).toHaveText('451 / 500 words');
  await expect(page.locator('#article-length-note')).toBeHidden();
});

test('a substantially short long draft gets section additions and opens as a reviewed blog', async ({ page }) => {
  await openWorkspace(page);
  await page.getByLabel('Blog topic').fill('Expand the long article');
  await page.getByLabel('Word count', { exact: true }).selectOption('2000');
  await page.getByRole('button', { name: 'Generate Blog', exact: true }).click();
  await expect(page.locator('#article-preview')).toContainText('Consider an illustrative scenario.');
  await expect(page.locator('#article-preview')).toContainText('Consider a tradeoff.');
  await expect(page.locator('#article-length-note')).toBeHidden();
});

test('final review completes a short academic article after temporary provider outages during expansion', async ({ page }) => {
  await openWorkspace(page);
  await page.getByLabel('Blog topic').fill('Understanding AI in healthcare');
  await page.getByLabel('Target audience').fill('Cardiologists');
  await page.getByLabel('Writing tone').selectOption('Academic');
  await page.getByLabel('Word count', { exact: true }).selectOption('1500');
  await page.getByRole('button', { name: 'Generate Blog' }).click();
  await expect(page.locator('#article-preview')).toContainText('Consider an illustrative scenario.', { timeout: 15000 });
  await expect(page.locator('#article-length-note')).toBeHidden();
});
