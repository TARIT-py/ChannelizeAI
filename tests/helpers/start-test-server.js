import { spawn } from 'node:child_process';
import { cp, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'draftforge-test-'));

try {
  await Promise.all([
    cp(join(root, 'server'), join(directory, 'server'), { recursive: true }),
    cp(join(root, 'public'), join(directory, 'public'), { recursive: true }),
    cp(join(root, 'package.json'), join(directory, 'package.json')),
    symlink(join(root, 'node_modules'), join(directory, 'node_modules'), 'junction'),
    writeFile(join(directory, '.env'), 'GEMINI_API_KEY=fixture-only-key\n'),
  ]);

  const provider = fileURLToPath(new URL('./gemini-fixture.js', import.meta.url));
  const server = spawn(process.execPath, ['--import', provider, 'server/server.js'], {
    cwd: directory,
    env: {
      ...process.env,
      GEMINI_API_KEY: 'fixture-only-key',
      GOOGLE_API_KEY: '',
      NODE_ENV: 'test',
      DRAFTFORGE_MODE: 'local',
      PORT: process.env.DRAFTFORGE_TEST_PORT || '4317',
    },
    stdio: 'inherit',
  });

  const stop = () => server.kill('SIGTERM');
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.exitCode = await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.once('exit', (code, signal) => resolve(code ?? (signal === 'SIGTERM' ? 0 : 1)));
  });
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
} finally {
  await rm(directory, { force: true, recursive: true });
}
