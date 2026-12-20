import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CONNECTION_FILE, IDE_API_VERSION, IdeAccess, TOKEN_FILE } from '../server/ide-access.mjs';

test('the editor token is created once, kept across restarts, and only exact matches are accepted', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-ide-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const first = await IdeAccess.open({ directory });
  const second = await IdeAccess.open({ directory });
  assert.equal(first.token, second.token);
  assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal((await readFile(join(directory, TOKEN_FILE), 'utf8')).trim(), first.token);
  const request = (authorization) => ({ headers: authorization ? { authorization } : {} });
  assert.equal(first.authorizes(request(`Bearer ${first.token}`)), true);
  assert.equal(first.authorizes(request(`Bearer ${first.token}x`)), false);
  assert.equal(first.authorizes(request(`Bearer ${first.token.slice(1)}`)), false);
  assert.equal(first.authorizes(request(`Basic ${first.token}`)), false);
  assert.equal(first.authorizes(request()), false);
  await writeFile(join(directory, TOKEN_FILE), 'short');
  assert.notEqual((await IdeAccess.open({ directory })).token, 'short', 'a damaged token file is replaced');
});

test('editor access covers tasks and reviews, never sign-in, administration or settings changes', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-ide-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const access = await IdeAccess.open({ directory });
  for (const [path, method] of [['/api/cabins/state', 'GET'], ['/api/cabins/stream', 'GET'], ['/api/cabins/c1/missions', 'POST'], ['/api/missions/m1/changes', 'POST'],
    ['/api/missions/m1/changes/file', 'GET'], ['/api/cabin-approvals/a1', 'POST'], ['/api/cabin-questions/q1', 'POST'], ['/api/external-sessions', 'GET'],
    ['/api/task-history', 'GET'], ['/api/ide/hello', 'GET'], ['/api/skills', 'GET'], ['/api/mcp/servers', 'GET'], ['/api/copilot/models', 'GET']]) {
    assert.equal(access.allows(path, method), true, `${method} ${path}`);
  }
  for (const [path, method] of [['/api/admin/users', 'GET'], ['/api/auth/logout', 'POST'], ['/api/providers/settings', 'PUT'], ['/api/skills', 'POST'],
    ['/api/skills/skill-1', 'DELETE'], ['/api/cabin-defaults', 'PUT'], ['/api/remote/camera/stream', 'GET'], ['/api/share', 'POST'], ['/status.json', 'GET']]) {
    assert.equal(access.allows(path, method), false, `${method} ${path}`);
  }
});

test('the running server accepts the editor token without a browser session and rejects everything else', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-ide-server-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  const origin = `http://127.0.0.1:${port}`;
  const data = join(directory, 'data');
  const child = spawn(process.execPath, ['dev.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, PORT: String(port), AGENVERSE_AUTH_MODE: 'local', AGENVERSE_REMOTE_OFFICE_ID: '', AGENVERSE_TELEGRAM_BOT_TOKEN: '', AGENVERSE_DATA_DIR: data, AGENVERSE_ACTIVITY_DIR: join(directory, 'activity') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { output += chunk; });
  context.after(() => { child.kill(); });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`The server did not start. Output:\n${output}`)), 90000);
    child.once('exit', () => { clearTimeout(timeout); reject(new Error(`The server exited early. Output:\n${output}`)); });
    const check = () => { if (output.includes('local access code')) { clearTimeout(timeout); resolve(); } };
    child.stdout.on('data', check);
    check();
  });
  // The connection file appears once the server listens.
  let connection;
  for (let attempt = 0; attempt < 300 && !connection; attempt += 1) {
    connection = await readFile(join(data, CONNECTION_FILE), 'utf8').then((text) => JSON.parse(text), () => null);
    if (!connection) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.deepEqual([connection.app, connection.url, connection.apiVersion, connection.authMode], ['agenverse', origin, IDE_API_VERSION, 'local']);
  const token = (await readFile(join(data, TOKEN_FILE), 'utf8')).trim();
  const get = (path, authorization, extra = {}) => fetch(`${origin}${path}`, { headers: { ...(authorization ? { authorization } : {}), ...extra } });

  assert.equal((await get('/api/cabins/state')).status, 401, 'no session and no token');
  assert.equal((await get('/api/cabins/state', 'Bearer wrong')).status, 401, 'a wrong token is refused outright');
  const state = await get('/api/cabins/state', `Bearer ${token}`);
  assert.equal(state.status, 200);
  assert.ok(Array.isArray((await state.json()).cabins));
  const hello = await (await get('/api/ide/hello', `Bearer ${token}`)).json();
  assert.deepEqual([hello.app, hello.apiVersion, hello.authMode], ['agenverse', IDE_API_VERSION, 'local']);
  assert.equal((await get('/api/admin/users', `Bearer ${token}`)).status, 403, 'administration is not part of editor access');
  assert.equal((await get('/api/providers', `Bearer ${token}`)).status, 403);
  // Writes need no browser Origin, but a wrong Host is still refused.
  const write = await fetch(`${origin}/api/cabins/missing/missions`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ request: 'x' }) });
  assert.equal(write.status, 404, 'authorized, then the cabin is not found');
  // fetch() ignores a custom Host header, so this probe uses the raw http client.
  const hostileStatus = await new Promise((resolve, reject) => {
    const probeRequest = httpRequest({ host: '127.0.0.1', port, path: '/api/cabins/state', headers: { host: 'attacker.example', authorization: `Bearer ${token}` } }, (reply) => { reply.resume(); resolve(reply.statusCode); });
    probeRequest.on('error', reject);
    probeRequest.end();
  });
  assert.equal(hostileStatus, 403, 'DNS rebinding is still blocked');
  const foreignOrigin = await get('/api/cabins/state', `Bearer ${token}`, { origin: 'https://evil.example' });
  assert.equal(foreignOrigin.status, 403, 'a browser request from another site is refused even with a token');
  const stream = await get('/api/cabins/stream', `Bearer ${token}`);
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  await stream.body.cancel();
});
