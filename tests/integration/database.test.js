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
    "create table auth.sessions(id uuid primary key, user_id uuid not null references auth.users(id));" +
    "create function auth.jwt() returns jsonb language sql as $$ select jsonb_build_object('session_id',current_setting('request.jwt.claim.session_id',true)) $$;" +
    "grant usage on schema auth to authenticated, anon;"
  );
  await db.query('insert into auth.users values ($1), ($2)', [alice, bob]);
  const migrations = new URL('../../supabase/migrations/', import.meta.url);
  for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL(file, migrations), 'utf8'));
  }
  const session = '00000000-0000-4000-8000-000000000021';
  await db.query('insert into auth.sessions values ($1,$2)', [session, alice]);
  await db.query("select set_config('request.jwt.claim.session_id',$1,false)", [session]);

  async function as(user) {
    await db.exec('reset role; set role authenticated;');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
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
  const usage = '00000000-0000-4000-8000-000000000011';
  assert.equal((await db.query("select reserve_generation($1,'research') as result", [usage])).rows[0].result, 'allowed');
  assert.equal((await db.query("select reserve_generation(gen_random_uuid(),'outline') as result")).rows[0].result, 'busy');

  await as(bob);
  assert.equal((await db.query('select draftforge_session_active() as active')).rows[0].active,false);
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
  assert.equal((await db.query('select id from projects')).rows.length, 1);
  await db.exec('reset role');
  await db.query('delete from auth.sessions where id = $1', [session]);
  await as(alice);
  assert.equal((await db.query('select draftforge_session_active() as active')).rows[0].active,false);
  await db.exec('reset role; set role anon;');
  await assert.rejects(db.query('select draftforge_session_active()'), /permission denied/i);
  await assert.rejects(db.query('select id from projects'), /permission denied/i);
});
