import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createCloud } from '../../server/cloud.js';

const owner = '00000000-0000-4000-8000-000000000001';
const otherOwner = '00000000-0000-4000-8000-000000000002';
const project = '00000000-0000-4000-8000-000000000011';
const bobProject = '00000000-0000-4000-8000-000000000012';
const refs = {
  SUPABASE_STAGING_PROJECT_REF: 's'.repeat(20),
  SUPABASE_PRODUCTION_PROJECT_REF: 'p'.repeat(20),
};
const productionUrl = 'https://' + refs.SUPABASE_PRODUCTION_PROJECT_REF + '.supabase.co';
const railwayEnv = {
  ...refs,
  RAILWAY_ENVIRONMENT_ID: 'fixture',
  RAILWAY_PUBLIC_DOMAIN: 'channelizeai.up.railway.app',
  SUPABASE_PRODUCTION_URL: productionUrl,
  SUPABASE_PRODUCTION_PUBLISHABLE_KEY: 'sb_publishable_fixture',
  SESSION_SECRET: 'ab'.repeat(32),
  GEMINI_API_KEY: 'fixture-only-key',
};

test('production cloud settings require HTTPS and reject privileged keys without disclosing values', () => {
  const env = {
    ...refs,
    NODE_ENV: 'production',
    APP_ORIGIN: 'https://channelizeai.example.test',
    SUPABASE_PRODUCTION_URL: productionUrl,
    SUPABASE_PRODUCTION_PUBLISHABLE_KEY: 'sb_publishable_test',
    SESSION_SECRET: 'ab'.repeat(32),
  };
  const legacyKey = (role) => 'test.' + Buffer.from(JSON.stringify({ role, ref: refs.SUPABASE_PRODUCTION_PROJECT_REF })).toString('base64url') + '.test';
  assert.ok(createCloud(env));
  assert.ok(createCloud({ ...env, SUPABASE_PRODUCTION_PUBLISHABLE_KEY: legacyKey('anon') }));
  for (const key of ['sb_secret_fixture', legacyKey('service_role'), 'wrong-format']) {
    assert.throws(() => createCloud({ ...env, SUPABASE_PRODUCTION_PUBLISHABLE_KEY: key }), {
      message: 'SUPABASE_PRODUCTION_PUBLISHABLE_KEY must be a publishable or legacy anon key for the selected project.',
    });
  }
  assert.throws(() => createCloud({ ...env, APP_ORIGIN: 'http://127.0.0.1:3000' }), /APP_ORIGIN must use HTTPS/);
  assert.throws(() => createCloud({ ...env, SUPABASE_PRODUCTION_URL: 'malformed-private-input' }), {
    message: 'SUPABASE_PRODUCTION_URL must be a valid URL.',
  });
});

