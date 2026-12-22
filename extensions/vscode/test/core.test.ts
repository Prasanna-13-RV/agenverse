import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgenVerseClient, ApiError } from '../src/core/client.ts';
import type { OfficeApi } from '../src/core/client.ts';
import { ConnectionError, discoverConnection, normalizeServerUrl } from '../src/core/connection.ts';
import type { DiscoveryIo } from '../src/core/connection.ts';
import { parseSse } from '../src/core/sse.ts';
import { OfficeStore } from '../src/core/store.ts';
import type { OfficeEvent } from '../src/core/store.ts';
import { agentOrder, chooseCabin, summarize, taskViews } from '../src/core/tasks.ts';
import type { Agent, Approval, Cabin, OfficeSnapshot, SessionTask } from '../src/core/types.ts';

const TOKEN = 'a'.repeat(43);
const stream = (...chunks: string[]) => new ReadableStream<Uint8Array>({
  start(controller) { for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk)); controller.close(); },
});
const collect = async (body: ReadableStream<Uint8Array>) => { const out = []; for await (const message of parseSse(body)) out.push(message); return out; };

test('SSE: chunks split anywhere, CRLF, comments and multi-line data are all handled', async () => {
  const messages = await collect(stream(': keep-alive\n\nda', 'ta: {"a":1}\n\nevent: ping\r\ndata: x\r\ndata: y\r\n\r\ndata: tail'));
  assert.deepEqual(messages, [{ event: 'message', data: '{"a":1}' }, { event: 'ping', data: 'x\ny' }, { event: 'message', data: 'tail' }]);
  assert.deepEqual(await collect(stream(': only comments\n\n')), []);
});

const io = (files: Record<string, string>, alive = true, env: Record<string, string> = { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }): DiscoveryIo => ({
  env, homedir: 'C:\\Users\\me', isProcessAlive: () => alive,
  readFile: async (path) => { const hit = Object.entries(files).find(([name]) => path.endsWith(name)); if (!hit) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return hit[1]; },
});
const connectionFile = (url = 'http://127.0.0.1:4173', pid = 1) => JSON.stringify({ app: 'agenverse', url, pid });

test('discovery reads the token and address the server wrote, and explains each way it can fail', async () => {
  const ok = await discoverConnection({}, io({ 'ide-token': `${TOKEN}\n`, 'ide-connection.json': connectionFile() }));
  assert.deepEqual([ok.url, ok.token], ['http://127.0.0.1:4173', TOKEN]);
  const missingToken = await discoverConnection({}, io({})).catch((error: ConnectionError) => error);
  assert.equal((missingToken as ConnectionError).code, 'not-installed');
  const noServer = await discoverConnection({}, io({ 'ide-token': TOKEN })).catch((error: ConnectionError) => error);
  assert.equal((noServer as ConnectionError).code, 'not-running');
  const stale = await discoverConnection({}, io({ 'ide-token': TOKEN, 'ide-connection.json': connectionFile() }, false)).catch((error: ConnectionError) => error);
  assert.equal((stale as ConnectionError).code, 'not-running', 'a file left behind by a stopped server is not trusted');
  const damaged = await discoverConnection({}, io({ 'ide-token': 'short' })).catch((error: ConnectionError) => error);
  assert.equal((damaged as ConnectionError).code, 'bad-token');
  const viaSetting = await discoverConnection({ token: TOKEN, serverUrl: 'http://localhost:5000' }, io({}));
  assert.equal(viaSetting.url, 'http://127.0.0.1:5000', 'localhost is rewritten because the server only accepts 127.0.0.1');
  assert.match((await discoverConnection({ dataDirectory: 'D:\\data' }, io({ 'ide-token': TOKEN, 'ide-connection.json': connectionFile('http://127.0.0.1:4180') }))).dataDirectory, /data$/);
});

test('the token is never sent anywhere except this computer', () => {
  for (const url of ['https://evil.example', 'http://evil.example:4173', 'http://192.168.1.5:4173', 'http://user:pass@127.0.0.1:4173', 'ftp://127.0.0.1', 'not a url']) {
    assert.throws(() => normalizeServerUrl(url), (error: unknown) => error instanceof ConnectionError && error.code === 'bad-address', url);
  }
  assert.equal(normalizeServerUrl('http://127.0.0.1:4173/'), 'http://127.0.0.1:4173');
});

