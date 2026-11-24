import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { GatewayError } from './validation.js';

const digest = (value) => createHash('sha256').update(value).digest();
const invalid = () => new GatewayError(400, 'BAD_AUTH_INPUT', 'Check the email address and password.');
const unauthorized = () => new GatewayError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');

function parseConfiguredUrl(value, name) {
  try {
    return new URL(value);
  } catch {
    throw new Error(name + ' must be a valid URL.');
  }
}

function legacyKeyRole(key) {
  if (key.split('.').length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString())?.role;
  } catch {
    return null;
  }
}

export function createCloud(env) {
  const enabled = env.DRAFTFORGE_MODE === 'cloud' || env.NODE_ENV === 'production';
  if (!enabled) return null;
  const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SESSION_SECRET, APP_ORIGIN } = env;
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY || !APP_ORIGIN ||
      !SESSION_SECRET || !/^[a-f0-9]{64}$/i.test(SESSION_SECRET)) {
    throw new Error('Cloud mode needs SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, APP_ORIGIN and a 32-byte hex SESSION_SECRET.');
  }
  const keyRole = legacyKeyRole(SUPABASE_PUBLISHABLE_KEY);
  if (SUPABASE_PUBLISHABLE_KEY.startsWith('sb_secret_') || keyRole === 'service_role' ||
      (env.NODE_ENV === 'production' && !/^sb_publishable_[A-Za-z0-9_-]+$/.test(SUPABASE_PUBLISHABLE_KEY) && keyRole !== 'anon')) {
    throw new Error('SUPABASE_PUBLISHABLE_KEY must be a publishable or legacy anon key.');
  }
  const url = parseConfiguredUrl(SUPABASE_URL, 'SUPABASE_URL');
  const origin = parseConfiguredUrl(APP_ORIGIN, 'APP_ORIGIN');
  const secure = origin.protocol === 'https:';
  if (url.pathname !== '/' || origin.pathname !== '/' || url.search || origin.search ||
      url.hash || origin.hash || url.username || url.password || origin.username || origin.password ||
      ![url, origin].every((address) => address.protocol === 'https:' ||
        (address.protocol === 'http:' && env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(address.hostname)))) {
    throw new Error('Use HTTPS origins for cloud mode. Local HTTP origins are supported outside production.');
  }

  const staging = env.DRAFTFORGE_STAGING === '1';
  const allowlist = new Set((env.STAGING_ALLOWED_EMAILS ?? '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean));
  if (staging && allowlist.size === 0) throw new Error('Restricted staging requires STAGING_ALLOWED_EMAILS.');
  const allowed = (email) => !staging || (typeof email === 'string' && allowlist.has(email.toLowerCase()));

  const secret = Buffer.from(SESSION_SECRET, 'hex');
  const cookieName = (name) => (secure ? '__Host-' : '') + 'df-' + name;
  const cookieOptions = { secure, httpOnly: true, sameSite: 'lax', path: '/' };

  function setCookie(response, name, data, maxAge) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', secret, iv);
    cipher.setAAD(Buffer.from(name));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
    const value = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
    if (value.length > 3800) throw new GatewayError(503, 'SESSION_TOO_LARGE', 'Sign-in is temporarily unavailable.');
    response.cookie(cookieName(name), value, { ...cookieOptions, maxAge });
  }

  function readCookie(request, name) {
    const prefix = cookieName(name) + '=';
    const value = request.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
    if (!value || value.length > 3900) return null;
    try {
      const bytes = Buffer.from(value.slice(prefix.length), 'base64url');
      const cipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(name));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
    } catch {
      return null;
    }
  }

  function clear(response, name) {
    response.clearCookie(cookieName(name), cookieOptions);
  }

  async function provider(path, { token, method = 'GET', body, headers = {} } = {}) {
    try {
      const result = await fetch(new URL(path, url), {
        method,
        headers: { ...headers, apikey: SUPABASE_PUBLISHABLE_KEY,
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      });
      const data = await result.text();
      return { status: result.status, ok: result.ok, data: data ? JSON.parse(data) : null };
    } catch {
      throw new GatewayError(503, 'CLOUD_UNAVAILABLE', 'Account and project services are temporarily unavailable.');
    }
  }

  function session(response, data, recovery = false, expires = Date.now() + 7 * 86400000) {
    if (typeof data?.access_token !== 'string' || typeof data.refresh_token !== 'string') throw unauthorized();
    const state = { access: data.access_token, refresh: data.refresh_token,
      accessExpires: Date.now() + (Number(data.expires_in) || 3600) * 1000, expires, recovery };
    setCookie(response, 'session', state, Math.max(0, expires - Date.now()));
    return state;
  }

  const refreshes = new Map();
  async function authorize(request, response, recovery = false) {
    let state = readCookie(request, 'session');
    if (!state || state.expires <= Date.now() || state.recovery !== recovery) throw unauthorized();
    if (state.accessExpires <= Date.now() + 15000) {
      const id = digest(state.refresh).toString('hex');
      if (!refreshes.has(id)) {
        const work = provider('/auth/v1/token?grant_type=refresh_token', {
          method: 'POST', body: { refresh_token: state.refresh },
        });
        refreshes.set(id, work);
        const expire = () => setTimeout(() => refreshes.delete(id), 5000).unref();
        work.then(expire, expire);
      }
      const result = await refreshes.get(id);
      if (!result.ok) {
        if (result.status >= 500 || result.status === 429) throw new GatewayError(503, 'CLOUD_UNAVAILABLE', 'Could not refresh the session. Try again.');
        clear(response, 'session');
        throw unauthorized();
      }
      state = session(response, result.data, recovery, state.expires);
    }

    const user = await provider('/auth/v1/user', { token: state.access });
    if (!user.ok || !user.data?.id) {
      if (user.status >= 500 || user.status === 429) throw new GatewayError(503, 'CLOUD_UNAVAILABLE', 'Could not verify the session. Try again.');
      clear(response, 'session');
      throw unauthorized();
    }
    if (!allowed(user.data.email)) {
      clear(response, 'session');
      throw unauthorized();
    }
    const active = await provider('/rest/v1/rpc/draftforge_session_active', {
      method: 'POST', token: state.access, body: {},
    });
    if (!active.ok || typeof active.data !== 'boolean') {
      throw new GatewayError(503, 'SESSION_CHECK_UNAVAILABLE', 'Could not verify the session. Try again.');
    }
    if (!active.data) {
      clear(response, 'session');
      throw unauthorized();
    }
    return { id: user.data.id, email: user.data.email, token: state.access };
  }

  function sameOrigin(request, _response, next) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || request.get('origin') === origin.origin) return next();
    throw new GatewayError(403, 'ORIGIN_DENIED', 'This request must come from the DraftForge site.');
  }

  const attempts = new Map();
  function limitAuth(request, _response, next) {
    const now = Date.now();
    for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
    const key = request.ip;
    if (!attempts.has(key) && attempts.size >= 10000) throw new GatewayError(429, 'AUTH_LIMIT', 'Try again in a few minutes.');
    const entry = attempts.get(key) ?? { count: 0, until: now + 600000 };
    attempts.set(key, entry);
    if (++entry.count > 20) throw new GatewayError(429, 'AUTH_LIMIT', 'Too many account requests. Try again in a few minutes.');
    next();
  }

  function registerRoutes(app, json) {
    app.use('/auth', (_request, response, next) => {
      response.set('Cache-Control', 'no-store');
      next();
    }, sameOrigin);
    app.get('/auth/session', async (request, response) => {
      const user = await authorize(request, response);
      response.json({ email: user.email });
    });
    app.post('/auth/:action', limitAuth, json, async (request, response) => {
      const action = request.params.action;
      if (action !== 'logout' && !request.is('application/json')) {
        throw new GatewayError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send application/json.');
      }
      if (action === 'logout') {
        const state = readCookie(request, 'session');
        if (state) {
          let user;
          try {
            user = await authorize(request, response, state.recovery);
          } catch (error) {
            if (error.status !== 401) throw error;
          }
          if (user) {
            const result = await provider('/auth/v1/logout?scope=local', { token: user.token, method: 'POST' });
            if (!result.ok && result.status !== 401) {
              throw new GatewayError(503, 'LOGOUT_UNAVAILABLE', 'Could not end the session. Try again.');
            }
          }
        }
        clear(response, 'session');
        clear(response, 'pending');
        return response.json({ ok: true });
      }
      if (action === 'password') {
        const password = request.body?.password;
        if (typeof password !== 'string' || password.length < 12 || password.length > 128) throw invalid();
        const user = await authorize(request, response, true);
        const result = await provider('/auth/v1/user', { token: user.token, method: 'PUT', body: { password } });
        if (!result.ok) throw new GatewayError(400, 'PASSWORD_REJECTED', 'Choose a different password with at least 12 characters.');
        clear(response, 'session');
        await provider('/auth/v1/logout', { token: user.token, method: 'POST' }).catch(() => null);
        return response.json({ message: 'Password updated. Sign in with the new password.' });
      }
      if (!['login', 'register', 'recover'].includes(action)) throw new GatewayError(404, 'NOT_FOUND', 'Account action not found.');
      const email = typeof request.body?.email === 'string' ? request.body.email.trim() : '';
      const password = request.body?.password;
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
          (action !== 'recover' && (typeof password !== 'string' || password.length < (action === 'register' ? 12 : 1) || password.length > 128))) throw invalid();

      if (!allowed(email)) {
        if (action === 'login') throw new GatewayError(401, 'LOGIN_FAILED', 'Sign-in failed. Check your credentials and confirm your email.');
        return response.json({ message: 'If the address can receive account mail, check your inbox and open the link in this browser.' });
      }

      if (action === 'login') {
        const result = await provider('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
        if (!result.ok) {
          if (result.status === 429) throw new GatewayError(429, 'AUTH_LIMIT', 'Too many sign-in attempts. Try again later.');
          if (result.status >= 500) throw new GatewayError(503, 'CLOUD_UNAVAILABLE', 'Sign-in is temporarily unavailable.');
          throw new GatewayError(401, 'LOGIN_FAILED', 'Sign-in failed. Check your credentials and confirm your email.');
        }
        session(response, result.data);
        return response.json({ ok: true });
      }

      const verifier = randomBytes(36).toString('base64url');
      const challenge = digest(verifier).toString('base64url');
      const signup = action === 'register';
      const redirect = new URL('/auth/callback', origin);
      const result = await provider('/auth/v1/' + (signup ? 'signup' : 'recover') + '?redirect_to=' + encodeURIComponent(redirect.href), {
        method: 'POST', body: { email, ...(signup ? { password } : {}), code_challenge: challenge, code_challenge_method: 's256' },
      });
      if (result.status >= 500) throw new GatewayError(503, 'CLOUD_UNAVAILABLE', 'Account service temporarily unavailable.');
      if (result.ok) {
        if (signup && result.data?.access_token) {
          session(response, result.data);
          return response.json({ ok: true });
        }
        setCookie(response, 'pending', { verifier, action, until: Date.now() + 1800000 }, 1800000);
      }
      response.json({ message: 'If the address can receive account mail, check your inbox and open the link in this browser.' });
    });
    app.get('/auth/callback', async (request, response) => {
      const pending = readCookie(request, 'pending');
      clear(response, 'pending');
      if (pending?.until > Date.now() && typeof request.query.code === 'string' && request.query.code.length <= 1024) {
        const result = await provider('/auth/v1/token?grant_type=pkce', {
          method: 'POST', body: { auth_code: request.query.code, code_verifier: pending.verifier },
        }).catch(() => null);
        if (result?.ok) {
          const recovery = pending.action === 'recover';
          session(response, result.data, recovery, recovery ? Date.now() + 900000 : undefined);
          return response.redirect(303, recovery ? '/account?mode=password' : '/');
        }
      }
      response.redirect(303, '/account?error=link');
    });
  }

  return { authorize, provider, sameOrigin, registerRoutes };
}
