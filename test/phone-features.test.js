import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outcomeLine, PushNotifier, pushEvents } from '../server/push-notifier.mjs';
import { RemoteOffice, remoteReview } from '../server/remote-office.mjs';
import { summarizeUsage } from '../src/usage.js';
import { sharePrompt } from '../src/report-text.js';

const cabin = (status, extra = {}) => ({ id: 'c1', name: 'Cabin 1', missionId: 'm1', status, summary: null, request: 'Fix tests', ...extra });

test('push alerts fire once for new approvals, questions and finished tasks, with the report outcome', () => {
  const memory = (snapshot) => ({ ids: new Set([...(snapshot.approvals || []), ...(snapshot.questions || [])].map((item) => item.id)), status: new Map(snapshot.cabins.map((entry) => [entry.id, { missionId: entry.missionId, status: entry.status }])) });
  const running = { cabins: [cabin('running')], approvals: [], questions: [] };
  const waiting = { ...running, approvals: [{ id: 'a1', cabinId: 'c1', role: 'Developer', title: 'Run a command' }] };
  assert.deepEqual(pushEvents(memory(running), waiting).map((event) => event.title), ['Cabin 1 needs your approval']);
  assert.deepEqual(pushEvents(memory(waiting), waiting), [], 'nothing new, nothing sent');
  const done = { cabins: [cabin('review', { summary: '## Outcome\nThe **tests** pass now.\n\n## Changes\n- a.kt' })], approvals: [], questions: [] };
  const [finished] = pushEvents(memory(running), done);
  assert.equal(finished.title, 'Cabin 1 finished: changes to review');
  assert.equal(finished.body, 'The tests pass now.');
  assert.deepEqual(pushEvents(memory(done), { cabins: [cabin('completed')] }), [], 'applying the changes later is not a second alert');
  const session = { cabins: [], sessionTasks: [{ cabinId: 'ext-s1', name: 'axis (Android Studio)', missionId: 'm2', status: 'running' }] };
  const sessionDone = { cabins: [], sessionTasks: [{ ...session.sessionTasks[0], status: 'failed', error: 'Copy failed' }] };
  const before = { ids: new Set(), status: new Map([['ext-s1', { missionId: 'm2', status: 'running' }]]) };
  assert.deepEqual(pushEvents(before, sessionDone).map((event) => [event.title, event.body]), [['axis (Android Studio) failed', 'Copy failed']]);
  assert.equal(outcomeLine('Plain text answer'), 'Plain text answer');
});

test('the push notifier sends encrypted alerts to subscribed phones and drops expired subscriptions', async () => {
  let snapshot = { cabins: [cabin('running')], approvals: [], questions: [] };
  let listener;
  const engine = { snapshot: () => snapshot, onChange: (fn) => { listener = fn; return () => {}; } };
  const sent = [];
  const deleted = [];
  const notifier = new PushNotifier({ engine, keys: { publicKey: 'pub', privateKey: 'priv' }, subject: 'https://phone.example', send: async (subscription, payload, options) => {
    sent.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload), subject: options.vapidDetails.subject });
    if (subscription.endpoint.includes('gone')) throw Object.assign(new Error('Gone'), { statusCode: 410 });
  } });
  notifier.attach({
    onSnapshot: (next) => { next({ docs: [
      { id: 'u1', data: () => ({ endpoint: 'https://push.example/a', p256dh: 'k', auth: 'x' }) },
      { id: 'u2', data: () => ({ endpoint: 'https://push.example/gone', p256dh: 'k', auth: 'x' }) },
      { id: 'u3', data: () => ({ endpoint: 'http://insecure', p256dh: 'k', auth: 'x' }) },
    ] }); return () => {}; },
    doc: (id) => ({ delete: async () => { deleted.push(id); } }),
  });
  listener();
  snapshot = { ...snapshot, questions: [{ id: 'q1', cabinId: 'c1', role: 'Chief', question: 'Which branch?' }] };
  assert.equal(notifier.check().length, 1);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sent.map((entry) => entry.endpoint).sort(), ['https://push.example/a', 'https://push.example/gone']);
  assert.equal(sent[0].payload.title, 'Cabin 1 has a question');
  assert.equal(sent[0].subject, 'https://phone.example');
  assert.deepEqual(deleted, ['u2']);
  assert.equal(notifier.subscriptions.size, 1);
});

