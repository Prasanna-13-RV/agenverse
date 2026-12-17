import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { RemoteOffice, remotePending, remoteSessions, remoteSnapshot } from '../server/remote-office.mjs';
import { CameraBridge } from '../server/camera-bridge.mjs';

function fixture(options = {}) {
  const documents = new Map();
  function reference(path) {
    return {
      id: path.split('/').pop(),
      collection: (name) => collection(`${path}/${name}`),
      update: async (value) => update(path, value),
      delete: async () => { documents.delete(path); },
      path,
    };
  }
  function collection(path) {
    return { doc: (id) => reference(`${path}/${id}`) };
  }
  function update(path, value) {
    const data = documents.get(path) || {};
    for (const [key, item] of Object.entries(value)) {
      if ((key === 'prompt' || key === 'text') && typeof item !== 'string') delete data[key];
      else data[key] = item;
    }
    documents.set(path, data);
  }
  const db = {
    collection,
    runTransaction: async (fn) => fn({
      get: async (ref) => ({ data: () => documents.get(ref.path) }),
      set: (ref, value) => documents.set(ref.path, value),
      update: (ref, value) => update(ref.path, value),
      delete: (ref) => documents.delete(ref.path),
    }),
  };
  const calls = [];
  const engine = { startMission: async (...args) => { calls.push(args); }, snapshot: () => ({ cabins: [] }) };
  const office = new RemoteOffice({ db, engine, officeId: 'test', authorize: async (uid) => uid === 'approved', ...options });
  const request = office.prompts.doc('request');
  documents.set(office.state.path, { instanceId: office.instanceId, updatedAt: { toMillis: () => Date.now() } });
  return { office, request, documents, calls };
}

test('remote state omits prompts, workspace paths, activity and results', () => {
  const state = remoteSnapshot({
    cabins: [{
      id: 'one', name: 'Cabin 1', index: 0, color: '#ffffff', status: 'running',
      questions: 0, approvals: 0, changes: 0, request: 'private prompt', workspace: { path: 'private path' },
      agents: [{ id: 'a', role: 'Chief', isChief: true, parentId: null, depth: 0, state: 'working', activity: 'private activity', result: 'private result' }],
    }],
    activity: [{ text: 'private log' }],
  });
  const serialized = JSON.stringify(state);
  assert.equal(serialized.includes('private'), false);
  assert.equal(state.cabins[0].agents[0].state, 'working');
});

test('a fresh prompt is claimed once, erased and sent to the local engine', async () => {
  const { office, request, documents, calls } = fixture();
  documents.set(request.path, { status: 'queued', uid: 'approved', email: 'approved@worldline.com', instanceId: office.instanceId, cabinId: 'one', prompt: 'Do work', expiresAt: { toMillis: () => Date.now() + 10_000 } });
  await Promise.all([office.processPrompt(request), office.processPrompt(request)]);
  await office.processPrompt(request);
  assert.deepEqual(calls, [['one', 'Do work', [], 'mobile']]);
  assert.equal(documents.get(request.path).status, 'started');
  assert.equal('prompt' in documents.get(request.path), false);
});

test('expired or previous-instance prompts are rejected without execution', async () => {
  for (const [instanceId, expiry] of [['old-instance', 10_000], ['current', -1]]) {
    const { office, request, documents, calls } = fixture();
    documents.set(request.path, { status: 'queued', uid: 'approved', email: 'approved@worldline.com', instanceId: instanceId === 'current' ? office.instanceId : instanceId, cabinId: 'one', prompt: 'Do work', expiresAt: { toMillis: () => Date.now() + expiry } });
    await office.processPrompt(request);
    assert.equal(documents.get(request.path).status, 'rejected');
    assert.equal('prompt' in documents.get(request.path), false);
    assert.equal(calls.length, 0);
  }
});

