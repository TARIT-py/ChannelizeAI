import { expect, test } from '@playwright/test';
import { openWorkspace } from '../helpers/workspace.js';

test('workspace navigation stays reachable when collapsed and across screen sizes', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 960 });
  await openWorkspace(page);
  await expect(page).toHaveTitle('Writing workspace · ChannelizeAI');
  await expect(page.getByRole('img', { name: 'ChannelizeAI' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to workspace' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'My Drafts' })).toBeVisible();
  await page.getByRole('button', { name: 'Recent Projects' }).click();
  await expect(page.getByRole('heading', { name: 'Recent Projects' })).toBeFocused();
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel('Appearance').selectOption('dark');
  await page.getByRole('button', { name: 'Save Settings' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByLabel('Appearance').selectOption('light');
  await page.getByRole('button', { name: 'Save Settings' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();

  for (const width of [1440, 1024, 850, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByRole('tab', { name: 'Final Blog' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  const menu = page.getByRole('button', { name: 'Menu' });
  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  const drafts = page.getByRole('button', { name: 'My Drafts' });
  await drafts.focus();
  await page.keyboard.press('Escape');
  await expect(drafts).toBeHidden();
  await expect(menu).toBeFocused();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('tab', { name: 'Blog Outline' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Blog Outline' })).toHaveCSS('animation-name', 'none');
  await expect(page.locator('.outline-art')).toBeVisible();
  expect(errors).toEqual([]);
});

test('account form modes fit on mobile and keep their controls', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  for (const [mode, title, field] of [
    ['login', 'Sign in', 'Password'],
    ['register', 'Create an account', 'Password'],
    ['recover', 'Recover your account', 'Email address'],
    ['password', 'Set a new password', 'Password'],
  ]) {
    await page.goto('/account.html?mode=' + mode);
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page).toHaveTitle(`${title} · ChannelizeAI`);
    await expect(page.getByText('ChannelizeAI', { exact: true })).toBeVisible();
    await expect(page.getByLabel(field, { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('cloud version history remains readable and restores through the existing API', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = '00000000-0000-4000-8000-000000000011';
  const createdAt = '2026-11-24T12:00:00Z';
  const previous = { topic: 'Versioned article', markdown: '# Previous version' };
  let project = { ...previous, id, version: 2, updatedAt: createdAt, markdown: '# Current version' };
  await page.route('**/', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace('<html lang="en">', '<html lang="en" data-project-store="cloud">');
    await route.fulfill({ response, body });
  });
  await page.route('**/api/projects', (route) => route.fulfill({ json: { projects: [project] } }));
  await page.route('**/api/projects/' + id + '/versions', (route) => route.fulfill({ json: { versions: [
    { version: 2, created_at: createdAt, document: project },
    { version: 1, created_at: createdAt, document: previous },
  ] } }));
  await page.route('**/api/projects/' + id, (route) => {
    expect(route.request().method()).toBe('PATCH');
    expect(route.request().postDataJSON()).toEqual({ project: previous, version: 2 });
    project = { ...project, ...previous, version: 3 };
    return route.fulfill({ json: { project } });
  });
  await openWorkspace(page);
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('button', { name: 'My Drafts' }).click();
  await page.getByRole('button', { name: 'History Versioned article' }).click();
  const history = page.getByRole('dialog', { name: 'Saved versions' });
  await expect(history.getByText('Current version')).toBeVisible();
  page.once('dialog', (confirmation) => confirmation.accept());
  await history.getByRole('button', { name: 'Restore version 1' }).click();
  await expect(history).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Previous version' })).toBeVisible();
});