test('phone review carries trimmed diffs and applies or discards staged changes only when enabled', async () => {
  const review = remoteReview('m1', [
    { path: 'a.kt', status: 'modified', diff: '@@ -1 +1 @@\n-a\n+b' },
    { path: 'big.kt', status: 'modified', diff: 'x'.repeat(5000) },
    { path: 'img.png', status: 'added', binary: true, diff: null },
  ]);
  assert.equal(review.count, 3);
  assert.equal(review.files[0].diff, '@@ -1 +1 @@\n-a\n+b');
  assert.match(review.files[1].diff, /diff shortened/);
  assert.ok(review.files[1].diff.length < 3200);
  assert.equal(review.files[2].binary, true);

  const decisions = [];
  const engine = { snapshot: () => ({ cabins: [] }), decideChanges: async (id, body) => { decisions.push([id, body]); return { applied: ['a.kt'], conflicts: body.paths ? [{ path: 'b.kt' }] : [], skipped: [] }; } };
  const db = { collection: () => ({ doc: () => ({ collection: () => ({ doc: () => ({}) }) }) }) };
  const off = new RemoteOffice({ db, engine, officeId: 'test' });
  await assert.rejects(off.runCommand({ action: 'apply-changes', targetId: 'm1' }), /AGENVERSE_REMOTE_REVIEW=1/);
  const on = new RemoteOffice({ db, engine, officeId: 'test', review: true });
  on.schedule = () => {};
  assert.equal(on.features().review, true);
  assert.equal(await on.runCommand({ action: 'apply-changes', targetId: 'm1' }), 'Applied 1 file(s) to the project folder.');
  assert.match(await on.runCommand({ action: 'apply-changes', targetId: 'm1', text: '["a.kt","b.kt"]' }), /1 changed on the laptop/);
  assert.match(await on.runCommand({ action: 'reject-changes', targetId: 'm1' }), /discarded/);
  await assert.rejects(on.runCommand({ action: 'apply-changes', targetId: 'm1', text: 'not json' }), /at least one file/);
  assert.deepEqual(decisions, [['m1', { decision: 'approve' }], ['m1', { decision: 'approve', paths: ['a.kt', 'b.kt'] }], ['m1', { decision: 'reject' }]]);
});

test('usage sums provider token counts per day, cabin and model', () => {
  const now = new Date(2026, 11, 17, 15).getTime();
  const at = (days) => new Date(now - days * 24 * 3600 * 1000).toISOString();
  const usage = summarizeUsage([
    { cabinId: 'c1', cabinName: 'Cabin 1', createdAt: at(0), usage: { sonnet: { input: 1000, output: 200 }, haiku: { input: 300, output: 50 } } },
    { cabinId: 'c1', cabinName: 'Cabin 1', createdAt: at(3), usage: { sonnet: { input: 500, output: 100 } } },
    { cabinId: 'ext-1', cabinName: 'axis (Android Studio)', createdAt: at(20), usage: { sonnet: { input: 10, output: 0 } } },
    { cabinId: 'old', createdAt: at(1) }, // archive entries from before usage was recorded
  ], now);
  assert.deepEqual(usage.totals, { today: 1550, week: 2150, month: 2160, tasks: 3 });
  assert.equal(usage.days.length, 14);
  assert.equal(usage.days.at(-1).input + usage.days.at(-1).output, 1550);
  assert.deepEqual(usage.cabins.map((entry) => [entry.name, entry.total]), [['Cabin 1', 2150], ['axis (Android Studio)', 10]]);
  assert.deepEqual(usage.models.map((entry) => [entry.model, entry.total]), [['sonnet', 1810], ['haiku', 350]]);
});

test('posting a report to Jira or GitLab is a tightly scoped cabin task within the prompt limit', () => {
  const mission = { request: 'Fix login', summary: `## Outcome\nFixed.\n${'x'.repeat(5000)}` };
  const jira = sharePrompt({ kind: 'jira', value: 'ABC-12' }, mission);
  assert.match(jira, /comment on Jira issue ABC-12/);
  assert.match(jira, /do nothing else/);
  assert.ok(jira.length <= 3900);
  assert.match(sharePrompt({ kind: 'gitlab', value: 'https://gitlab.example/g/p/-/merge_requests/4' }, mission), /note on the GitLab merge request https:\/\/gitlab\.example/);
});
