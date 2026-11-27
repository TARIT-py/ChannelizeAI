import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

const run = promisify(execFile);
const script = 'scripts/check-draft-backup.js';
const project = { id: 'legacy-draft', topic: 'Private draft title', markdown: '# Saved article' };

test('draft preflight accepts legacy and current backups and does not write or echo content', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'channelizeai-backup-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'drafts.json');
  for (const value of [[project], { format: 'draftforge-backup-v1', projects: [project] }]) {
    const original = JSON.stringify(value);
    await writeFile(path, original);
    const { stdout } = await run(process.execPath, [script, path]);
    assert.match(stdout, /1\/1 records passed/);
    assert.ok(!stdout.includes(project.topic));
    assert.equal(await readFile(path, 'utf8'), original);
  }
  const invalid = JSON.stringify([project, project, { id: 'invalid', topic: 42 }]);
  await writeFile(path, invalid);
  await assert.rejects(run(process.execPath, [script, path]), (error) =>
    error.code === 1 && /Record 2: Duplicate legacy ID/.test(error.stderr) && /Record 3:/.test(error.stderr));
  assert.equal(await readFile(path, 'utf8'), invalid);
});
