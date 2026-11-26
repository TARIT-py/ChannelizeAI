import assert from 'node:assert/strict';
import { createDecipheriv, randomUUID } from 'node:crypto';
import test from 'node:test';

test('hosted logout revokes the original cookie and JWT while independent sessions survive', {
  skip: process.env.DRAFTFORGE_RUN_SESSION_LIVE !== '1' && 'Requires a deployed test instance and two verified accounts.',
  timeout: 90000,
}, async (t) => {
  const env = process.env;
  const app = new URL(env.DRAFTFORGE_CLOUD_URL);
  const supabase = new URL(env.SUPABASE_STAGING_URL);
  assert.ok(app.protocol === 'https:' && supabase.protocol === 'https:', 'HTTPS is required');
  const health = await fetch(new URL('/api/health', app), { redirect: 'error', signal: AbortSignal.timeout(5000) });
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok', environment: 'staging' },
    'The live test target must report staging before any account or project operation.');
  assert.match(env.SUPABASE_STAGING_PROJECT_REF ?? '', /^[a-z0-9]{20}$/);
  assert.match(env.SUPABASE_PRODUCTION_PROJECT_REF ?? '', /^[a-z0-9]{20}$/);
  assert.notEqual(env.SUPABASE_STAGING_PROJECT_REF, env.SUPABASE_PRODUCTION_PROJECT_REF);
  assert.equal(supabase.origin, 'https://' + env.SUPABASE_STAGING_PROJECT_REF + '.supabase.co');
  assert.ok(/^[a-f0-9]{64}$/i.test(env.SESSION_SECRET ?? ''), 'Set the target test instance session secret');
  assert.ok(/^sb_publishable_[A-Za-z0-9_-]+$/.test(env.SUPABASE_STAGING_PUBLISHABLE_KEY ?? ''), 'Use a publishable key');
  assert.ok(env.DRAFTFORGE_TEST_USER_A && env.DRAFTFORGE_TEST_USER_B &&
    env.DRAFTFORGE_TEST_PASSWORD_A && env.DRAFTFORGE_TEST_PASSWORD_B, 'Set both verified test accounts');
  assert.ok(env.DRAFTFORGE_TEST_USER_A.toLowerCase() !== env.DRAFTFORGE_TEST_USER_B.toLowerCase());

  const request = (origin, path, { method = 'GET', headers = {}, body } = {}) => fetch(new URL(path, origin), {
    method, redirect: 'manual', signal: AbortSignal.timeout(10000),
    headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const express = (path, cookie, method, body) => request(app, path, {
    method, body, headers: { Origin: app.origin, ...(cookie ? { Cookie: cookie } : {}) },
  });
  const data = (path, jwt, method, body) => request(supabase, '/rest/v1/' + path, {
    method, body, headers: { apikey: env.SUPABASE_STAGING_PUBLISHABLE_KEY, Authorization: 'Bearer ' + jwt },
  });
  async function login(account) {
    const response = await express('/auth/login', null, 'POST', {
      email: env['DRAFTFORGE_TEST_USER_' + account],
      password: env['DRAFTFORGE_TEST_PASSWORD_' + account],
    });
    assert.equal(response.status, 200, 'login ' + account);
    const prefix = '__Host-df-session=';
    const cookie = response.headers.getSetCookie().find((entry) => entry.startsWith(prefix))?.split(';')[0];
    assert.ok(cookie, 'Expected the production session cookie');
    // Read the exact JWT used by Express, in memory, using the test instance secret.
    const bytes = Buffer.from(cookie.slice(prefix.length), 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(env.SESSION_SECRET, 'hex'), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from('session'));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const { access } = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]));
    const { exp, session_id: sessionId } = JSON.parse(Buffer.from(access.split('.')[1], 'base64url'));
    const accessExpires = exp * 1000;
    assert.ok(accessExpires > Date.now() + 60000, 'JWT must remain unexpired during replay');
    assert.ok(sessionId, 'Expected a session ID in the original access JWT');
    return { cookie, access, accessExpires, sessionId };
  }
  async function read(path, jwt, expectedRows) {
    const response = await data(path, jwt);
    if (expectedRows === 0 && [401, 403].includes(response.status)) return;
    assert.equal(response.status, 200, 'Data API read');
    assert.equal((await response.json()).length, expectedRows);
  }

  const alice = await login('A');
  const aliceOther = await login('A');
  const bob = await login('B');
  assert.equal(new Set([alice.sessionId, aliceOther.sessionId, bob.sessionId]).size, 3);
  async function createProject(session, cleanupSession = session) {
    const response = await express('/api/projects', session.cookie, 'POST', {
      project: { topic: 'Session security ' + randomUUID(), markdown: '# Session test' },
    });
    assert.equal(response.status, 201);
    const { project } = await response.json();
    t.after(async () => {
      const cleanup = await express('/api/projects/' + project.id + '?version=' + project.version, cleanupSession.cookie, 'DELETE');
      assert.equal(cleanup.status, 204, 'Remove the temporary project');
    });
    return project.id;
  }

  const a = await createProject(alice, aliceOther);
  const b = await createProject(bob);
  const project = (id) => 'projects?select=id&id=eq.' + id;
  const versions = (id) => 'project_versions?select=version&project_id=eq.' + id;
  assert.equal((await express('/api/projects/' + a + '/versions', alice.cookie)).status, 200);
  assert.equal((await express('/api/projects/' + b + '/versions', bob.cookie)).status, 200);
  await read(project(a), alice.access, 1);
  await read(versions(a), alice.access, 1);
  await read(project(b), bob.access, 1);
  await read(versions(b), bob.access, 1);
  await read(project(b), alice.access, 0);
  await read(versions(b), alice.access, 0);
  assert.equal((await express('/api/projects/' + b + '/versions', alice.cookie)).status, 404);

  assert.equal((await express('/auth/logout', alice.cookie, 'POST')).status, 200);
  assert.equal((await express('/api/projects', alice.cookie)).status, 401);
  assert.equal((await express('/api/projects/' + a + '/versions', alice.cookie)).status, 401);
  assert.equal((await express('/api/projects/' + b + '/versions', alice.cookie)).status, 401);
  assert.ok(alice.accessExpires > Date.now(), 'Revocation must be verified before JWT expiration');
  const active = await data('rpc/draftforge_session_active', alice.access, 'POST', {});
  if (![401, 403].includes(active.status)) {
    assert.equal(active.status, 200);
    assert.equal(await active.json(), false);
  }
  await read(project(a), alice.access, 0);
  await read(versions(a), alice.access, 0);
  await read(project(b), alice.access, 0);
  await read(versions(b), alice.access, 0);
  const reserve = await data('rpc/reserve_generation', alice.access, 'POST', { request_id: randomUUID(), stage_name: 'research' });
  assert.ok([401, 403].includes(reserve.status), 'Revoked JWT cannot reserve generation');

  assert.equal((await express('/api/projects/' + a + '/versions', aliceOther.cookie)).status, 200);
  assert.equal((await express('/api/projects/' + b + '/versions', bob.cookie)).status, 200);
  await read(project(a), aliceOther.access, 1);
  await read(project(b), bob.access, 1);
  await read(versions(b), bob.access, 1);
});