test('Railway configuration validates each origin and falls back only for an absent app origin', () => {
  const env = {
    ...refs,
    RAILWAY_ENVIRONMENT_ID: 'fixture',
    RAILWAY_PUBLIC_DOMAIN: 'channelizeai.up.railway.app',
    SUPABASE_PRODUCTION_URL: '  ' + productionUrl + '///  ',
    SUPABASE_PRODUCTION_PUBLISHABLE_KEY: 'sb_publishable_fixture',
    SESSION_SECRET: 'ab'.repeat(32),
  };
  const fallback = createCloud(env);
  const canonical = createCloud({ ...env, APP_ORIGIN: '  https://channelizeai.up.railway.app///  ' });
  for (const cloud of [fallback, canonical]) {
    const request = { method: 'POST', get: () => 'https://channelizeai.up.railway.app' };
    assert.equal(cloud.sameOrigin(request, null, () => 'accepted'), 'accepted');
  }

  const invalidSettings = [
    [{ APP_ORIGIN: '' }, /APP_ORIGIN is required/],
    [{ APP_ORIGIN: 'https://other.up.railway.app' }, /APP_ORIGIN must match RAILWAY_PUBLIC_DOMAIN/],
    [{ APP_ORIGIN: 'not-a-url' }, /APP_ORIGIN must be a valid URL/],
    [{ APP_ORIGIN: 'http://localhost:3000' }, /APP_ORIGIN must use HTTPS/],
    [{ APP_ORIGIN: 'https://channelizeai.up.railway.app/account' }, /APP_ORIGIN must be an HTTP/],
    [{ APP_ORIGIN: 'https://channelizeai.up.railway.app/?' }, /APP_ORIGIN must be an HTTP/],
    [{ APP_ORIGIN: 'https://user:password@channelizeai.up.railway.app' }, /APP_ORIGIN must be an HTTP/],
    [{ RAILWAY_PUBLIC_DOMAIN: 'channelizeai.up.railway.app/path' }, /RAILWAY_PUBLIC_DOMAIN must be a hostname/],
    [{ RAILWAY_PUBLIC_DOMAIN: '-channelizeai.up.railway.app' }, /RAILWAY_PUBLIC_DOMAIN must be a hostname/],
    [{ RAILWAY_PUBLIC_DOMAIN: '127.0.0.1' }, /RAILWAY_PUBLIC_DOMAIN must be a hostname/],
    [{ SUPABASE_PRODUCTION_URL: undefined }, /SUPABASE_PRODUCTION_URL is required/],
    [{ SUPABASE_PRODUCTION_URL: 'https://supabase.com/dashboard/project/fixture' }, /SUPABASE_PRODUCTION_URL must be the Project URL/],
    [{ SUPABASE_PRODUCTION_URL: 'https://supabase.com/' }, /SUPABASE_PRODUCTION_URL must be the Project URL/],
    [{ SUPABASE_PRODUCTION_URL: 'http://127.0.0.1:54321' }, /SUPABASE_PRODUCTION_URL must use HTTPS/],
    [{ SUPABASE_PRODUCTION_PUBLISHABLE_KEY: undefined }, /SUPABASE_PRODUCTION_PUBLISHABLE_KEY is required/],
    [{ SESSION_SECRET: undefined }, /SESSION_SECRET must be exactly 64 hexadecimal/],
    [{ SESSION_SECRET: env.SESSION_SECRET + '\n' }, /SESSION_SECRET must be exactly 64 hexadecimal/],
    [{ SESSION_SECRET: 'z'.repeat(64) }, /SESSION_SECRET must be exactly 64 hexadecimal/],
  ];
  for (const [settings, error] of invalidSettings) {
    assert.throws(() => createCloud({ ...env, ...settings }), error);
  }
});

test('Supabase targets reject cross-environment URLs, legacy keys and fallback credentials', () => {
  const stagingUrl = 'https://' + refs.SUPABASE_STAGING_PROJECT_REF + '.supabase.co';
  const local = { ...refs, DRAFTFORGE_MODE: 'cloud', APP_ORIGIN: 'http://127.0.0.1:3000',
    SESSION_SECRET: railwayEnv.SESSION_SECRET, SUPABASE_STAGING_URL: stagingUrl,
    SUPABASE_STAGING_PUBLISHABLE_KEY: 'sb_publishable_staging' };
  assert.ok(createCloud(local));
  assert.throws(() => createCloud({ ...local, SUPABASE_STAGING_URL: productionUrl }), /STAGING_URL must match/);
  assert.throws(() => createCloud({ ...railwayEnv, SUPABASE_PRODUCTION_URL: stagingUrl }), /PRODUCTION_URL must match/);
  assert.throws(() => createCloud({ ...railwayEnv, SUPABASE_PRODUCTION_PUBLISHABLE_KEY: undefined,
    SUPABASE_STAGING_PUBLISHABLE_KEY: local.SUPABASE_STAGING_PUBLISHABLE_KEY }), /PRODUCTION_PUBLISHABLE_KEY is required/);
  assert.throws(() => createCloud({ ...local, SUPABASE_STAGING_URL: undefined,
    SUPABASE_PRODUCTION_URL: productionUrl }), /STAGING_URL is required/);
  assert.throws(() => createCloud({ ...railwayEnv, DRAFTFORGE_STAGING: '1' }), /cannot be enabled on Railway/);
  assert.throws(() => createCloud({ ...local, SUPABASE_PRODUCTION_PROJECT_REF: refs.SUPABASE_STAGING_PROJECT_REF }), /must differ/);
  const stagingKey = 'test.' + Buffer.from(JSON.stringify({ role: 'anon', ref: refs.SUPABASE_STAGING_PROJECT_REF })).toString('base64url') + '.test';
  assert.throws(() => createCloud({ ...railwayEnv, SUPABASE_PRODUCTION_PUBLISHABLE_KEY: stagingKey }), /selected project/);
});