test('a failed task start is reported without exposing the error', async () => {
  const { office, request, documents } = fixture();
  documents.set(request.path, { status: 'queued', uid: 'approved', email: 'approved@worldline.com', instanceId: office.instanceId, cabinId: 'one', prompt: 'Do work', expiresAt: { toMillis: () => Date.now() + 10_000 } });
  office.engine.startMission = async () => { throw new Error('test failure'); };
  await office.processPrompt(request);
  assert.equal(documents.get(request.path).status, 'rejected');
  assert.equal('prompt' in documents.get(request.path), false);
});

test('a lost status update does not retry or report an already started task as rejected', async () => {
  const { office, request, documents, calls } = fixture();
  documents.set(request.path, { status: 'queued', uid: 'approved', email: 'approved@worldline.com', instanceId: office.instanceId, cabinId: 'one', prompt: 'Do work', expiresAt: { toMillis: () => Date.now() + 10_000 } });
  request.update = async () => { throw new Error('test disconnected'); };
  await office.processPrompt(request);
  await office.processPrompt(request);
  assert.equal(calls.length, 1);
  assert.equal(documents.get(request.path).status, 'claimed');
});

test('a second live desktop cannot take over an office', async () => {
  const { office, documents } = fixture();
  documents.set(office.state.path, { instanceId: 'other-desktop', updatedAt: { toMillis: () => Date.now() } });
  await assert.rejects(office.publish(), /Another desktop/);
});

test('a desktop that lost its lease does not reject another desktop’s prompts', async () => {
  const { office, request, documents, calls } = fixture();
  documents.set(office.state.path, { instanceId: 'new-desktop', updatedAt: { toMillis: () => Date.now() } });
  documents.set(request.path, { status: 'queued', uid: 'approved', instanceId: 'new-desktop', cabinId: 'one', prompt: 'Do work', expiresAt: { toMillis: () => Date.now() + 10_000 } });
  await office.processPrompt(request);
  assert.equal(documents.get(request.path).status, 'queued');
  assert.equal(calls.length, 0);
});

test('unchanged agent state does not cause extra Firestore writes', async () => {
  const { office } = fixture();
  let transactions = 0;
  const runTransaction = office.db.runTransaction;
  office.db.runTransaction = async (fn) => { transactions += 1; return runTransaction(fn); };
  await office.publish();
  await office.publish();
  assert.equal(transactions, 1);
});

