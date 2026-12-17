import assert from 'node:assert/strict';
import { test } from 'node:test';
import { externalCabins, externalCabinView, MAX_SESSION_CABINS } from '../src/office-sessions.js';
import { formatDuration, parseReport, reportAttention, reportFacts, reportOutcome } from '../src/report-text.js';

const session = (id, client, state, cwd = 'C:\\work\\app', extra = {}) => ({ id, client, state, cwd, title: 'Fix the build please', lastActivity: 'Running powershell', createdAt: `2026-12-0${id.length}T00:00:00Z`, ...extra });

test('every open Copilot session gets its own cabin, named after its folder, with real states only', () => {
  const cabins = externalCabins([
    session('vs-a', 'vscode-agent-host', 'working', 'C:\\work\\web-portal'), session('as-b', 'copilot-intellij', 'idle', 'c:\\Users\\me\\nexo-application'),
    session('as-c', 'copilot-intellij', 'working', 'c:\\Users\\me\\axis'), session('cli-d', 'github/cli', 'waiting', '/home/me/tools'),
  ]);
  assert.deepEqual(cabins.map((cabin) => [cabin.id, cabin.name, cabin.app, cabin.index]), [
    ['ext-as-b', 'nexo-application', 'Android Studio', 8], ['ext-as-c', 'axis', 'Android Studio', 9],
    ['ext-vs-a', 'web-portal', 'VS Code', 10], ['ext-cli-d', 'tools', 'Copilot CLI', 11],
  ]);
  const idle = externalCabinView(cabins[0]);
  assert.equal(idle.promptable, true, 'an idle session with a folder can take a prompt');
  assert.equal(idle.board.tone, 'idle');
  assert.deepEqual(idle.agents.map((agent) => [agent.id, agent.state]), [['ext:as-b', 'idle']]);
  const working = externalCabinView(cabins[1]);
  assert.equal(working.promptable, false, 'a working session cannot take a prompt');
  assert.equal(working.board.tone, 'working');
  assert.equal(working.agents[0].activity, 'Running powershell');
  const waiting = externalCabinView(cabins[3]);
  assert.equal(waiting.board.tone, 'attention');
  assert.equal(waiting.badges.questions, 1);
  assert.deepEqual(externalCabins([]), []);
});

test('an AgenVerse follow-up shows its agents in the session cabin and blocks new prompts until reviewed', () => {
  const sessions = [session('as-b', 'copilot-intellij', 'idle', 'c:\\p\\nexo')];
  const running = { sessionId: 'as-b', status: 'running', changes: 0, questions: 0, approvals: 1, agents: [{ id: 'm1-chief', role: 'Android Studio Copilot', state: 'working', activity: 'Using edit' }] };
  const view = externalCabinView(externalCabins(sessions, [running])[0]);
  assert.equal(view.promptable, false);
  assert.equal(view.board.title, 'Android Studio · AgenVerse working');
  assert.deepEqual(view.agents.map((agent) => agent.id), ['ext:as-b', 'm1-chief']);
  assert.equal(view.badges.approvals, 1);
  const review = externalCabinView(externalCabins(sessions, [{ ...running, status: 'review', changes: 3, approvals: 0, agents: [] }])[0]);
  assert.equal(review.promptable, false, 'pending changes must be reviewed first');
  assert.equal(review.badges.changes, 3);
  const done = externalCabinView(externalCabins(sessions, [{ ...running, status: 'completed', changes: 0, approvals: 0 }])[0]);
  assert.equal(done.promptable, true);
  // The phone receives canPrompt from the laptop and no paths.
  const phone = externalCabins([{ id: 'as-b', client: 'copilot-intellij', state: 'idle', title: 't', folder: 'nexo', canPrompt: false }]);
  assert.equal(phone[0].name, 'nexo');
  assert.equal(externalCabinView(phone[0]).promptable, false);
});

test('a follow-up keeps its cabin after the app closes the session, and cabins are capped with busy ones first', () => {
  const orphan = externalCabins([], [{ sessionId: 'gone-1', app: 'Android Studio', folder: 'axis', status: 'review', changes: 2, agents: [] }]);
  assert.deepEqual(orphan.map((cabin) => [cabin.name, cabin.session.state]), [['axis', 'closed']]);
  const many = Array.from({ length: 12 }, (_, index) => session(`s-${String(index).padStart(2, '0')}`, '', index === 11 ? 'waiting' : 'idle', `/w/p${index}`));
  const capped = externalCabins(many);
  assert.equal(capped.length, MAX_SESSION_CABINS);
  assert.ok(capped.some((cabin) => cabin.sessionId === 's-11'), 'a waiting session is never dropped for an idle one');
  assert.equal(capped[0].app, 'Copilot app');
});

test('the Chief report is parsed into an outcome, attention items and facts without HTML', () => {
  const report = '## Outcome\nThe **login bug** is fixed and tested.\n\n## What was done\n- Fixed `auth.js`\n- Added a test\n\n## Needs your attention\n- Apply the changes\n\n## Changes\nNone';
  assert.equal(reportOutcome(report), 'The login bug is fixed and tested.');
  assert.deepEqual(reportAttention(report), ['Apply the changes']);
  assert.deepEqual(reportAttention('## Needs your attention\nNothing'), []);
  assert.deepEqual(parseReport(report).map((block) => block.type), ['heading', 'paragraph', 'heading', 'list', 'heading', 'list', 'heading', 'paragraph']);
  assert.equal(reportOutcome('Plain answer without headings.\nMore text.'), 'Plain answer without headings. More text.');
  assert.equal(reportOutcome('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>', 'text stays text');
  assert.equal(formatDuration(95_000), '2 min');
  assert.deepEqual(reportFacts({ durationMs: 30_000, agentCount: 2, fileCount: 1, approvals: 0, tokens: { input: 1000, output: 500 } }), ['30s', '2 helper agents', '1 file changed', '1,500 tokens']);
});
