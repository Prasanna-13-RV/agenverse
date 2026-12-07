import { open, readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sanitizeText } from './provider-adapters.mjs';

// Read-only view of Copilot sessions other programs (VS Code agent host, the Copilot CLI, ...) keep in
// ~/.copilot/session-state. A session counts as open while the process named in its inuse.<pid>.lock is alive.
const ID = /^[A-Za-z0-9-]{8,64}$/;
const TAIL_BYTES = 1024 * 1024;
const CACHE_MS = 3000;
const WORKING_WINDOW_MS = 90_000;

export const defaultSessionRoot = () => join(process.env.COPILOT_HOME || join(homedir(), '.copilot'), 'session-state');

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

function yamlValue(text, key) {
  const match = text.match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'));
  if (!match) return null;
  const raw = match[1].trim();
  if (raw.startsWith('"')) { try { return JSON.parse(raw); } catch { return raw.slice(1, -1); } }
  return raw.replace(/^'|'$/g, '');
}

const firstLine = (text, max) => sanitizeText(String(text || '').replace(/\s+/g, ' ').trim(), max);

async function readTail(file) {
  const handle = await open(file, 'r');
  try {
    const { size, mtimeMs } = await handle.stat();
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n');
    if (size > length) lines.shift();
    const events = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try { events.push(JSON.parse(line)); } catch { /* partial or oversized line */ }
    }
    return { events, mtimeMs };
  } finally { await handle.close(); }
}

function describe(event) {
  const data = event.data || {};
  switch (event.type) {
    case 'user.message': return { kind: 'user', text: `User: ${firstLine(data.content, 160)}` };
    case 'assistant.message': {
      const text = firstLine(data.content, 160);
      const tools = Array.isArray(data.toolRequests) ? data.toolRequests.map((tool) => tool.name).filter(Boolean) : [];
      if (text) return { kind: 'message', text };
      return tools.length ? { kind: 'tool', text: `Calling ${tools.slice(0, 3).join(', ')}` } : null;
    }
    case 'tool.execution_start': return { kind: 'tool', text: `Running ${firstLine(data.toolName || 'a tool', 60)}` };
    case 'permission.requested': return { kind: 'approval', text: `Asking for permission (${firstLine(data.permissionRequest?.kind || 'unknown', 30)})` };
    case 'assistant.turn_start': return { kind: 'status', text: 'Started working' };
    case 'assistant.turn_end': return { kind: 'status', text: 'Finished a turn' };
    case 'session.idle': return { kind: 'status', text: 'Idle' };
    default: return null;
  }
}

function stateOf(events, mtimeMs, now) {
  const pending = new Set();
  let waitingOnUser = false;
  let last = null;
  for (const event of events) {
    const data = event.data || {};
    if (event.type === 'permission.requested' && data.requestId) pending.add(data.requestId);
    else if (event.type === 'permission.completed') pending.delete(data.requestId);
    else if (event.type === 'tool.execution_start' && /ask_user/i.test(data.toolName || '')) waitingOnUser = data.toolCallId || true;
    else if (event.type === 'tool.execution_complete' && waitingOnUser && data.toolCallId === waitingOnUser) waitingOnUser = false;
    if (['assistant.turn_start', 'assistant.turn_end', 'session.idle', 'user.message', 'tool.execution_start', 'tool.execution_complete', 'assistant.message'].includes(event.type)) last = event.type;
  }
  if (pending.size || waitingOnUser) return 'waiting';
  if (last === 'assistant.turn_end' || last === 'session.idle' || last === null) return 'idle';
  return now - mtimeMs < WORKING_WINDOW_MS ? 'working' : 'idle';
}

export function createExternalSessions({ root = defaultSessionRoot(), exclude = () => new Set(), now = () => Date.now() } = {}) {
  let cache = { at: 0, value: [] };

  async function inspect(id, detail) {
    const dir = join(root, id);
    let lock = null;
    for (const name of await readdir(dir).catch(() => [])) {
      const match = name.match(/^inuse\.(\d+)\.lock$/);
      if (match && processAlive(Number(match[1]))) { lock = Number(match[1]); break; }
    }
    if (lock === null) return null;
    const meta = await readFile(join(dir, 'workspace.yaml'), 'utf8').catch(() => null);
    if (meta === null) return null;
    const log = await readTail(join(dir, 'events.jsonl')).catch(() => ({ events: [], mtimeMs: 0 }));
    const at = now();
    const described = log.events.map((event) => ({ t: event.timestamp, ...describe(event) })).filter((entry) => entry.text);
    const session = {
      id,
      title: firstLine(yamlValue(meta, 'name') || yamlValue(meta, 'summary') || 'Untitled session', 110),
      cwd: sanitizeText(yamlValue(meta, 'cwd') || '', 260),
      client: firstLine(yamlValue(meta, 'last_client_name') || yamlValue(meta, 'client_name') || 'unknown', 60),
      createdAt: yamlValue(meta, 'created_at'),
      updatedAt: log.mtimeMs ? new Date(log.mtimeMs).toISOString() : yamlValue(meta, 'updated_at'),
      state: stateOf(log.events, log.mtimeMs, at),
      pid: lock,
      lastActivity: described.length ? described[described.length - 1].text : null,
    };
    if (detail) session.recent = described.slice(-30);
    return session;
  }

  return {
    async list() {
      if (now() - cache.at < CACHE_MS) return cache.value;
      const skip = exclude();
      const names = (await readdir(root).catch(() => [])).filter((name) => ID.test(name) && !skip.has(name));
      const found = [];
      for (let index = 0; index < names.length; index += 24) {
        const batch = await Promise.all(names.slice(index, index + 24).map((name) => inspect(name, false).catch(() => null)));
        found.push(...batch.filter(Boolean));
      }
      found.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      cache = { at: now(), value: found };
      return found;
    },
    async get(id) {
      if (!ID.test(id)) return null;
      const info = await stat(join(root, id)).catch(() => null);
      if (!info?.isDirectory() || exclude().has(id)) return null;
      return inspect(id, true).catch(() => null);
    },
  };
}
