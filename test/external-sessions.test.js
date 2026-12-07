import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createExternalSessions } from '../server/external-sessions.mjs';

const event = (type, data, timestamp = new Date().toISOString()) => JSON.stringify({ type, data, timestamp });

async function session(root, id, { pid = process.pid, lines, name = 'Fix the build' }) {
  const dir = join(root, id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `inuse.${pid}.lock`), '');
  await writeFile(join(dir, 'workspace.yaml'), `id: ${id}\ncwd: C:\\work\\app\nclient_name: copilot-intellij\nname: ${JSON.stringify(name)}\ncreated_at: 2026-12-06T10:00:00Z\n`);
  await writeFile(join(dir, 'events.jsonl'), `${lines.join('\n')}\n`);
}

test('other Copilot sessions: only live ones are listed, their state is derived from real events and secrets are redacted', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'agenverse-ext-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  await session(root, 'aaaaaaaa-1', { lines: [event('user.message', { content: 'Fix it' }), event('assistant.turn_start', {}), event('tool.execution_start', { toolName: 'powershell' })] });
  await session(root, 'bbbbbbbb-2', { lines: [event('assistant.turn_start', {}), event('permission.requested', { requestId: 'r1', permissionRequest: { kind: 'shell' } })] });
  await session(root, 'cccccccc-3', { lines: [event('assistant.turn_start', {}), event('assistant.message', { content: 'token=sk_live_abcdefghijklmnop done' }), event('assistant.turn_end', {})] });
  await session(root, 'dddddddd-4', { pid: 2 ** 22 - 3, lines: [event('assistant.turn_start', {})] });
  await mkdir(join(root, 'eeeeeeee-5'));
  const sessions = createExternalSessions({ root, exclude: () => new Set(['ffffffff-6']) });
  const list = await sessions.list();
  const byId = Object.fromEntries(list.map((entry) => [entry.id, entry]));
  assert.deepEqual(Object.keys(byId).sort(), ['aaaaaaaa-1', 'bbbbbbbb-2', 'cccccccc-3']);
  assert.equal(byId['aaaaaaaa-1'].state, 'working');
  assert.equal(byId['bbbbbbbb-2'].state, 'waiting');
  assert.equal(byId['cccccccc-3'].state, 'idle');
  assert.equal(byId['aaaaaaaa-1'].client, 'copilot-intellij');
  const detail = await sessions.get('cccccccc-3');
  assert.equal(detail.recent.some((entry) => entry.text.includes('sk_live_abcdefghijklmnop')), false, 'secret-like text is redacted');
  assert.equal(await sessions.get('../etc'), null);
});