test('the client sends the token, reads errors in plain words and streams snapshots', async () => {
  const calls: Array<{ url: string; method: string; auth: string | null; body: unknown }> = [];
  const snapshot: OfficeSnapshot = { cabins: [], sessionTasks: [], questions: [], approvals: [], activity: [] };
  const client = new AgenVerseClient({ url: 'http://127.0.0.1:4173', token: TOKEN }, async (url, init) => {
    const headers = new Headers(init?.headers);
    calls.push({ url, method: init?.method ?? 'GET', auth: headers.get('authorization'), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith('/api/cabins/stream')) return new Response(stream(`data: ${JSON.stringify(snapshot)}\n\n`, ': hi\n\ndata: not json\n\n'), { status: 200 });
    if (url.includes('/missing')) return new Response(JSON.stringify({ error: 'Cabin not found.' }), { status: 404 });
    return new Response(JSON.stringify({ id: 'm1', status: 'starting', sessions: [] }), { status: 202 });
  });
  assert.deepEqual(await client.startTask('c 1', 'Fix it'), { id: 'm1', status: 'starting', sessions: [] });
  assert.deepEqual(calls[0], { url: 'http://127.0.0.1:4173/api/cabins/c%201/missions', method: 'POST', auth: `Bearer ${TOKEN}`, body: { request: 'Fix it', images: [] } });
  await assert.rejects(client.raw('GET', '/missing'), (error: unknown) => error instanceof ApiError && error.status === 404 && error.message === 'Cabin not found.');
  const seen: OfficeSnapshot[] = [];
  const originalError = console.error;
  console.error = () => {};
  await client.stream((next) => seen.push(next), new AbortController().signal);
  console.error = originalError;
  assert.deepEqual(seen, [snapshot], 'a broken update is skipped, not fatal');
  await client.decideChanges('m 1', { decision: 'approve', paths: ['a.kt'], keepRest: true });
  assert.equal(calls.at(-1)?.url, 'http://127.0.0.1:4173/api/missions/m%201/changes');
  assert.deepEqual(calls.at(-1)?.body, { decision: 'approve', paths: ['a.kt'], keepRest: true });
  const unreachable = new AgenVerseClient({ url: 'http://127.0.0.1:1', token: TOKEN }, async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(unreachable.state(), (error: unknown) => error instanceof ApiError && error.status === 0 && /could not be reached/.test(error.message));
});

const agent = (id: string, parentId: string | null, depth: number, state: Agent['state'] = 'working'): Agent => ({ id, name: id, role: id, isChief: depth === 0, parentId, depth, state, activity: null, model: 'sonnet' });
const cabin = (id: string, status: Cabin['status'], extra: Partial<Cabin> = {}): Cabin => ({
  id, name: id, index: 0, color: '#fff', provider: 'copilot', chiefModel: null, maxCost: 'medium', mcpServers: [], workspace: { mode: 'none', path: null }, autoMode: false,
  missionId: status === 'idle' ? null : `m-${id}`, status, request: null, summary: null, report: null, error: null, changes: 0, warnings: [], questions: 0, approvals: 0, agents: [agent(`${id}-chief`, null, 0)], ...extra,
});
const approval = (id: string): Approval => ({ id, missionId: 'm', cabinId: 'c1', agentId: 'a', role: 'Dev', kind: 'shell', risk: 'command', title: 'Run a command', detail: '', createdAt: '' });
const snap = (cabins: Cabin[], approvals: Approval[] = [], sessionTasks: SessionTask[] = []): OfficeSnapshot => ({ cabins, sessionTasks, questions: [], approvals, activity: [] });

test('selectors: summary, agent tree order and which cabin a new task goes to', () => {
  const working = cabin('w', 'running'); const review = cabin('r', 'review', { changes: 2 }); const idle = cabin('i', 'idle');
  assert.deepEqual(summarize({ snapshot: snap([working, review, idle], [approval('a1')]) }), { working: 1, needsYou: 1, toReview: 1 });
  assert.deepEqual(summarize({ snapshot: null }), { working: 0, needsYou: 0, toReview: 0 });
  const tree = agentOrder([agent('chief', null, 0), agent('lead', 'chief', 1), agent('api', 'lead', 2), agent('review', 'chief', 1), agent('ui', 'lead', 2)]);
  assert.deepEqual(tree.map(({ agent: entry, depth }) => `${depth}:${entry.id}`), ['0:chief', '1:lead', '2:api', '2:ui', '1:review']);
  const onDisk = cabin('b', 'idle', { workspace: { mode: 'local', path: 'C:\\Work\\App', paths: ['C:\\Work\\App'] } });
  const snapshot = snap([working, idle, onDisk]);
  assert.equal(chooseCabin(snapshot, { folders: ['c:/work/app/src'] })?.id, 'b', 'the cabin that works on the open folder');
  assert.equal(chooseCabin(snapshot, { folders: ['/elsewhere'] })?.id, 'i', 'otherwise the first free cabin');
  assert.equal(chooseCabin(snapshot, { folders: [], preferred: 'B' })?.id, 'b', 'a preferred cabin wins, by name or id');
  assert.equal(chooseCabin(snap([working, review]), {}), undefined, 'busy cabins are never chosen');
  const session: SessionTask = { external: true, cabinId: 'ext-s1', sessionId: 's1', app: 'Android Studio', folder: 'axis', title: 't', name: 'axis', missionId: 'm9', status: 'running', request: 'x', summary: null, report: null, error: null, warnings: [], changes: 0, questions: 0, approvals: 0, autoMode: false, agents: [] };
  assert.deepEqual(taskViews(snap([idle], [], [session])).map((task) => [task.cabinId, task.app]), [['i', undefined], ['ext-s1', 'Android Studio']]);
});

function fakeApi(snapshots: OfficeSnapshot[], options: { failFirstHello?: boolean; version?: number } = {}): OfficeApi & { streams: number; release(): void } {
  let hello = 0; let release = () => {};
  const api = {
    streams: 0, release: () => release(),
    async hello() { hello += 1; if (options.failFirstHello && hello === 1) throw new ApiError(0, 'unreachable'); return { app: 'agenverse' as const, apiVersion: options.version ?? 1, authMode: 'local' as const, relay: false, sessionCommands: false }; },
    async state() { return snapshots[0] as OfficeSnapshot; },
    async sessions() { return []; },
    async stream(onSnapshot: (value: OfficeSnapshot) => void, signal: AbortSignal) {
      api.streams += 1;
      for (const next of snapshots.slice(1)) onSnapshot(next);
      await new Promise<void>((resolve) => { release = resolve; signal.addEventListener('abort', () => resolve()); });
    },
  };
  return api as unknown as OfficeApi & { streams: number; release(): void };
}

const until = async (check: () => boolean, label: string) => { for (let i = 0; i < 200 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5)); assert.ok(check(), label); };

test('the store connects, tells you what is new, and reconnects after a drop', async () => {
  const api = fakeApi([
    snap([cabin('c1', 'running'), cabin('c2', 'idle')]),
    snap([cabin('c1', 'running')], [approval('a1')]),
    snap([cabin('c1', 'review', { changes: 3, summary: '## Outcome\nDone.' })], [approval('a1')]),
  ], { failFirstHello: true });
  const events: OfficeEvent[] = [];
  const store = new OfficeStore({
    discover: async () => ({ url: 'http://127.0.0.1:1', token: TOKEN, dataDirectory: '' }), createClient: () => api,
    sleep: async () => {}, sessionsIntervalMs: 0,
  });
  store.onEvent.on((event) => events.push(event));
  store.start();
  await until(() => store.connected && store.state.snapshot?.cabins[0]?.status === 'review', 'connected and updated');
  assert.deepEqual(events.filter((event) => event.kind !== 'disconnected').map((event) => event.kind), ['connected', 'approval', 'finished'],
    'the first snapshot is silent; later approvals and finished tasks are announced once each');
  assert.equal(events.some((event) => event.kind === 'disconnected'), true, 'the first failed attempt was reported');
  const finished = events.find((event) => event.kind === 'finished');
  assert.deepEqual(finished?.kind === 'finished' && [finished.task.cabinId, finished.task.changes], ['c1', 3]);
  assert.deepEqual(summarize(store.state), { working: 0, needsYou: 1, toReview: 1 });
  api.release(); // the stream ends: the store must notice and reconnect
  await until(() => api.streams >= 2 && store.connected, 'reconnected');
  assert.equal(events.filter((event) => event.kind === 'approval').length, 1, 'approvals seen before the drop are not announced again');
  await store.stop();
  assert.equal(store.state.connection.phase === 'connected' || store.state.connection.phase === 'reconnecting', true);
  assert.throws(() => { void new OfficeStore({ discover: async () => { throw new Error('x'); }, createClient: () => api, sleep: async () => {} }).client; }, /not connected/);
});

test('the store explains setup problems instead of retrying blindly', async () => {
  const phases: string[] = [];
  const store = new OfficeStore({
    discover: async () => { throw new ConnectionError('not-installed', 'AgenVerse has not been started on this computer yet.', 'Start AgenVerse once.'); },
    createClient: () => fakeApi([snap([])]), sleep: async (_ms, signal) => { await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve())); }, sessionsIntervalMs: 0,
  });
  store.onDidChange.on((state) => phases.push(state.connection.phase));
  store.start();
  await until(() => store.state.connection.phase === 'setup', 'setup phase');
  assert.match(store.state.connection.hint ?? '', /Start AgenVerse once/);
  await store.stop();
  const old = new OfficeStore({ discover: async () => ({ url: 'http://127.0.0.1:1', token: TOKEN, dataDirectory: '' }), createClient: () => fakeApi([snap([])], { version: 2 }), sleep: async (_ms, signal) => { await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve())); }, sessionsIntervalMs: 0 });
  old.start();
  await until(() => old.state.connection.phase === 'setup', 'version mismatch');
  assert.match(old.state.connection.hint ?? '', /Update the AgenVerse extension/);
  await old.stop();
});

