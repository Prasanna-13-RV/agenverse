import assert from 'node:assert/strict';
import { test } from 'node:test';
import { externalCabins, externalCabinView } from '../src/office-sessions.js';

const session = (id, client, state, cwd = 'C:\\work\\app') => ({ id, client, state, cwd, title: 'Fix the build please', lastActivity: 'Running powershell' });

test('open Copilot sessions are grouped into one read-only cabin per app, with real states only', () => {
  const groups = externalCabins([
    session('a', 'vscode-agent-host', 'working'), session('b', 'vscode-agent-host', 'waiting'), session('c', 'copilot-intellij', 'idle'),
    session('d', 'github/cli', 'idle'), session('e', 'sdk', 'idle'),
  ]);
  assert.deepEqual(groups.map((group) => [group.name, group.index, group.sessions.length]), [['VS Code', 8, 2], ['Android Studio', 9, 1], ['Copilot CLI', 10, 1], ['Other Copilot apps', 11, 1]]);
  const view = externalCabinView(groups[0]);
  assert.equal(view.waiting, 1);
  assert.equal(view.board.tone, 'attention');
  assert.deepEqual(view.agents.map((agent) => [agent.id, agent.name, agent.state, agent.activity]), [['ext:a', 'app', 'working', 'Running powershell'], ['ext:b', 'app', 'waiting', 'Waiting for you there']]);
  assert.deepEqual(externalCabins([]), []);
});

test('external cabin grouping falls back to other apps and limits scene agents', () => {
  const sessions = Array.from({ length: 42 }, (_, index) => session(String(index), '', index === 41 ? 'waiting' : 'idle', '/'));
  const [group] = externalCabins(sessions);
  const view = externalCabinView(group);
  assert.equal(group.name, 'Other Copilot apps');
  assert.equal(view.agents.length, 40);
  assert.equal(view.agents[0].name, 'session');
  assert.equal(view.waiting, 1);
  assert.equal(view.board.tone, 'attention');
});
