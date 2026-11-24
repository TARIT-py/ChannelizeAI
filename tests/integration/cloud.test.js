import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createCloud } from '../../server/cloud.js';

const owner = '00000000-0000-4000-8000-000000000001';
const otherOwner = '00000000-0000-4000-8000-000000000002';
const project = '00000000-0000-4000-8000-000000000011';

test('production cloud settings require HTTPS and reject privileged keys without disclosing values', () => {
  const env = {
    NODE_ENV: 'production',
    APP_ORIGIN: 'https://draftforge.example.test',
    SUPABASE_URL: 'https://database.example.test',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    SESSION_SECRET: 'ab'.repeat(32),
  };
  const legacyKey = (role) => 'test.' + Buffer.from(JSON.stringify({ role })).toString('base64url') + '.test';
  assert.ok(createCloud(env));
  assert.ok(createCloud({ ...env, SUPABASE_PUBLISHABLE_KEY: legacyKey('anon') }));
  for (const key of ['sb_secret_fixture', legacyKey('service_role'), 'wrong-format']) {
    assert.throws(() => createCloud({ ...env, SUPABASE_PUBLISHABLE_KEY: key }), {
      message: 'SUPABASE_PUBLISHABLE_KEY must be a publishable or legacy anon key.',
    });
  }
  assert.throws(() => createCloud({ ...env, APP_ORIGIN: 'http://127.0.0.1:3000' }), /Use HTTPS origins/);
  assert.throws(() => createCloud({ ...env, SUPABASE_URL: 'malformed-private-input' }), {
    message: 'SUPABASE_URL must be a valid URL.',
  });
});

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