// ---- helpers that decide what is sent to the server and what is shown to the user ----
import { formatLogLine } from '../src/core/log.ts';
import { fitPrompt, MAX_PROMPT, parseTarget, refactorPrompt, relativeInside } from '../src/core/prompts.ts';
import { isAllowedRpc } from '../src/shared/protocol.ts';
import { reportMarkdown } from '../src/ui/reportDocument.ts';

test('a prompt with code context never goes over what the server accepts', () => {
  assert.equal(fitPrompt('Fix it', ''), 'Fix it');
  assert.equal(fitPrompt('  Fix it  ', 'Context: a.kt'), 'Fix it\n\nContext: a.kt');
  const long = fitPrompt('Explain this', 'x'.repeat(10_000));
  assert.ok(long.length <= MAX_PROMPT, `${long.length}`);
  assert.match(long, /\(shortened\)$/);
  assert.equal(fitPrompt('y'.repeat(5000), 'context').length, MAX_PROMPT, 'the request itself is never dropped for context');
});

test('"Cabin: task" picks the named cabin, and a colon in ordinary text does not', () => {
  const cabins = [{ id: 'cabin-1', name: 'Payments' }, { id: 'cabin-2', name: 'Mobile' }];
  assert.deepEqual(parseTarget('payments: fix refunds', cabins), { cabin: cabins[0], task: 'fix refunds' });
  assert.deepEqual(parseTarget('Mobile:add a screen', cabins), { cabin: cabins[1], task: 'add a screen' });
  assert.deepEqual(parseTarget('Note: this is not a cabin', cabins), { task: 'Note: this is not a cabin' });
  assert.deepEqual(parseTarget('fix the build', cabins), { task: 'fix the build' });
});

