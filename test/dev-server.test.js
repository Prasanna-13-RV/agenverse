import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('Vite dev server serves the React entry for every legacy page route', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-vite-test-'));
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));

  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['dev.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      AGENVERSE_AUTH_MODE: 'local',
      AGENVERSE_REMOTE_OFFICE_ID: '',
      AGENVERSE_DATA_DIR: join(directory, 'settings'),
      AGENVERSE_ACTIVITY_DIR: join(directory, 'activity'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (data) => { output += data; });

  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Vite development server did not start.')), 20000);
      child.once('exit', () => {
        clearTimeout(timeout);
        reject(new Error('Vite development server exited before starting.'));
      });
      const checkReady = () => {
        if (!/AgenVerse local access code \(keep private\): [A-Za-z0-9_-]+/.test(output)) return;
        clearTimeout(timeout);
        resolve();
      };
      child.stdout.on('data', checkReady);
      checkReady();
    });

    const code = output.match(/AgenVerse local access code \(keep private\): ([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(code, 'server should provide a local access code');
    const login = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie');

    for (const path of ['/', '/index.html', '/agents.html', '/settings.html', '/skills.html', '/help.html', '/login.html']) {
      const response = await fetch(`${origin}${path}`, { headers: { Cookie: cookie } });
      assert.equal(response.status, 200, `${path} should serve the React app`);
      assert.match(await response.text(), /src="\/src\/main\.jsx"/);
    }
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
