import assert from 'node:assert/strict';
import test from 'node:test';
import { buildChain } from '../src/delegation.js';
import { remoteSnapshot } from '../server/remote-office.mjs';

const log = [
  { n: 1, kind: 'mission', text: 'Task started' },
  { n: 2, kind: 'agent', role: 'Chief', text: 'Created Jira using gpt: need tickets' },
  { n: 3, kind: 'coordination', text: 'Jira → Chief: found 3 tickets' },
  { n: 4, kind: 'agent', role: 'Chief', text: 'Created Analytics using gpt: analyse' },
  { n: 5, kind: 'agent', role: 'Analytics', text: 'Created Code Maker using gpt: build' },
  { n: 6, kind: 'coordination', text: 'Code Maker → Code Review: please review' },
  { n: 7, kind: 'coordination', text: 'Code Review → Analytics: approved' },
  { n: 8, kind: 'coordination', text: 'Analytics → Chief: done' },
];

test('delegation chain follows creations and hand-offs in order', () => {
  assert.deepEqual(buildChain(log), ['Chief', 'Jira', 'Chief', 'Analytics', 'Code Maker', 'Code Review', 'Analytics', 'Chief']);
  assert.deepEqual(buildChain([{ kind: 'tool', text: 'x → y: z' }]), []);
});

test('remote state carries only role names of the delegation chain', () => {
  const state = remoteSnapshot({
    cabins: [{ id: 'c', name: 'C', index: 0, color: '#fff', status: 'running', questions: 0, approvals: 0, changes: 0, missionId: 'm1', agents: [] }],
    activity: [
      { cabinId: 'c', missionId: 'm1', t: '2026-01-01T00:00:01Z', kind: 'agent', role: 'Chief', text: 'Created Jira using x: secret reason' },
      { cabinId: 'c', missionId: 'old', t: '2026-01-01T00:00:00Z', kind: 'agent', role: 'Chief', text: 'Created Old using x: y' },
    ],
  });
  assert.deepEqual(state.cabins[0].chain, ['Chief', 'Jira']);
  assert.equal(JSON.stringify(state).includes('secret'), false);
});

test('chat lines are published only when requested, capped and without details', () => {
  const activity = Array.from({ length: 40 }, (_, i) => ({
    cabinId: 'c', missionId: 'm1', n: i + 1, t: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z`,
    kind: i === 5 ? 'usage' : 'message', role: 'Chief', text: `line ${i} ${'x'.repeat(300)}`, hasDetail: true,
  }));
  activity.push({ cabinId: 'c', missionId: 'old', n: 1, t: '2026-01-01T00:01:00Z', kind: 'message', role: 'Old', text: 'old mission' });
  const source = { cabins: [{ id: 'c', name: 'C', index: 0, color: '#fff', status: 'running', questions: 0, approvals: 0, changes: 0, missionId: 'm1', agents: [] }], activity };
  assert.equal('chat' in remoteSnapshot(source).cabins[0], false);
  const chat = remoteSnapshot(source, { chat: true }).cabins[0].chat;
  assert.equal(chat.length, 30);
  assert.equal(chat.at(-1).n, 40);
  assert.ok(chat.every((line) => line.text.length <= 240 && line.kind === 'message' && Object.keys(line).sort().join() === 'kind,n,role,t,text'));
});
