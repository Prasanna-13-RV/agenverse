import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

test('local server authenticates reads and requires a same-origin session for mutations', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-auth-test-'));
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, AGENVERSE_AUTH_MODE: 'local', PORT: String(port), AGENVERSE_DATA_DIR: join(directory, 'settings'), AGENVERSE_ACTIVITY_DIR: join(directory, 'activity') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (data) => { stderr += data; });
  try {
    const code = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Server did not start: ${stderr}`)), 15000);
      child.once('exit', (status) => { clearTimeout(timeout); reject(new Error(`Server exited (${status}): ${stderr}`)); });
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (data) => {
        output += data;
        const match = output.match(/AgenVerse local access code \(keep private\): ([A-Za-z0-9_-]+)/);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      });
    });
    assert.equal((await fetch(`${origin}/status.json`)).status, 401);
    const invalidHost = await new Promise((resolve, reject) => {
      const request = httpRequest(`${origin}/status.json`, { headers: { Host: 'example.test' } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      request.on('error', reject);
      request.end();
    });
    assert.equal(invalidHost, 403);
    assert.equal((await fetch(`${origin}/events?stream=1`)).status, 401);
    for (const path of ['/', '/index.html', '/agents.html', '/settings.html', '/skills.html', '/help.html']) {
      const response = await fetch(`${origin}${path}`, { redirect: 'manual' });
      assert.equal(response.status, 303, `${path} should require authentication`);
      assert.equal(response.headers.get('location'), '/login.html');
    }
    const publicLogin = await fetch(`${origin}/login.html`);
    assert.equal(publicLogin.status, 200);
    assert.match(await publicLogin.text(), /id="root"/);
    const login = (value, requestOrigin = origin) => fetch(`${origin}/api/auth/login`, {
      method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: value }),
    });
    assert.equal((await login('wrong')).status, 401);
    assert.equal((await login(code, 'http://example.test')).status, 403);
    const accepted = await login(code);
    assert.equal(accepted.status, 200);
    const cookie = accepted.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.equal((await fetch(`${origin}/status.json`, { headers: { Cookie: cookie } })).status, 200);
    for (const path of ['/', '/index.html', '/agents.html', '/settings.html', '/skills.html', '/help.html']) {
      const page = await fetch(`${origin}${path}`, { headers: { Cookie: cookie } });
      assert.equal(page.status, 200, `${path} should serve the React app`);
      assert.match(await page.text(), /id="root"/);
    }
    const cabins = await fetch(`${origin}/api/cabins/state`, { headers: { Cookie: cookie } });
    assert.equal(cabins.status, 200);
    const initialCabins = (await cabins.json()).cabins;
    assert.equal(initialCabins.length, 1);
    const json = async (path, method, body) => fetch(`${origin}${path}`, {
      method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const streamAbort = new AbortController();
    const stream = await fetch(`${origin}/api/cabins/stream`, { headers: { Cookie: cookie }, signal: streamAbort.signal });
    const reader = stream.body.getReader();
    try {
      assert.match(new TextDecoder().decode((await reader.read()).value), /data: /);
      assert.equal((await json(`/api/cabins/${initialCabins[0].id}`, 'PATCH', { name: 'Live update test' })).status, 200);
      const timeout = setTimeout(() => streamAbort.abort(), 5000);
      try {
        let received = '';
        while (!received.includes('Live update test')) {
          const part = await reader.read();
          if (part.done) throw new Error('Cabin stream ended before the update.');
          received += new TextDecoder().decode(part.value);
        }
      } finally { clearTimeout(timeout); }
    } finally { streamAbort.abort(); }
    const first = join(directory, 'first');
    const second = join(directory, 'second');
    await mkdir(first);
    await mkdir(second);
    const workspace = await json(`/api/cabins/${initialCabins[0].id}`, 'PATCH', { workspace: { mode: 'local', paths: [first, second], gitlab: true } });
    assert.equal(workspace.status, 200);
    assert.deepEqual((await workspace.json()).workspace, { mode: 'local', path: first, paths: [first, second], gitlab: true });
    assert.equal((await json(`/api/cabins/${initialCabins[0].id}`, 'PATCH', { workspace: { mode: 'local', paths: [first, first], gitlab: true } })).status, 400);
    assert.equal((await fetch(`${origin}/skills.html`, { headers: { Cookie: cookie } })).status, 200);
    assert.equal((await fetch(`${origin}/help.html`, { headers: { Cookie: cookie } })).status, 200);
    assert.equal((await json(`/api/cabins/${initialCabins[0].id}/memory`, 'DELETE', {})).status, 200);
    const created = await json('/api/skills', 'POST', { name: 'Jira tests', content: '# Tests\nUse issue type Test.' });
    assert.equal(created.status, 201);
    const skill = await created.json();
    assert.equal((await json(`/api/cabins/${initialCabins[0].id}`, 'PATCH', { skillIds: [skill.id] })).status, 200);
    assert.equal((await json(`/api/skills/${skill.id}`, 'DELETE', {})).status, 409);
    assert.equal((await json(`/api/cabins/${initialCabins[0].id}`, 'PATCH', { skillIds: [] })).status, 200);
    assert.equal((await json(`/api/skills/${skill.id}`, 'DELETE', {})).status, 200);
    assert.equal((await json('/api/cabins/' + initialCabins[0].id, 'PATCH', { skillIds: ['skill-aaaa'] })).status, 400);
    assert.equal((await fetch(`${origin}/api/cabin-approvals/none`, {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}',
    })).status, 403);
    assert.equal((await fetch(`${origin}/api/cabin-approvals/none`, {
      method: 'POST', headers: { Cookie: cookie, Origin: 'http://example.test', 'Content-Type': 'application/json' }, body: '{}',
    })).status, 403);
    assert.equal((await fetch(`${origin}/api/cabin-approvals/none`, {
      method: 'POST', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }, body: '{}',
    })).status, 404);
    assert.equal((await fetch(`${origin}/api/providers/hooks/claude`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })).status, 401);
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