test('the webview can only reach the task API through the host', () => {
  const allowed: Array<[string, string]> = [['GET', '/api/missions'], ['POST', '/api/cabins/c1/missions'], ['GET', '/api/missions/m1/log'], ['POST', '/api/cabin-approvals/a1'], ['GET', '/api/external-sessions/s1'], ['DELETE', '/api/cabins/c1/memory'], ['GET', '/api/skills']];
  for (const [method, path] of allowed) assert.equal(isAllowedRpc(method, path), true, `${method} ${path}`);
  const refused: Array<[string, string]> = [['GET', '/api/admin/users'], ['POST', '/api/auth/logout'], ['GET', '/api/cabins/stream'], ['GET', '/api/missions/../admin'], ['GET', '/api/providers'], ['TRACE', '/api/missions'], ['GET', 'http://evil.example/api/missions'], ['GET', '/api/ide/hello'], ['GET', '/status.json'], ['GET', '/api/missions\\..']];
  for (const [method, path] of refused) assert.equal(isAllowedRpc(method, path), false, `${method} ${path}`);
});

test('the log shows each step on one line, with full detail only where it matters', () => {
  const entry = { n: 1, t: '2026-12-20T10:00:00Z', agentId: 'a', role: 'Developer', kind: 'tool', text: 'Using edit · a.kt', detail: 'Arguments: {...}' };
  assert.match(formatLogLine(entry), /Developer \[tool\] Using edit · a\.kt$/);
  assert.equal(formatLogLine(entry).includes('Arguments'), false);
  assert.match(formatLogLine({ ...entry, kind: 'error', text: 'edit failed', detail: 'line one\nline two' }), /edit failed\n {6}line one\n {6}line two$/);
  assert.match(formatLogLine({ ...entry, role: null, kind: 'mission', text: 'Started' }), /\[mission\] Started$/);
});

