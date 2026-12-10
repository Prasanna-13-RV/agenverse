import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Firebase mode does not expose protected routes to unsigned requests', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-firebase-test-'));
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env, PORT: String(port), AGENVERSE_AUTH_MODE: 'firebase',
      AGENVERSE_FIREBASE_PROJECT_ID: 'test-project', AGENVERSE_FIREBASE_WEB_API_KEY: 'test-key',
      AGENVERSE_FIREBASE_ADMIN_UID: 'test-admin', AGENVERSE_FIREBASE_OFFICE_ID: 'test-office',
      GOOGLE_APPLICATION_CREDENTIALS: join(directory, 'missing-credentials.json'),
      AGENVERSE_DATA_DIR: join(directory, 'settings'), AGENVERSE_ACTIVITY_DIR: join(directory, 'activity'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let errors = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (data) => { errors += data; });
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Server did not start: ${errors}`)), 15000);
      child.once('exit', (status) => { clearTimeout(timeout); reject(new Error(`Server exited (${status}): ${errors}`)); });
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (data) => {
        if (data.includes('Firebase authentication is enabled')) { clearTimeout(timeout); resolve(); }
      });

    });
    const origin = `http://127.0.0.1:${port}`;
    assert.deepEqual(await (await fetch(`${origin}/api/auth/config`)).json(), { mode: 'firebase' });
    assert.equal((await fetch(`${origin}/api/auth/session`)).status, 401);
    assert.equal((await fetch(`${origin}/api/admin/users`)).status, 401);
    assert.equal((await fetch(`${origin}/api/cabins/state`)).status, 401);
    assert.equal((await fetch(`${origin}/admin.html`, { redirect: 'manual' })).status, 303);
    assert.equal((await fetch(`${origin}/api/auth/login`, {
      method: 'POST', headers: { Origin: 'http://example.test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'test@worldline.com', password: 'temporary-password' }),
    })).status, 403);
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