test('cloud HTTP boundary protects the workspace and supports PKCE account flows', async (t) => {
  const openPort = createServer();
  const port = await listen(openPort);
  await new Promise((resolve) => openPort.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  let challenge;
  const emails = new Map([['alice-token', 'alice@example.test'], ['bob-token', 'bob@example.test'], ['recovery-token', 'alice@example.test']]);
  const session = (access_token) => ({ access_token, refresh_token: access_token + '-refresh', expires_in: 3600 });
  let updatedPassword = false;
  const revoked = new Set();

  const provider = createServer(async (request, response) => {
    const url = new URL(request.url, origin);
    const parts = [];
    for await (const part of request) parts.push(part);
    const data = parts.length ? JSON.parse(Buffer.concat(parts)) : {};
    const token = request.headers.authorization?.slice(7);
    const send = (code, json) => {
      response.writeHead(code, { 'Content-Type': 'application/json' });
      response.end(json === undefined ? undefined : JSON.stringify(json));
    };
    if (url.pathname === '/auth/v1/signup' || url.pathname === '/auth/v1/recover') {
      challenge = { value: data.code_challenge, purpose: url.pathname.endsWith('signup') ? 'signup' : 'recover' };
      return send(200, {});
    }
    if (url.pathname === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'password') {
        return send(200, session(data.email.startsWith('bob') ? 'bob-token' : 'alice-token'));
      }
      if (!challenge || data.auth_code !== challenge.purpose ||
          createHash('sha256').update(data.code_verifier).digest('base64url') !== challenge.value) return send(400, {});
      const access = challenge.purpose === 'recover' ? 'recovery-token' : 'alice-token';
      challenge = null;
      return send(200, session(access));
    }
    if (url.pathname === '/auth/v1/user' && emails.has(token)) {
      if (request.method === 'PUT') updatedPassword = token === 'recovery-token' && data.password === 'Updated password 123';
      return send(200, { id: token === 'bob-token' ? otherOwner : owner, email: emails.get(token) });
    }
    if (url.pathname === '/rest/v1/rpc/draftforge_session_active' && emails.has(token)) {
      return send(200, !revoked.has(token));
    }
    if (url.pathname === '/auth/v1/logout') {
      revoked.add(token);
      return send(204);
    }
    if (url.pathname === '/rest/v1/projects' && emails.has(token)) {
      if (token !== 'alice-token') return send(200, []);
      if (request.method === 'PATCH' && url.searchParams.get('version') !== 'eq.1') return send(200, []);
      return send(200, [{ id: project, document: data.document ?? { topic: 'Private Alice draft' },
        version: request.method === 'PATCH' ? 2 : 1, updated_at: '2026-11-22T00:00:00Z' }]);
    }
    send(401, {});
  });
  const providerPort = await listen(provider);
  t.after(() => new Promise((resolve) => provider.close(resolve)));
  const child = spawn(process.execPath, ['server/server.js'], {
    env: { ...process.env, NODE_ENV: 'test', DRAFTFORGE_MODE: 'cloud', DRAFTFORGE_STAGING: '1',
      STAGING_ALLOWED_EMAILS: 'alice@example.test,bob@example.test', PORT: String(port), APP_ORIGIN: origin,
      SUPABASE_URL: 'http://127.0.0.1:' + providerPort, SUPABASE_PUBLISHABLE_KEY: 'local-fixture',
      SESSION_SECRET: randomBytes(32).toString('hex'), GEMINI_API_KEY: '' },
    stdio: 'ignore',
  });
  const exit = once(child, 'close');
  t.after(async () => { child.kill(); await exit; });

  const request = (path, { cookie, body, method, from = origin } = {}) => fetch(origin + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { Origin: from, ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
    signal: AbortSignal.timeout(3000),
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    const health = await request('/api/health').catch(() => null);
    if (health?.ok) break;
    if (attempt === 99) assert.fail('Cloud test server failed to start.');
    await delay(30);
  }

  assert.equal((await request('/')).headers.get('location'), '/account');
  assert.equal((await request('/%69ndex.html')).headers.get('location'), '/');
  assert.equal((await request('/api/projects')).status, 401);
  assert.equal((await request('/api/research', { body: { topic: 'test' } })).status, 401);
  assert.equal((await request('/auth/login', { from: 'https://example.org', body: { email: 'alice@example.test', password: 'example password' } })).status, 403);
  assert.equal((await request('/auth/login', { body: { email: 'not-allowed@example.test', password: 'example password' } })).status, 401);

  const cookies = (response, key) => {
    const cookie = response.headers.getSetCookie().find((line) => line.startsWith(key + '='));
    assert.ok(cookie?.includes('HttpOnly'));
    assert.ok(cookie.includes('SameSite=Lax'));
    return cookie.split(';')[0];
  };
  const register = await request('/auth/register', { body: { email: 'alice@example.test', password: 'example password' } });
  assert.equal(register.status, 200);
  const confirmed = await request('/auth/callback?code=signup', { cookie: cookies(register, 'df-pending') });
  const alice = cookies(confirmed, 'df-session');
  assert.equal(confirmed.headers.get('location'), '/');
  assert.ok(!alice.includes('alice-token'));
  assert.equal((await request('/auth/callback?code=signup', { cookie: cookies(register, 'df-pending') })).headers.get('location'), '/account?error=link');
  assert.match(await (await request('/', { cookie: alice })).text(), /data-project-store="cloud"/);
  assert.equal((await request('/api/projects', { cookie: alice + 'tampered' })).status, 401);
  assert.equal((await (await request('/api/projects', { cookie: alice })).json()).projects[0].topic, 'Private Alice draft');
  const update = { cookie: alice, method: 'PATCH', body: { version: 1, project: { topic: 'Edited draft', markdown: '# Edited' } } };
  assert.equal((await (await request('/api/projects/' + project, update)).json()).project.version, 2);
  update.body.version = 3;
  assert.equal((await request('/api/projects/' + project, update)).status, 409);

  const bobLogin = await request('/auth/login', { body: { email: 'bob@example.test', password: 'example password' } });
  const bob = cookies(bobLogin, 'df-session');
  assert.deepEqual((await (await request('/api/projects', { cookie: bob })).json()).projects, []);
  assert.equal((await request('/api/projects/' + project, { ...update, cookie: bob })).status, 404);

  const recover = await request('/auth/recover', { body: { email: 'alice@example.test' } });
  const callback = await request('/auth/callback?code=recover', { cookie: cookies(recover, 'df-pending') });
  assert.equal(callback.headers.get('location'), '/account?mode=password');
  const resetCookie = cookies(callback, 'df-session');
  assert.equal((await request('/api/projects', { cookie: resetCookie })).status, 401);
  assert.equal((await request('/auth/password', { cookie: resetCookie, body: { password: 'Updated password 123' } })).status, 200);
  assert.equal(updatedPassword, true);
  const logout = await request('/auth/logout', { cookie: alice, method: 'POST' });
  assert.equal((await request('/api/projects', { cookie: alice })).status, 401);
  assert.ok(logout.headers.getSetCookie().some((cookie) => cookie.startsWith('df-session=;')));
});
