import dotenv from 'dotenv';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createGenerator } from './generation.js';
import { GatewayError, validateInput } from './validation.js';
import { addLiveReload } from './dev-reload.js';
import { createCloud, isHosted } from './cloud.js';
import { addProjectRoutes, reserveGeneration } from './projects.js';

if (process.env.NODE_ENV !== 'test' && !isHosted(process.env)) {
  dotenv.config({
    path: fileURLToPath(new URL('../.env', import.meta.url)),
    override: false,
    quiet: true,
  });
}

const hosted = isHosted(process.env);
if (process.env.RAILWAY_ENVIRONMENT_ID && process.env.PORT === undefined) {
  console.error('Railway requires an assigned PORT.');
  process.exit(1);
}
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('PORT must be an integer between 1 and 65535.');
  process.exit(1);
}

const app = express();
const api = express.Router();
const geminiKey = process.env.GEMINI_API_KEY?.trim();
const geminiModel = process.env.GEMINI_MODEL?.trim() || undefined;
if (hosted && !geminiKey) {
  console.error('Hosted mode requires GEMINI_API_KEY.');
  process.exit(1);
}
const generate = createGenerator(geminiKey, geminiModel);

app.disable('x-powered-by');

const cloud = createCloud(process.env);
if (hosted) app.set('trust proxy', 1);

