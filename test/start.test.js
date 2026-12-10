import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('production launcher loads Firebase mode from .env instead of using a local code', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-env-test-'));
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  await writeFile(join(directory, '.env'), [
    'AGENVERSE_AUTH_MODE=firebase', 'AGENVERSE_FIREBASE_PROJECT_ID=test-project',
    'AGENVERSE_FIREBASE_WEB_API_KEY=test-key', 'AGENVERSE_FIREBASE_ADMIN_UID=test-admin',
    'AGENVERSE_FIREBASE_OFFICE_ID=test-office', 'AGENVERSE_REMOTE_OFFICE_ID=test-office',
  ].join('\n'));
  const env = { ...process.env, PORT: String(port),
    GOOGLE_APPLICATION_CREDENTIALS: join(directory, 'missing-credentials.json'),
    AGENVERSE_DATA_DIR: join(directory, 'settings'), AGENVERSE_ACTIVITY_DIR: join(directory, 'activity') };
  for (const key of ['AGENVERSE_AUTH_MODE', 'AGENVERSE_FIREBASE_PROJECT_ID', 'AGENVERSE_FIREBASE_WEB_API_KEY', 'AGENVERSE_FIREBASE_ADMIN_UID', 'AGENVERSE_FIREBASE_OFFICE_ID', 'AGENVERSE_REMOTE_OFFICE_ID']) delete env[key];
  const child = spawn(process.execPath, [fileURLToPath(new URL('../start.mjs', import.meta.url))], {
    cwd: directory, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (data) => { output += data; });
  child.stderr.on('data', (data) => { output += data; });
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Production launcher did not start.')), 15000);
      child.once('exit', () => { clearTimeout(timeout); reject(new Error(`Production launcher exited: ${output}`)); });
      const ready = () => {
        if (output.includes('Firebase authentication is enabled')) { clearTimeout(timeout); resolve(); }
      };
      child.stdout.on('data', ready);
      ready();
    });
    assert.equal(output.includes('local access code'), false);
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/api/auth/config`)).json(), { mode: 'firebase' });
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
