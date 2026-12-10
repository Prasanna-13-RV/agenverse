import assert from 'node:assert/strict';
import test from 'node:test';
import { RemoteOffice, remoteSnapshot } from '../server/remote-office.mjs';

function fixture() {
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
      if (key === 'prompt' && typeof item !== 'string') delete data[key];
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
  const office = new RemoteOffice({ db, engine, officeId: 'test', authorize: async (uid) => uid === 'approved' });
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
