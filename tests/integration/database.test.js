import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const alice = '00000000-0000-4000-8000-000000000001';
const bob = '00000000-0000-4000-8000-000000000002';

test('project migration enforces owner policies, version history and isolated usage in PostgreSQL', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(
    "create role authenticated; create role anon;" +
    "create schema auth; create table auth.users(id uuid primary key);" +
    "create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;" +
    "create table auth.sessions(id uuid primary key, user_id uuid not null references auth.users(id), not_after timestamptz);" +
    "create function auth.jwt() returns jsonb language sql as $$ select jsonb_build_object('session_id',current_setting('request.jwt.claim.session_id',true)) $$;" +
    "grant usage on schema auth to authenticated, anon;"
  );
  await db.query('insert into auth.users values ($1), ($2)', [alice, bob]);
  const migrations = new URL('../../supabase/migrations/', import.meta.url);
  for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL(file, migrations), 'utf8'));
  }
  const session = '00000000-0000-4000-8000-000000000021';
  const bobSession = '00000000-0000-4000-8000-000000000022';
  await db.query('insert into auth.sessions (id, user_id) values ($1,$2), ($3,$4)', [session, alice, bobSession, bob]);

  async function as(user, sessionId = user === alice ? session : bobSession) {
    await db.exec('reset role; set role authenticated;');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
    await db.query("select set_config('request.jwt.claim.session_id',$1,false)", [sessionId]);
  }

  await as(alice);
  assert.equal((await db.query('select draftforge_session_active() as active')).rows[0].active,true);
  const { rows: [record] } = await db.query(
    "insert into projects(document,legacy_id) values ('{\"markdown\":\"first\"}','legacy') returning id, owner_id, version"
  );
  assert.equal(record.owner_id, alice);
  assert.equal(record.version, 1);
  await db.query("update projects set document = '{\"markdown\":\"second\"}' where id = $1 and version = 1", [record.id]);
  const history = await db.query('select version, document from project_versions where project_id = $1 order by version', [record.id]);
  assert.deepEqual(history.rows, [{ version: 1, document: { markdown: 'first' } },
    { version: 2, document: { markdown: 'second' } }]);
  assert.equal((await db.query("insert into projects(document,legacy_id) values ('{}','legacy') on conflict(owner_id,legacy_id) do nothing returning id")).rows.length, 0);
  assert.equal((await db.query("update projects set document = '{}' where id = $1 and version = 1 returning id", [record.id])).rows.length, 0);
  const { rows: siblings } = await db.query(
    "insert into projects(document) values ('{\"markdown\":\"second draft\"}'), ('{\"markdown\":\"third draft\"}') returning id, document"
  );
  assert.equal(new Set([record.id, ...siblings.map(({ id }) => id)]).size, 3);
  assert.equal((await db.query('select id from projects')).rows.length, 3);
  await db.query("update projects set document = '{\"markdown\":\"edited first\"}' where id = $1", [record.id]);
  for (const sibling of siblings) {
    assert.deepEqual((await db.query('select document from projects where id = $1', [sibling.id])).rows, [{ document: sibling.document }]);
    assert.equal((await db.query('select version from project_versions where project_id = $1', [sibling.id])).rows.length, 1);
  }
  await db.query('delete from projects where id = $1', [siblings[0].id]);
  assert.equal((await db.query('select id from projects')).rows.length, 2);
  const usage = '00000000-0000-4000-8000-000000000011';
  assert.equal((await db.query("select reserve_generation($1,'research') as result", [usage])).rows[0].result, 'allowed');
  assert.equal((await db.query("select reserve_generation(gen_random_uuid(),'outline') as result")).rows[0].result, 'busy');

  await as(bob, session);
  assert.equal((await db.query('select draftforge_session_active() as active')).rows[0].active,false);
  await as(bob);
  assert.equal((await db.query('select draftforge_session_active() as active')).rows[0].active,true);
  assert.equal((await db.query('select * from projects where id = $1', [record.id])).rows.length, 0);
  assert.equal((await db.query('select * from project_versions where project_id = $1', [record.id])).rows.length, 0);
  assert.equal((await db.query("update projects set document = '{}' where id = $1 returning id", [record.id])).rows.length, 0);
  assert.equal((await db.query('delete from projects where id = $1 returning id', [record.id])).rows.length, 0);
  await assert.rejects(db.query("insert into projects(owner_id,document) values ($1,'{}')", [alice]), /row-level security/i);
  const {rows:[other]} = await db.query("insert into projects(document,legacy_id) values ('{\"markdown\":\"Bob\"}','legacy') returning id");
  assert.notEqual(other.id, record.id);
  await db.query('select finish_generation($1,true)', [usage]);
  assert.equal((await db.query("select reserve_generation(gen_random_uuid(),'generate') as result")).rows[0].result, 'allowed');

  await as(alice);
  assert.equal((await db.query("select reserve_generation(gen_random_uuid(),'outline') as result")).rows[0].result, 'busy');
  await db.query('select finish_generation($1,true)', [usage]);
  assert.equal((await db.query("select reserve_generation(gen_random_uuid(),'outline') as result")).rows[0].result, 'allowed');
  assert.equal((await db.query('select id from projects')).rows.length, 2);
  await db.exec('reset role');
  await db.query('delete from generation_usage where owner_id = $1', [alice]);
  await as(alice);
  for (let i = 0; i < 6; i++) {
    const { rows: [{ id }] } = await db.query('select gen_random_uuid() as id');
    assert.equal((await db.query("select reserve_generation($1,'research') as result", [id])).rows[0].result, 'allowed');
    await db.query('select finish_generation($1,$2)', [id, i !== 0]);
  }
  assert.equal((await db.query("select reserve_generation(gen_random_uuid(),'research') as result")).rows[0].result, 'limited');
  await db.exec('reset role');
  assert.equal((await db.query('select count(*)::int as count from generation_usage where owner_id = $1 and succeeded = false', [alice])).rows[0].count, 1);
  await db.query("update generation_usage set started_at = now() - interval '2 minutes' where owner_id = $1", [alice]);
  await db.query("insert into generation_usage (id, owner_id, stage, started_at, finished_at) select gen_random_uuid(), $1, 'research', now() - interval '2 hours', now() from generate_series(1, 53)", [alice]);
  await as(alice);
  const { rows: [{ id: sixtieth }] } = await db.query('select gen_random_uuid() as id');
  assert.equal((await db.query("select reserve_generation($1,'outline') as result", [sixtieth])).rows[0].result, 'allowed');
  await db.query('select finish_generation($1,true)', [sixtieth]);
  assert.equal((await db.query("select reserve_generation(gen_random_uuid(),'outline') as result")).rows[0].result, 'limited');
  await db.exec('reset role');
  await db.query('delete from auth.sessions where id = $1', [session]);
  await as(alice);
  assert.equal((await db.query('select draftforge_session_active() as active')).rows[0].active,false);
  assert.equal((await db.query('select id from projects')).rows.length, 0);
  assert.equal((await db.query('select version from project_versions')).rows.length, 0);
  assert.equal((await db.query("update projects set document = '{}' returning id")).rows.length, 0);
  assert.equal((await db.query('delete from projects returning id')).rows.length, 0);
  await assert.rejects(db.query("insert into projects(document) values ('{}')"), /row-level security/i);
  await assert.rejects(db.query("select reserve_generation(gen_random_uuid(),'research')"), { code: '42501' });
  await assert.rejects(db.query('select finish_generation($1,true)', [usage]), { code: '42501' });

  await as(bob);
  assert.deepEqual((await db.query('select id from projects')).rows, [{ id: other.id }]);
  assert.equal((await db.query('select version from project_versions')).rows.length, 1);
  await as(bob, 'invalid-uuid');
  assert.equal((await db.query('select id from projects')).rows.length, 0);
  await db.exec('reset role');
  await db.query("update auth.sessions set not_after = now() - interval '1 second' where id = $1", [bobSession]);
  await as(bob);
  assert.equal((await db.query('select draftforge_session_active() as active')).rows[0].active, false);
  assert.equal((await db.query('select id from projects')).rows.length, 0);
  await db.exec('reset role; set role anon;');
  await assert.rejects(db.query('select draftforge_session_active()'), /permission denied/i);
  await assert.rejects(db.query('select id from projects'), /permission denied/i);
});
