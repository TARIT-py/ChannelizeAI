import { randomUUID } from 'node:crypto';
import { GatewayError, validOutput } from './validation.js';
import { outlineSchema, researchSchema } from './prompts.js';

const invalid = () => new GatewayError(400, 'INVALID_PROJECT', 'The project contains unsupported fields or content.');
const missing = () => new GatewayError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function validateProjectDocument(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const document = {};
  for (const [key, limit] of Object.entries({
    topic: 250, audience: 500, researchMaterial: 32000, markdown: 100000, tone: 30, wordCount: 4,
  })) {
    const field = value[key] ?? '';
    if (typeof field !== 'string' || field.length > limit) throw invalid();
    document[key] = field;
  }
  if (!document.topic.trim() && !document.markdown.trim()) throw invalid();
  document.tone ||= 'Professional';
  document.wordCount ||= '1000';
  if (!['Professional', 'Conversational', 'Informative', 'Persuasive', 'Academic'].includes(document.tone) ||
      !['500', '800', '1000', '1500', '2000'].includes(document.wordCount)) throw invalid();
  for (const [key, schema, stage] of [['researchBrief', researchSchema, 'research'], ['outline', outlineSchema, 'outline']]) {
    document[key] = value[key] ?? null;
    if (document[key] && !validOutput(document[key], schema, stage)) throw invalid();
    if (document[key] !== null && typeof document[key] !== 'object') throw invalid();
  }
  document.generatedArticle = value.generatedArticle === true && Boolean(document.markdown.trim());
  if (value.title !== undefined) {
    if (typeof value.title !== 'string' || value.title.length > 250 || !value.title.trim()) throw invalid();
    document.title = value.title.trim();
  }
  return document;
}

const present = (row) => ({ ...row.document, id: row.id, version: row.version, modifiedAt: row.updated_at });

export function addProjectRoutes(api, cloud, json) {
  const path = '/rest/v1/projects';
  const selection = 'select=id,document,version,updated_at';
  async function query(request, route, options) {
    const result = await cloud.provider(route, { ...options, token: request.user.token });
    if (result.ok && Array.isArray(result.data)) return result.data;
    throw new GatewayError(503, 'PROJECT_STORAGE_UNAVAILABLE', 'Project storage is temporarily unavailable.');
  }

  api.get('/projects', async (request, response) => {
    // Page on the server rather than relying on PostgREST's default maximum response size.
    const projects = [];
    for (let offset = 0; ; offset += 100) {
      const rows = await query(request, path + '?' + selection + '&order=updated_at.desc,id.asc&limit=100&offset=' + offset);
      projects.push(...rows.map(present));
      if (rows.length < 100) break;
    }
    response.json({ projects });
  });

  api.post('/projects', json, async (request, response) => {
    const document = validateProjectDocument(request.body?.project);
    const legacy = request.body.legacyId;
    if (legacy !== undefined && (typeof legacy !== 'string' || !legacy || legacy.length > 250)) throw invalid();
    const rows = await query(request, path + '?' + selection + (legacy ? '&on_conflict=owner_id,legacy_id' : ''), {
      method: 'POST', body: { document, ...(legacy ? { legacy_id: legacy } : {}) },
      headers: { Prefer: legacy ? 'resolution=ignore-duplicates,missing=default,return=representation' : 'return=representation' },
    });
    if (legacy && !rows.length) {
      const params = new URLSearchParams({ select: 'id,document,version,updated_at', legacy_id: 'eq.' + legacy });
      const [existing] = await query(request, path + '?' + params);
      if (!existing) throw missing();
      return response.json({ project: present(existing), imported: false });
    }
    response.status(201).json({ project: present(rows[0]), imported: Boolean(legacy) });
  });

  api.get('/projects/:id/versions', async (request, response) => {
    if (!uuid.test(request.params.id)) throw missing();
    const rows = await query(request, '/rest/v1/project_versions?project_id=eq.' + request.params.id +
      '&select=version,document,created_at&order=version.desc&limit=50');
    if (!rows.length) throw missing();
    response.json({ versions: rows });
  });

  api.patch('/projects/:id', json, async (request, response) => {
    const { id } = request.params;
    if (!uuid.test(id)) throw missing();
    const version = request.body?.version;
    if (!Number.isSafeInteger(version) || version < 1) throw invalid();
    const document = validateProjectDocument(request.body.project);
    const [row] = await query(request, path + '?' + selection + '&id=eq.' + id + '&version=eq.' + version, {
      method: 'PATCH', body: { document }, headers: { Prefer: 'return=representation' },
    });
    if (!row) {
      if (!(await query(request, path + '?select=id&id=eq.' + id)).length) throw missing();
      throw new GatewayError(409, 'VERSION_CONFLICT', 'This project changed on another device.');
    }
    response.json({ project: present(row) });
  });

  api.delete('/projects/:id', async (request, response) => {
    if (!uuid.test(request.params.id)) throw missing();
    const version = Number(request.query.version);
    if (!Number.isSafeInteger(version) || version < 1) throw invalid();
    const rows = await query(request, path + '?select=id&id=eq.' + request.params.id + '&version=eq.' + version, {
      method: 'DELETE', headers: { Prefer: 'return=representation' },
    });
    if (!rows.length) {
      if (!(await query(request, path + '?select=id&id=eq.' + request.params.id)).length) throw missing();
      throw new GatewayError(409, 'VERSION_CONFLICT', 'This project changed on another device.');
    }
    response.status(204).end();
  });
}

export async function reserveGeneration(cloud, user, stage) {
  const id = randomUUID();
  const start = await cloud.provider('/rest/v1/rpc/reserve_generation', {
    method: 'POST', token: user.token, body: { request_id: id, stage_name: stage },
  });
  if (!start.ok) throw new GatewayError(503, 'USAGE_UNAVAILABLE', 'Generation usage could not be checked. Try again.');
  if (start.data !== 'allowed') {
    throw new GatewayError(429, 'GENERATION_LIMIT', start.data === 'busy'
      ? 'Another generation request is running.' : 'Generation limit reached. Try again later.');
  }
  return async (success) => {
    await cloud.provider('/rest/v1/rpc/finish_generation', {
      method: 'POST', token: user.token, body: { request_id: id, succeeded: success },
    }).catch(() => null);
  };
}
