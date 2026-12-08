import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

test('hosted acceptance uses two accounts and reopens a project in a second session', {
  skip: process.env.DRAFTFORGE_RUN_CLOUD_LIVE !== '1' && 'Requires a configured staging service and verified accounts.',
  timeout: 575000,
}, async (t) => {
  const env = process.env;
  const base = new URL(env.DRAFTFORGE_CLOUD_URL);
  assert.ok(base.protocol === 'https:' || (base.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(base.hostname)));
  const health = await fetch(new URL('/api/health', base), { redirect: 'error', signal: AbortSignal.timeout(5000) });
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok', environment: 'staging' },
    'The live test target must report staging before any account or project operation.');
  assert.ok(env.DRAFTFORGE_TEST_USER_A && env.DRAFTFORGE_TEST_USER_B &&
    env.DRAFTFORGE_TEST_PASSWORD_A && env.DRAFTFORGE_TEST_PASSWORD_B);
  assert.notEqual(env.DRAFTFORGE_TEST_USER_A, env.DRAFTFORGE_TEST_USER_B);

  function device() {
    const cookies = new Map();
    return async (path, method = 'GET', body) => {
      const response = await fetch(new URL(path, base), {
        method, redirect: 'manual', signal: AbortSignal.timeout(135000),
        headers: { Origin: base.origin, Cookie: [...cookies.values()].join('; '),
          ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      for (const cookie of response.headers.getSetCookie()) {
        const pair = cookie.split(';')[0];
        cookies.set(pair.split('=')[0], pair);
      }
      return response;
    };
  }

  async function json(response, expected = 200) {
    assert.equal(response.status, expected, 'Unexpected status for ' + new URL(response.url).pathname);
    return response.json();
  }

  const signIn = async (call, account) => json(await call('/auth/login', 'POST', {
    email: env['DRAFTFORGE_TEST_USER_' + account], password: env['DRAFTFORGE_TEST_PASSWORD_' + account],
  }));
  const first = device();
  const other = device();
  assert.equal((await first('/api/projects')).status, 401);
  await signIn(first, 'A');
  await signIn(other, 'B');

  const context = { topic: 'Study group feedback ' + randomUUID(), audience: 'University students' };
  const researchMaterial = 'Workshop notes: participants compared written and oral feedback.';
  const { researchBrief } = await json(await first('/api/research', 'POST', { ...context, researchMaterial }));
  const { outline } = await json(await first('/api/outline', 'POST', { ...context, researchBrief }));
  const input = { ...context, researchBrief, outline, tone: 'Informative', wordCount: 500 };
  const { article: draft } = await json(await first('/api/generate', 'POST', input));
  const { article } = await json(await first('/api/review', 'POST', {
    ...input, researchMaterial, markdown: draft.markdown,
  }));
  assert.match(article.markdown, /^# /m);
  const saved = { ...context, researchMaterial, researchBrief, outline, markdown: article.markdown + '\n\nAcceptance edit.',
    tone: 'Informative', wordCount: '500', generatedArticle: true };
  const { project } = await json(await first('/api/projects', 'POST', { project: saved }), 201);
  const second = device();
  t.after(async () => {
    await signIn(second, 'A');
    assert.equal((await second('/api/projects/' + project.id + '?version=' + project.version, 'DELETE')).status, 204);
  });

  assert.ok(!(await json(await other('/api/projects'))).projects.some((entry) => entry.id === project.id));
  assert.equal((await other('/api/projects/' + project.id + '/versions')).status, 404);
  assert.equal((await other('/api/projects/' + project.id, 'PATCH', { project: saved, version: project.version })).status, 404);
  await json(await first('/auth/logout', 'POST'));
  assert.equal((await first('/api/projects')).status, 401);
  await signIn(second, 'A');
  const restored = (await json(await second('/api/projects'))).projects.find((entry) => entry.id === project.id);
  for (const field of Object.keys(saved)) assert.deepEqual(restored[field], saved[field]);
  const word = await second('/api/export/docx', 'POST', { markdown: restored.markdown });
  assert.equal(word.status, 200);
  assert.equal(Buffer.from(await word.arrayBuffer()).subarray(0, 2).toString(), 'PK');
});