test('the report document explains what was asked, what happened and who did it, and defuses HTML', () => {
  const markdown = reportMarkdown({
    name: 'Payments', request: 'Fix <b>refunds</b>', status: 'review', error: null,
    summary: '## Outcome\nDone <script>alert(1)</script>\n\n## Needs your attention\n- Run tests',
    report: { status: 'review', durationMs: 125_000, agentCount: 2, agents: [{ role: 'Refund API developer', model: 'claude-haiku-4.5', state: 'done', result: 'Added the |endpoint|' }], tokens: { input: 1000, output: 500 }, tools: 9, approvals: 1, handoffs: 1, autoApprovals: 0, questions: 0, fileCount: 22, files: [{ path: 'a.kt', status: 'modified' }], warnings: ['MCP jira failed'], endedAt: '' },
  });
  assert.match(markdown, /^# Payments: Changes to review/);
  assert.match(markdown, /> Fix &lt;b>refunds&lt;\/b>/);
  assert.match(markdown, /2 min · 2 helper agents · 22 files changed · 1 approval · 1 hand-off · 1,500 tokens/);
  assert.equal(markdown.includes('<script>'), false);
  assert.match(markdown, /\| Refund API developer \| haiku-4\.5 \| Done: Added the \\\|endpoint\\\| \|/);
  assert.match(markdown, /- `a\.kt` \(modified\)\n- …and 21 more/);
  assert.match(markdown, /> ⚠ MCP jira failed/);
  assert.match(reportMarkdown({ name: 'X', request: null, status: 'failed', summary: null, report: null, error: 'Boom' }), /\*\*Error:\*\* Boom\n\n_The lead agent did not write a report\._/);
});

// ---- timeouts: a live connection that stops talking must be noticed, not waited on forever ----
test('a live stream that goes silent is abandoned, so the extension reconnects', async () => {
  const hangs = new ReadableStream<Uint8Array>({ start() { /* never sends, never closes */ } });
  const client = new AgenVerseClient({ url: "http://127.0.0.1:4173", token: TOKEN }, async () => new Response(hangs, { status: 200 }), 300);
  const started = Date.now();
  await assert.rejects(client.stream(() => {}, new AbortController().signal), /silent|no data/i);
  assert.ok(Date.now() - started < 5000, "gave up within the watchdog window");
});

test('keep-alive comments count as proof the connection is alive', async () => {
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({ start(controller) { controllerRef = controller; } });
  const client = new AgenVerseClient({ url: "http://127.0.0.1:4173", token: TOKEN }, async () => new Response(body, { status: 200 }), 150);
  const seen: unknown[] = [];
  const done = client.stream((next) => seen.push(next), new AbortController().signal);
  const enc = new TextEncoder();
  for (let i = 0; i < 3; i += 1) { controllerRef?.enqueue(enc.encode(': keep-alive\n\n')); await new Promise((resolve) => setTimeout(resolve, 20)); }
  controllerRef?.enqueue(enc.encode('data: {"cabins":[],"sessionTasks":[],"questions":[],"approvals":[],"activity":[]}\n\n'));
  controllerRef?.close();
  await done;
  assert.equal(seen.length, 1);
});

test('a file is found inside its project folder, whatever the slashes or case, and never outside it', () => {
  assert.equal(relativeInside('C:\\Work\\App', 'C:\\Work\\App\\src\\Main.kt'), 'src/Main.kt');
  assert.equal(relativeInside('c:/work/app/', 'C:/Work/App/a.ts'), 'a.ts');
  assert.equal(relativeInside('C:\\Work\\App', 'C:\\Work\\App2\\x.kt'), null, 'a sibling folder with the same prefix is not inside');
  assert.equal(relativeInside('C:\\Work\\App', 'C:\\Work\\App'), null, 'the folder itself is not a file inside it');
  assert.equal(relativeInside('C:\\Work\\App', 'C:\\Other\\x.kt'), null);
  assert.equal(relativeInside('C:\\Work\\App', 'C:\\Work\\App\\..\\secret.txt'), null, 'parent references are refused');
});

test('the refactoring task names the file, asks for a full read, and stays inside the prompt limit', () => {
  const prompt = refactorPrompt('src/Main.kt', 'App');
  assert.match(prompt, /"src\/Main\.kt" in the project folder "App"/);
  assert.match(prompt, /Read the whole file first/);
  assert.match(prompt, /without changing behaviour or any public name/);
  assert.match(prompt, /doc comment for every exported or public item/);
  assert.ok(prompt.length < MAX_PROMPT);
});