test('hosted environments send only the selected URL and key when both sets are present', async (t) => {
  const stagingUrl = 'https://' + refs.SUPABASE_STAGING_PROJECT_REF + '.supabase.co';
  const stagingKey = 'sb_publishable_staging';
  const env = { ...railwayEnv, NODE_ENV: 'production', SUPABASE_STAGING_URL: stagingUrl,
    SUPABASE_STAGING_PUBLISHABLE_KEY: stagingKey, STAGING_ALLOWED_EMAILS: 'fixture@example.test' };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    requests.push([url.origin, headers.apikey]);
    return Response.json({});
  });
  assert.ok(createCloud({ ...env, SUPABASE_STAGING_PROJECT_REF: undefined }));
  assert.ok(createCloud({ ...env, SUPABASE_PRODUCTION_PROJECT_REF: undefined,
    DRAFTFORGE_STAGING: '1', RAILWAY_ENVIRONMENT_NAME: 'staging' }));
  const production = createCloud({ ...env, DRAFTFORGE_STAGING: '0' });
  const staging = createCloud({ ...env, DRAFTFORGE_STAGING: '1', RAILWAY_ENVIRONMENT_NAME: 'staging' });
  for (const flag of [undefined, '0', 'true']) {
    assert.throws(() => createCloud({ ...env, RAILWAY_ENVIRONMENT_NAME: 'staging', DRAFTFORGE_STAGING: flag }),
      /DRAFTFORGE_STAGING must be/);
  }
  await production.provider('/auth/v1/settings');
  await staging.provider('/auth/v1/settings');
  assert.deepEqual(requests, [[productionUrl, env.SUPABASE_PRODUCTION_PUBLISHABLE_KEY], [stagingUrl, stagingKey]]);
  assert.throws(() => createCloud({ ...env, DRAFTFORGE_STAGING: '1', RAILWAY_ENVIRONMENT_NAME: 'staging',
    STAGING_ALLOWED_EMAILS: '' }), /STAGING_ALLOWED_EMAILS/);
  assert.ok(createCloud({ NODE_ENV: 'test', DRAFTFORGE_MODE: 'cloud', APP_ORIGIN: 'http://127.0.0.1:3000',
    SESSION_SECRET: env.SESSION_SECRET, SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture' }));
});

test('Railway startup rejects invalid project URLs, missing ports and missing provider settings', () => {
  const dashboard = 'https://supabase.com/dashboard/project/private-fixture';
  const settings = [
    [{ PORT: '4318', SUPABASE_PRODUCTION_URL: dashboard }, /SUPABASE_PRODUCTION_URL must be the Project URL/],
    [{}, /Railway requires an assigned PORT/],
    [{ PORT: '3499', GEMINI_API_KEY: '' }, /Hosted mode requires GEMINI_API_KEY/],
  ];
  for (const [overrides, message] of settings) {
    const child = spawnSync(process.execPath, ['server/server.js'], {
      env: { ...railwayEnv, ...overrides }, encoding: 'utf8', timeout: 5000,
    });
    if (child.error) throw child.error;
    assert.equal(child.status, 1);
    assert.doesNotMatch(child.stdout, /listening on/);
    assert.match(child.stderr, message);
    assert.ok(!child.stderr.includes(dashboard));
  }
});

test('Railway starts on the assigned port and serves public liveness', { timeout: 10000 }, async () => {
  const openPort = createServer();
  const port = await listen(openPort);
  await new Promise((resolve) => openPort.close(resolve));

  const child = spawn(process.execPath, ['server/server.js'], {
    env: { ...railwayEnv, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exit = once(child, 'exit');
  try {
    const [output] = await Promise.race([
      once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) }),
      exit.then(([code]) => assert.fail('Server exited with code ' + code + ': ' + stderr)),
    ]);
    assert.match(output.toString(), new RegExp('ChannelizeAI listening on 0[.]0[.]0[.]0:' + port));
    const url = 'http://127.0.0.1:' + port;
    const response = await fetch(url + '/api/health', { signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { status: 'ok', environment: 'production' });
    assert.equal((await fetch(url + '/api/projects', { signal: AbortSignal.timeout(3000) })).status, 401);
    const home = await fetch(url + '/', { redirect: 'manual', signal: AbortSignal.timeout(3000) });
    assert.equal(home.status, 303);
    assert.equal(home.headers.get('location'), '/account');
    child.kill('SIGTERM');
    assert.deepEqual(await once(child, 'exit', { signal: AbortSignal.timeout(2500) }), [0, null]);
    await assert.rejects(() => fetch(url + '/api/health', { signal: AbortSignal.timeout(1000) }));
  } finally {
    child.kill();
    await exit;
  }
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
  let passwordUpdates = 0;
  let rejectLogout = false;
  const revoked = new Set();
  const timestamp = '2026-11-22T00:00:00Z';
  const records = new Map();
  const histories = new Map();
  function record(row) {
    records.set(row.id, row);
    const versions = histories.get(row.id) ?? [];
    histories.set(row.id, [{ version: row.version, document: row.document, created_at: timestamp }, ...versions]);
  }
  record({ id: project, owner: owner, document: { topic: 'Private Alice draft' }, version: 1 });
  record({ id: bobProject, owner: otherOwner, document: { topic: 'Private Bob draft' }, version: 1 });

  let ready = true;
  let disconnect = false;
  const reservations = new Set();
  const reservedStages = [];
  const releases = [];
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
    if (url.pathname === '/auth/v1/settings') {
      if (disconnect) return request.socket.destroy();
      return send(ready ? 200 : 503, {});
    }
    if (url.pathname === '/auth/v1/signup' || url.pathname === '/auth/v1/recover') {
      assert.equal(url.searchParams.get('redirect_to'), origin + '/auth/callback');
      challenge = { value: data.code_challenge, purpose: url.pathname.endsWith('signup') ? 'signup' : 'recover' };
      return send(200, {});
    }
    if (url.pathname === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'password') {
        if (data.password !== 'example password') return send(400, { code: 'invalid_credentials' });
        const token = randomUUID();
        emails.set(token, data.email);
        return send(200, session(token));
      }
      if (!challenge || data.auth_code !== challenge.purpose ||
          createHash('sha256').update(data.code_verifier).digest('base64url') !== challenge.value) return send(400, {});
      const access = challenge.purpose === 'recover' ? 'recovery-token' : 'alice-token';
      challenge = null;
      return send(200, session(access));
    }
    if (url.pathname === '/auth/v1/user' && emails.has(token)) {
      if (request.method === 'PUT') {
        passwordUpdates++;
        updatedPassword = token === 'recovery-token' && data.password === 'Updated password 123';
      }
      return send(200, { id: emails.get(token) === 'bob@example.test' ? otherOwner : owner, email: emails.get(token) });
    }
    if (url.pathname === '/rest/v1/rpc/draftforge_session_active' && emails.has(token)) {
      return send(200, !revoked.has(token));
    }
    if (url.pathname === '/rest/v1/rpc/reserve_generation' && emails.has(token) && !revoked.has(token)) {
      reservations.add(data.request_id);
      reservedStages.push(data.stage_name);
      return send(200, 'allowed');
    }
    if (url.pathname === '/rest/v1/rpc/finish_generation' && emails.has(token) && !revoked.has(token)) {
      if (reservations.delete(data.request_id)) releases.push(data.succeeded);
      return send(204);
    }
    if (url.pathname === '/auth/v1/logout') {
      assert.equal(url.searchParams.get('scope'), token === 'recovery-token' ? 'global' : 'local');
      if (rejectLogout) return send(401, {});
      revoked.add(token);
      return send(204);
    }
    if (emails.has(token) && !revoked.has(token)) {
      const account = emails.get(token) === 'bob@example.test' ? otherOwner : owner;
      if (url.pathname === '/rest/v1/projects') {
        const id = url.searchParams.get('id')?.slice(3);
        const row = records.get(id);
        if (request.method === 'POST') {
          assert.equal(data.owner_id, undefined);
          const created = { id: randomUUID(), owner: account, document: data.document,
            version: 1, created_at: timestamp, updated_at: timestamp };
          record(created);
          return send(201, [created]);
        }
        if (request.method === 'GET') {
          return send(200, [...records.values()].filter((item) => item.owner === account && (!id || item.id === id)));
        }
        if (row?.owner !== account || url.searchParams.get('version') !== 'eq.' + row.version) return send(200, []);
        if (request.method === 'DELETE') {
          records.delete(id);
          histories.delete(id);
          return send(200, [{ id }]);
        }
        if (request.method === 'PATCH') {
          const updated = { ...row, document: data.document, version: row.version + 1 };
          record(updated);
          return send(200, [updated]);
        }
      }
      if (url.pathname === '/rest/v1/project_versions') {
        const id = url.searchParams.get('project_id')?.slice(3);
        return send(200, records.get(id)?.owner === account ? histories.get(id) : []);
      }
    }
    send(401, {});
  });
  const providerPort = await listen(provider);
  t.after(() => new Promise((resolve) => provider.close(resolve)));
  const child = spawn(process.execPath, ['server/server.js'], {
    env: { NODE_ENV: 'test', DRAFTFORGE_MODE: 'cloud', DRAFTFORGE_STAGING: '1',
      STAGING_ALLOWED_EMAILS: 'alice@example.test,bob@example.test', PORT: String(port), APP_ORIGIN: origin,
      ...refs, SUPABASE_STAGING_URL: 'http://127.0.0.1:' + providerPort, SUPABASE_STAGING_PUBLISHABLE_KEY: 'sb_publishable_fixture',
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

  const available = await request('/api/ready');
  assert.equal(available.status, 200);
  assert.deepEqual(await available.json(), { status: 'ready', supabase: 'available' });
  ready = false;
  const unavailable = await request('/api/ready');
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { status: 'unavailable', supabase: 'unavailable' });
  disconnect = true;
  assert.equal((await request('/api/ready')).status, 503);
  disconnect = false;
  const health = await request('/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok', environment: 'staging' });
  ready = true;

  assert.equal((await request('/')).headers.get('location'), '/account');
  assert.equal((await request('/%69ndex.html')).headers.get('location'), '/');
  assert.equal((await request('/api/projects')).status, 401);
  for (const path of ['/api/projects/' + project + '/versions', '/auth/session']) {
    assert.equal((await request(path)).status, 401);
  }
  const preflight = await request('/api/projects', { method: 'OPTIONS', from: 'https://example.org' });
  assert.equal(preflight.headers.get('access-control-allow-origin'), null);
  assert.equal((await request('/api/research', { body: { topic: 'test' } })).status, 401);
  assert.equal((await request('/auth/login', { from: 'https://example.org', body: { email: 'alice@example.test', password: 'example password' } })).status, 403);
  assert.equal((await request('/auth/login', { body: { email: 'not-allowed@example.test', password: 'example password' } })).status, 401);
  const invalidLogin = await request('/auth/login', { body: { email: 'alice@example.test', password: 'wrong password' } });
  assert.equal(invalidLogin.status, 401);
  assert.match((await invalidLogin.json()).error, /Check your credentials/);
  assert.equal(invalidLogin.headers.getSetCookie().length, 0);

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
  const failedGeneration = await request('/api/research', { cookie: alice, body: { topic: 'Fixture research' } });
  assert.equal(failedGeneration.status, 503);
  assert.equal(reservations.size, 0);
  assert.deepEqual(releases, [false]);
  const failedReview = await request('/api/review', { cookie: alice, body: {
    topic: 'Fixture review', tone: 'Professional', wordCount: 500,
    researchBrief: {
      overview: 'Research overview', suppliedFindings: [], keyConcepts: [], arguments: [],
      supportingInformation: [], researchGaps: [], suggestedSources: [],
    },
    outline: {
      title: 'Title', introduction: 'Introduction', conclusion: 'Conclusion',
      sections: ['Background', 'Guidance'].map((heading) => ({ heading, keyPoints: ['Example'], subheadings: [] })),
    },
    markdown: '# Title\n\n## Background\n\nExample\n\n## Guidance\n\nConclusion',
  } });
  assert.equal(failedReview.status, 503);
  assert.equal((await failedReview.json()).code, 'GEMINI_NOT_CONFIGURED');
  assert.deepEqual(reservedStages, ['research', 'generate']);
  assert.equal(reservations.size, 0);
  assert.deepEqual(releases, [false, false]);
  const update = { cookie: alice, method: 'PATCH', body: { version: 1, project: { topic: 'Edited draft', markdown: '# Edited' } } };
  assert.equal((await (await request('/api/projects/' + project, update)).json()).project.version, 2);
  update.body.version = 3;
  assert.equal((await request('/api/projects/' + project, update)).status, 409);

  const bobLogin = await request('/auth/login', { body: { email: 'bob@example.test', password: 'example password' } });
  const bob = cookies(bobLogin, 'df-session');
  assert.equal((await (await request('/api/projects', { cookie: bob })).json()).projects[0].id, bobProject);
  assert.equal((await request('/api/projects/' + project, { ...update, cookie: bob })).status, 404);
  assert.equal((await request('/api/projects/' + bobProject + '/versions', { cookie: alice })).status, 404);

  const recover = await request('/auth/recover', { body: { email: 'alice@example.test' } });
  const callback = await request('/auth/callback?code=recover', { cookie: cookies(recover, 'df-pending') });
  assert.equal(callback.headers.get('location'), '/account?mode=password');
  const resetCookie = cookies(callback, 'df-session');
  assert.equal((await request('/api/projects', { cookie: resetCookie })).status, 401);
  rejectLogout = true;
  const incompleteReset = await request('/auth/password', {
    cookie: resetCookie, body: { password: 'Updated password 123' },
  });
  assert.equal(incompleteReset.status, 503);
  assert.equal((await incompleteReset.json()).code, 'PASSWORD_SESSION_REVOCATION_FAILED');
  const pendingRevocation = cookies(incompleteReset, 'df-session');
  assert.equal((await request('/api/projects', { cookie: pendingRevocation })).status, 401);
  rejectLogout = false;
  assert.equal((await request('/auth/password', { cookie: pendingRevocation, body: { password: 'Updated password 123' } })).status, 200);
  assert.equal(passwordUpdates, 1);
  assert.equal(updatedPassword, true);
  rejectLogout = true;
  const failedLogout = await request('/auth/logout', { cookie: alice, method: 'POST' });
  assert.equal(failedLogout.status, 503);
  assert.equal((await request('/auth/session', { cookie: alice })).status, 200);
  rejectLogout = false;
  const logout = await request('/auth/logout', { cookie: alice, method: 'POST' });
  assert.equal(logout.status, 200);
  assert.equal((await request('/api/projects', { cookie: alice })).status, 401);
  assert.equal((await request('/api/projects/' + bobProject + '/versions', { cookie: alice })).status, 401);
  assert.equal((await request('/auth/session', { cookie: bob })).status, 200);
  assert.equal((await (await request('/api/projects', { cookie: bob })).json()).projects[0].id, bobProject);
  assert.equal((await request('/api/projects/' + bobProject + '/versions', { cookie: bob })).status, 200);
  assert.ok(logout.headers.getSetCookie().some((cookie) => cookie.startsWith('df-session=;')));

  const login = () => request('/auth/login', { body: { email: 'alice@example.test', password: 'example password' } });
  const draftSession = cookies(await login(), 'df-session');
  async function saveNew(topic, markdown) {
    const response = await request('/api/projects', { cookie: draftSession, body: { project: { topic, markdown } } });
    assert.equal(response.status, 201);
    return (await response.json()).project;
  }
  const [first, second, third] = await Promise.all([
    saveNew('First', '# First'), saveNew('Second', '# Second'), saveNew('Third', '# Third'),
  ]);
  assert.equal(new Set([first.id, second.id, third.id]).size, 3);
  assert.equal(first.createdAt, timestamp);
  assert.equal(first.modifiedAt, timestamp);

  const edit = await request('/api/projects/' + first.id, {
    cookie: draftSession, method: 'PATCH', body: { version: 1, project: { ...first, markdown: '# Revised' } },
  });
  assert.equal(edit.status, 200);
  const revised = (await edit.json()).project;
  assert.equal(revised.id, first.id);
  assert.equal(revised.version, 2);
  const copy = await saveNew('First copy', '# Revised');
  assert.notEqual(copy.id, first.id);
  assert.equal(copy.version, 1);
  assert.equal((await request('/api/projects/' + first.id + '/versions', { cookie: bob })).status, 404);
  assert.equal((await request('/api/projects/' + first.id + '?version=2', { cookie: bob, method: 'DELETE' })).status, 404);
  assert.equal((await request('/api/projects/' + second.id + '?version=1', { cookie: draftSession, method: 'DELETE' })).status, 204);
  assert.equal((await request('/auth/logout', { cookie: draftSession, method: 'POST' })).status, 200);

  const reopenedSession = cookies(await login(), 'df-session');
  const { projects } = await (await request('/api/projects', { cookie: reopenedSession })).json();
  assert.deepEqual(new Map(projects.filter((item) => item.id !== project).map((item) => [item.id, item])),
    new Map([revised, third, copy].map((item) => [item.id, item])));
  const { versions } = await (await request('/api/projects/' + first.id + '/versions', { cookie: reopenedSession })).json();
  assert.deepEqual(versions.map((entry) => entry.document.markdown), ['# Revised', '# First']);

});