test('changes during relay startup are published after the initial snapshot', async () => {
  const { office } = fixture();
  let listener;
  let subscribed = false;
  office.engine.onChange = (callback) => {
    subscribed = true;
    listener = callback;
    return () => { subscribed = false; };
  };
  office.prompts.where = () => ({ onSnapshot: () => () => {} });
  office.commands.where = () => ({ onSnapshot: () => () => {} });
  let state = 'idle';
  const published = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  office.publish = async () => {
    published.push(state);
    if (published.length === 1) await gate;
    office.lastWrite = Date.now() - 2_000;
  };
  const started = office.start();
  assert.equal(subscribed, true);
  state = 'working';
  listener();
  release();
  await started;
  try {
    for (let attempt = 0; published.length < 2 && attempt < 100; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(published, ['idle', 'working']);
  } finally {
    await office.stop();
  }
  assert.equal(subscribed, false);
});

test('failed relay startup unsubscribes from engine changes', async () => {
  const { office } = fixture();
  let subscribed = false;
  office.engine.onChange = () => { subscribed = true; return () => { subscribed = false; }; };
  office.publish = async () => { throw new Error('test startup failure'); };
  await assert.rejects(office.start(), /test startup failure/);
  assert.equal(subscribed, false);
});

test('revoked users cannot start remote tasks even if their prompt was queued', async () => {
  const { office, request, documents, calls } = fixture();
  documents.set(request.path, { status: 'queued', uid: 'revoked', email: 'revoked@worldline.com', instanceId: office.instanceId, cabinId: 'one', prompt: 'Do work', expiresAt: { toMillis: () => Date.now() + 10_000 } });
  await office.processPrompt(request);
  assert.equal(calls.length, 0);
  assert.equal(documents.get(request.path).status, 'rejected');
  assert.equal('prompt' in documents.get(request.path), false);
});

test('a prompt without its requester email is rejected', async () => {
  const { office, request, documents, calls } = fixture();
  documents.set(request.path, { status: 'queued', uid: 'approved', instanceId: office.instanceId,
    cabinId: 'one', prompt: 'Do work', expiresAt: { toMillis: () => Date.now() + 10_000 } });
  await office.processPrompt(request);
  assert.equal(calls.length, 0);
  assert.equal(documents.get(request.path).status, 'rejected');
});

test('guest shares use expiring unguessable links and can be rotated or revoked', async () => {
  const { office, documents } = fixture();
  const first = await office.createShare('https://office.example.test');
  const firstToken = new URL(first.url).hash.split('.')[1];
  assert.match(firstToken, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(first.expiresAt > Date.now());
  const firstPath = office.shares.doc(firstToken).path;
  assert.ok(documents.has(firstPath));
  const second = await office.createShare('https://office.example.test');
  const secondPath = office.shares.doc(new URL(second.url).hash.split('.')[1]).path;
  assert.notEqual(first.url, second.url);
  assert.equal(documents.has(firstPath), false);
  assert.ok(documents.has(secondPath));
  await office.revokeShare();
  assert.equal(documents.has(secondPath), false);
});

test('share URL configuration errors are actionable client errors', () => {
  const { office } = fixture();
  assert.throws(() => office.createShare(undefined), (error) =>
    error.status === 400 && /AGENVERSE_REMOTE_PUBLIC_URL/.test(error.message));
  assert.throws(() => office.createShare('http://example.test'), (error) =>
    error.status === 400 && /HTTPS/.test(error.message));
});

const soon = () => ({ toMillis: () => Date.now() + 10_000 });
const now = () => ({ toMillis: () => Date.now() });

test('phone commands lock the laptop and answer approvals and questions', async () => {
  let locks = 0;
  const { office, documents } = fixture({ lock: async () => { locks += 1; } });
  const decisions = [];
  office.engine.decideApproval = (id, decision) => decisions.push(['decide', id, decision]);
  office.engine.answerQuestion = (id, body) => decisions.push(['answer', id, body.answer]);
  const commands = [
    ['lock', { action: 'lock', targetId: '' }],
    ['ok', { action: 'approve', targetId: 'approval-1' }],
    ['answer', { action: 'answer', targetId: 'question-1', text: 'Use option B' }],
  ];
  for (const [id, body] of commands) {
    const ref = office.commands.doc(id);
    documents.set(ref.path, { status: 'queued', uid: 'approved', email: 'a@worldline.com', instanceId: office.instanceId, expiresAt: soon(), ...body });
    await office.processCommand(ref);
    assert.equal(documents.get(ref.path).status, 'done');
    assert.equal('text' in documents.get(ref.path), false);
  }
  assert.equal(locks, 1);
  assert.deepEqual(decisions, [['decide', 'approval-1', 'approve'], ['answer', 'question-1', 'Use option B']]);
});

test('invalid, unauthorized or failing phone commands are rejected', async () => {
  let locks = 0;
  const { office, documents } = fixture({ lock: async () => { locks += 1; } });
  office.engine.decideApproval = () => { throw new Error('That approval is no longer pending.'); };
  const cases = [
    { action: 'lock', uid: 'revoked' },
    { action: 'lock', expiresAt: { toMillis: () => Date.now() - 1 } },
    { action: 'lock', instanceId: 'old-instance' },
    { action: 'shutdown' },
    { action: 'answer', targetId: 'question-1', text: '   ' },
    { action: 'approve', targetId: 'stale' },
  ];
  for (const [index, body] of cases.entries()) {
    const ref = office.commands.doc(`c${index}`);
    documents.set(ref.path, { status: 'queued', uid: 'approved', email: 'a@worldline.com', instanceId: office.instanceId, targetId: '', expiresAt: soon(), ...body });
    await office.processCommand(ref);
    assert.equal(documents.get(ref.path).status, 'rejected', JSON.stringify(body));
  }
  assert.equal(locks, 0);
  assert.match(documents.get(office.commands.doc('c5').path).error, /no longer pending/);
});

test('lock is refused when the laptop has it turned off', async () => {
  const { office, documents } = fixture();
  const ref = office.commands.doc('lock');
  documents.set(ref.path, { status: 'queued', uid: 'approved', email: 'a@worldline.com', instanceId: office.instanceId, action: 'lock', targetId: '', expiresAt: soon() });
  await office.processCommand(ref);
  assert.equal(documents.get(ref.path).status, 'rejected');
  assert.equal(office.features().lock, false);
});

test('only the owner can link or unlink Telegram from the phone', async () => {
  const links = [];
  const telegram = { username: 'agen_bot', state: () => 'ready', allowLink: (hash) => links.push(hash), unlink: async () => links.push('unlink') };
  const { office, documents } = fixture({ telegram, isOwner: async (uid) => uid === 'owner' });
  assert.deepEqual([office.features().telegram, office.features().telegramBot], ['ready', 'agen_bot']);
  const hash = 'a'.repeat(64);
  const run = async (id, body) => {
    const ref = office.commands.doc(id);
    documents.set(ref.path, { status: 'queued', uid: 'approved', email: 'a@worldline.com', instanceId: office.instanceId, targetId: hash, expiresAt: soon(), ...body });
    await office.processCommand(ref);
    return documents.get(ref.path);
  };
  assert.equal((await run('editor', { action: 'telegram-link' })).status, 'rejected');
  assert.deepEqual(links, []);
  authorizeOwner(office);
  assert.equal((await run('link', { action: 'telegram-link', uid: 'owner' })).status, 'done');
  assert.equal((await run('unlink', { action: 'telegram-unlink', uid: 'owner', targetId: 'telegram' })).status, 'done');
  assert.deepEqual(links, [hash, 'unlink']);
  const { office: noBot, documents: noBotDocs } = fixture({ isOwner: async () => true });
  const ref = noBot.commands.doc('x');
  noBotDocs.set(ref.path, { status: 'queued', uid: 'approved', email: 'a@worldline.com', instanceId: noBot.instanceId, action: 'telegram-link', targetId: hash, expiresAt: soon() });
  await noBot.processCommand(ref);
  assert.match(noBotDocs.get(ref.path).error, /AGENVERSE_TELEGRAM_BOT_TOKEN/);
});

function authorizeOwner(office) {
  const authorize = office.authorize;
  office.authorize = async (uid, ...rest) => uid === 'owner' || authorize(uid, ...rest);
}

test('pending items sent to the phone are limited and trimmed', () => {
  const pending = remotePending({
    approvals: Array.from({ length: 15 }, (_, i) => ({ id: `a${i}`, cabinId: 'one', role: 'Coder', kind: 'shell', risk: 'high', title: 'x'.repeat(500), detail: 'y'.repeat(5000), path: 'C:/private' })),
    questions: Array.from({ length: 15 }, (_, i) => ({ id: `q${i}`, cabinId: 'one', role: 'Chief', question: 'q'.repeat(2000), choices: Array(20).fill('c'.repeat(300)) })),
  });
  assert.equal(pending.length, 20);
  assert.equal(pending[0].title.length, 200);
  assert.equal(pending[0].detail.length, 600);
  assert.equal('path' in pending[0], false);
  assert.equal(pending[15].choices.length, 8);
  assert.equal(pending[15].choices[0].length, 120);
});

function cameraFixture(isOwner) {
  const calls = [];
  const camera = {
    enabled: true, connected: true,
    startLive: async (body) => { calls.push(['live', body.sessionId]); return 'answer-sdp'; },
    photo: async () => { calls.push(['photo']); return 'data:image/jpeg;base64,AAAA'; },
    endLive: (id) => calls.push(['end', id]),
  };
  const result = fixture({ camera, isOwner: async (uid) => isOwner && uid === 'owner' });
  return { ...result, calls };
}

test('only the owner gets a live camera answer or a photo', async () => {
  const { office, documents, calls } = cameraFixture(true);
  const live = { uid: 'owner', email: 'o@worldline.com', instanceId: office.instanceId, sessionId: 's1', offer: 'offer-sdp', status: 'requested', updatedAt: now() };
  documents.set(office.cameraLive.path, live);
  await office.handleLive(live);
  await office.handleLive(live);
  assert.equal(documents.get(office.cameraLive.path).status, 'answered');
  assert.equal(documents.get(office.cameraLive.path).answer, 'answer-sdp');
  const photo = { uid: 'owner', email: 'o@worldline.com', instanceId: office.instanceId, requestId: 'p1', status: 'requested', updatedAt: now() };
  documents.set(office.cameraPhoto.path, photo);
  await office.handlePhoto(photo);
  assert.equal(documents.get(office.cameraPhoto.path).status, 'ready');
  assert.deepEqual(calls, [['live', 's1'], ['photo']]);
});

test('camera requests from non-owners, stale requests or old laptops are refused', async () => {
  const { office, documents, calls } = cameraFixture(false);
  const live = { uid: 'owner', email: 'o@worldline.com', instanceId: office.instanceId, sessionId: 's1', offer: 'offer-sdp', status: 'requested', updatedAt: now() };
  documents.set(office.cameraLive.path, live);
  await office.handleLive(live);
  assert.equal(documents.get(office.cameraLive.path).status, 'failed');
  assert.match(documents.get(office.cameraLive.path).error, /owner/);
  for (const stale of [{ updatedAt: { toMillis: () => Date.now() - 120_000 } }, { instanceId: 'old' }]) {
    const photo = { uid: 'owner', email: 'o@worldline.com', instanceId: office.instanceId, requestId: `p${Math.random()}`, status: 'requested', updatedAt: now(), ...stale };
    documents.set(office.cameraPhoto.path, photo);
    await office.handlePhoto(photo);
    assert.equal(documents.get(office.cameraPhoto.path).status, 'requested');
  }
  assert.equal(calls.filter(([kind]) => kind !== 'end').length, 0);
});

function page() {
  const response = new EventEmitter();
  response.messages = [];
  response.writeHead = () => {};
  response.write = (line) => { if (line.startsWith('data: ')) response.messages.push(JSON.parse(line.slice(6))); };
  return response;
}

test('camera bridge needs an open laptop page and sends requests to the newest one', async () => {
  await assert.rejects(new CameraBridge({ enabled: false }).photo({ viewer: 'o' }), /turned off/);
  const bridge = new CameraBridge({ enabled: true });
  await assert.rejects(bridge.photo({ viewer: 'o' }), /Open AgenVerse/);
  const older = page();
  const newer = page();
  bridge.attach(older);
  bridge.attach(newer);
  const pending = bridge.photo({ viewer: 'o' });
  const request = newer.messages.find((message) => message.type === 'photo');
  assert.ok(request);
  assert.equal(older.messages.some((message) => message.type === 'photo'), false);
  bridge.reply(request.id, { image: 'data:image/jpeg;base64,AAAA' });
  assert.equal(await pending, 'data:image/jpeg;base64,AAAA');
  const failing = bridge.photo({ viewer: 'o' });
  bridge.reply(newer.messages.at(-1).id, { error: 'Camera permission denied' });
  await assert.rejects(failing, /permission denied/);
  older.emit('close');
  newer.emit('close');
  assert.equal(bridge.connected, false);
  bridge.close();
});

test('closing the last laptop page ends live video', async () => {
  const bridge = new CameraBridge({ enabled: true });
  const ended = [];
  bridge.onLiveEnd = (id) => ended.push(id);
  const tab = page();
  bridge.attach(tab);
  const live = bridge.startLive({ sessionId: 's1', offer: 'o', viewer: 'v' });
  bridge.reply(tab.messages.find((message) => message.type === 'live').id, { answer: 'a' });
  assert.equal(await live, 'a');
  tab.emit('close');
  assert.deepEqual(ended, ['s1']);
  assert.equal(bridge.live, null);
});
test('laptop app sessions reach the phone with their folder name only, plus follow-up status and report', () => {
  const sessions = remoteSessions([
    { id: 'as-1', title: 'Fix tests', client: 'copilot-intellij', state: 'idle', cwd: 'C:\\Users\\me\\private\\nexo-application', lastActivity: 'User: secret prompt' },
    { id: 'vs-2', title: 'Refactor', client: 'vscode-agent-host', state: 'working', cwd: '/home/me/private/web' },
  ], [
    { sessionId: 'vs-2', status: 'running', request: 'Add tests', changes: 0, agents: [{ id: 'm-chief', role: 'VS Code Copilot', state: 'working', activity: 'private activity' }] },
    { sessionId: 'gone', app: 'Android Studio', folder: 'axis', title: 'Old', status: 'review', changes: 2, summary: '## Outcome\nFixed.', report: { durationMs: 1000, agentCount: 0, fileCount: 2, tokens: { input: 5, output: 5 } } },
  ]);
  const serialized = JSON.stringify(sessions);
  assert.equal(serialized.includes('private'), false, 'full paths and activity stay on the laptop');
  assert.equal(serialized.includes('secret'), false);
  assert.deepEqual(sessions.map((item) => [item.id, item.folder, item.state, item.canPrompt]), [
    ['as-1', 'nexo-application', 'idle', true], ['vs-2', 'web', 'working', false], ['gone', 'axis', 'closed', false],
  ]);
  assert.equal(sessions[1].task.status, 'running');
  assert.deepEqual(sessions[2].task.report, { summary: '## Outcome\nFixed.', error: '', durationMs: 1000, agentCount: 0, fileCount: 2, tokens: 10, approvals: 0 });
});

test('finished task reports go to approved phones but never to guest share views', () => {
  const local = { cabins: [{ id: 'one', name: 'Cabin 1', index: 0, color: '#fff', status: 'completed', questions: 0, approvals: 0, changes: 0, summary: '## Outcome\nShipped.', report: { durationMs: 5, agentCount: 1, fileCount: 0, tokens: { input: 1, output: 1 } }, agents: [] }], activity: [] };
  assert.equal(remoteSnapshot(local, { chat: true }).cabins[0].report.summary, '## Outcome\nShipped.');
  assert.equal(JSON.stringify(remoteSnapshot(local)).includes('Shipped'), false);
});

test('a phone prompt for an idle laptop session is sent to that session, and a closed session is rejected', async () => {
  const continued = [];
  const open = { id: 'abcdef12-3456', client: 'copilot-intellij', state: 'idle', cwd: 'C:\\work\\nexo' };
  const { office, request, documents, calls } = fixture({ externalSessions: { list: async () => [open], get: async (id) => (id === open.id ? open : null) } });
  office.engine.promptExternalSession = async (...args) => { continued.push(args); };
  const queue = (cabinId) => documents.set(request.path, { status: 'queued', uid: 'approved', email: 'approved@worldline.com', instanceId: office.instanceId, cabinId, prompt: 'Add a test', expiresAt: { toMillis: () => Date.now() + 10_000 } });
  queue('ext-abcdef12-3456');
  await office.processPrompt(request);
  assert.deepEqual(continued, [[open, 'Add a test', 'mobile']]);
  assert.equal(calls.length, 0, 'no AgenVerse cabin task was started');
  assert.equal(documents.get(request.path).status, 'started');
  queue('ext-closed-session-1');
  await office.processPrompt(request);
  assert.equal(documents.get(request.path).status, 'rejected');
  assert.equal(continued.length, 1);
});