const liveReload = !cloud && process.argv.includes('--live-reload') && !hosted;
app.use((_request, response, next) => {
  response.set({
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  if (hosted) response.set('Strict-Transport-Security', 'max-age=31536000');
  if (!liveReload) {
    response.set('Content-Security-Policy', [
      "default-src 'self'", "script-src 'self'", "style-src 'self'",
      "img-src 'self' https: http: data:", "object-src 'none'",
      "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
    ].join('; '));
  }
  next();
});

api.get('/health', (_request, response) => {
  response.set('Cache-Control', 'no-store');
  const environment = process.env.DRAFTFORGE_STAGING === '1' ? 'staging' : hosted ? 'production' : 'development';
  response.json({ status: 'ok', environment });
});

api.get('/ready', async (_request, response) => {
  response.set('Cache-Control', 'no-store');
  if (!cloud) return response.json({ status: 'ready' });
  try {
    const result = await cloud.provider('/auth/v1/settings', { signal: AbortSignal.timeout(2000) });
    if (result.ok) return response.json({ status: 'ready', supabase: 'available' });
  } catch {
    // Readiness reports availability without publishing provider errors.
  }
  response.status(503).json({ status: 'unavailable', supabase: 'unavailable' });
});

const json = express.json({ limit: '256kb' });
const publicDirectory = fileURLToPath(new URL('../public', import.meta.url));
if (cloud) {
  cloud.registerRoutes(app, express.json({ limit: '8kb' }));
  app.get('/account', (_request, response) => response.sendFile('account.html', { root: publicDirectory }));
  app.get(['/', '/index.html'], async (request, response) => {
    response.set('Cache-Control', 'no-store');
    try {
      await cloud.authorize(request, response);
    } catch (error) {
      if (error.status === 401) return response.redirect(303, '/account');
      throw error;
    }
    const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
    response.type('html').send(html.replace('<html lang="en">', '<html lang="en" data-project-store="cloud">'));
  });
  api.use(cloud.sameOrigin, async (request, response, next) => {
    response.set('Cache-Control', 'no-store');
    request.user = await cloud.authorize(request, response);
    next();
  });
  addProjectRoutes(api, cloud, express.json({ limit: '720kb' }));
}

api.post('/export/docx', json, async (request, response) => {
  if (!request.is('application/json')) throw new GatewayError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send application/json.');
  const { exportDocx } = await import('./export.js');
  const bytes = await exportDocx(request.body?.markdown);
  response.set('Cache-Control', 'no-store');
  response.type('application/vnd.openxmlformats-officedocument.wordprocessingml.document').send(bytes);
});

for (const [stage, paths] of Object.entries({
  research: ['/research', '/research-brief'],
  outline: ['/outline'],
  generate: ['/generate', '/article'],
  review: ['/review'],
  revise: ['/revise'],
})) {
  api.post(paths, json, async (request, response) => {
    if (!request.is('application/json')) {
      throw new GatewayError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send application/json.');
    }
    // Reject invalid payloads before reserving a user’s generation budget.
    if (cloud) validateInput(stage, request.body);
    if (response.destroyed) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    response.once('close', abort);
    const progress = request.accepts(['json', 'application/x-ndjson']) === 'application/x-ndjson';
    const sendEvent = (event) => {
      if (response.destroyed) return;
      if (!response.headersSent) {
        response.type('application/x-ndjson').set('Cache-Control', 'no-store');
      }
      response.write(JSON.stringify(event) + '\n');
    };

    let finish;
    let succeeded = false;
    try {
      if (cloud) finish = await reserveGeneration(cloud, request.user, stage === 'review' ? 'generate' : stage);
      const result = await generate(stage, request.body, {
        signal: controller.signal,
        onRetry: progress ? (retry) => sendEvent({ type: 'retry', ...retry }) : undefined,
      });
      if (controller.signal.aborted) return;
      succeeded = true;
      if (finish) {
        await finish(true);
        finish = null;
        if (controller.signal.aborted) return;
      }
      if (response.headersSent) {
        sendEvent({ type: 'result', data: result });
        response.end();
      } else {
        response.json(result);
      }
    } catch (error) {
      if (finish) {
        await finish(false);
        finish = null;
      }
      if (controller.signal.aborted) return;
      if (!response.headersSent) throw error;
      const failure = error instanceof GatewayError
        ? { error: error.message, code: error.code, status: error.status }
        : { error: 'Internal server error.', status: 500 };
      sendEvent({ type: 'error', ...failure });
      response.end();
    } finally {
      response.off('close', abort);
      if (finish) await finish(succeeded);
    }
  });
}

api.use((_request, response) => {
  response.status(404).json({ error: 'API route not found.' });
});

app.use('/api', api);
const stopLiveReload = liveReload ? addLiveReload(app, publicDirectory) : null;
if (cloud) {
  app.use((request, response, next) => {
    let path;
    try { path = decodeURIComponent(request.path); } catch {
      return response.status(400).type('text').send('Invalid URL.');
    }
    if (/(?:^|[\\/])index\.html(?:[\\/]|$)/i.test(path)) return response.redirect(303, '/');
    next();
  });
}
app.use(express.static(publicDirectory, { index: cloud ? false : 'index.html' }));
app.use((_request, response) => {
  response.status(404).type('text').send('Page not found.');
});

app.use((error, _request, response, next) => {
  if (response.headersSent) {
    return next(new Error('Request failed after response started.'));
  }

  if (error instanceof GatewayError) {
    return response.status(error.status).json({ error: error.message, code: error.code });
  }

  const status = error.status;
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    const messages = {
      400: 'Invalid request. Check that the body contains valid JSON.',
      413: 'Request body is too large.',
      415: 'Unsupported request encoding or character set.',
    };
    return response.status(status).json({ error: messages[status] ?? 'Request rejected.' });
  }

  console.error('Unexpected request error.');
  response.status(500).json({ error: 'Internal server error.' });
});

const host = hosted ? '0.0.0.0' : '127.0.0.1';
const server = app.listen(port, host);

server.on('listening', () => {
  const { address, port: boundPort } = server.address();
  console.log(`ChannelizeAI listening on ${address}:${boundPort}`);
});

server.on('error', (error) => {
  console.error(`Could not start ChannelizeAI on port ${port}: ${error.message}`);
  process.exitCode = 1;
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  stopLiveReload?.();
  const deadline = setTimeout(() => server.closeAllConnections(), 10000);
  deadline.unref();
  server.close((error) => {
    clearTimeout(deadline);
    if (error) {
      console.error('Could not close the HTTP listener:', error.code);
      process.exitCode = 1;
    }
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
