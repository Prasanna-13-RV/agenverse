import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ActivityStore } from '../server/activity-store.mjs';
import { normalizeClaudeHook, normalizeCopilotEvent } from '../server/provider-adapters.mjs';

test('Copilot file-edit events retain safe workspace paths without recording file contents', () => {
  const workspaceRoot = join(tmpdir(), 'agenverse-workspace');
  const [tool, file] = normalizeCopilotEvent({
    id: 'tool-event-1',
    type: 'tool.execution_complete',
    timestamp: '2025-01-01T12:00:00.000Z',
    agentId: 'copilot-agent-7',
    data: {
      toolName: 'edit_file',
      success: true,
      fileEdits: [
        { path: join(workspaceRoot, 'src', 'feature.js') },
        { path: join(workspaceRoot, '.env') },
      ],
      result: { content: 'must not be copied to the activity record' },
    },
  }, {
    sessionId: 'session-1',
    taskId: 'task-1',
    agentId: 'chief',
    model: 'verified-model',
    workspaceRoot,
  });

  assert.equal(tool.eventType, 'tool.execution_complete');
  assert.equal(tool.agentId, 'copilot-agent-7');
  assert.equal(file.eventType, 'file.changed');
  assert.equal(file.filePath, 'src/feature.js');
  assert.equal(JSON.stringify([tool, file]).includes('must not be copied'), false);
  assert.equal(JSON.stringify([tool, file]).includes('.env'), false);
});

test('Copilot message attribution distinguishes the owner from provider agent IDs', () => {
  const context = { sessionId: 'session-1', taskId: 'task-1', agentId: 'chief', model: 'model', workspaceRoot: tmpdir() };
  const userMessage = normalizeCopilotEvent({
    id: 'user-event',
    type: 'user.message',
    data: { source: 'user', content: 'private user prompt' },
  }, context)[0];
  const agentMessage = normalizeCopilotEvent({
    id: 'agent-event',
    type: 'user.message',
    data: { source: 'agent-specialist-17', content: 'private inter-agent message' },
  }, context)[0];
  const automatedMessage = normalizeCopilotEvent({
    id: 'automation-event', type: 'user.message',
    data: { source: 'automation-agenverse', content: 'host-composed instruction' },
  }, context)[0];

  assert.equal(userMessage.agentId, null);
  assert.equal(userMessage.attributionSource, 'user');
  assert.equal(agentMessage.agentId, 'specialist-17');
  assert.equal(agentMessage.attributionSource, 'copilot_inter_agent_source');
  assert.equal(automatedMessage.attributionSource, 'provider_automation_source');
  assert.equal(automatedMessage.agentId, null);
  assert.equal(JSON.stringify([userMessage, agentMessage]).includes('private'), false);
});

test('Claude hooks have stable delivery IDs and never retain shell arguments', () => {
  const payload = {
    hook_event_name: 'PreToolUse',
    session_id: 'claude-session-1',
    timestamp: '2025-01-01T12:00:00.000Z',
    tool_name: 'Bash',
    tool_input: { command: 'echo api_key=SK_TEST_SUPER_SECRET_VALUE' },
  };
  const first = normalizeClaudeHook(payload, { workspaceRoot: tmpdir() });
  const duplicate = normalizeClaudeHook(payload, { workspaceRoot: tmpdir() });

  assert.equal(first.eventType, 'tool.execution_start');
  assert.equal(first.commandSummary, 'Claude requested a echo command.');
  assert.equal(first.providerEventId, duplicate.providerEventId);
  assert.equal(JSON.stringify(first).includes('SK_TEST_SUPER_SECRET_VALUE'), false);
  assert.equal(normalizeClaudeHook({ ...payload, hook_event_name: 'UnknownHook' }), null);
});

test('activity persistence deduplicates provider deliveries and derives status from recorded work', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-activity-test-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = await ActivityStore.open({ directory });
  const task = await store.createTask({
    owner: 'chief',
    prompt: 'Review the source; api_key=SK_TEST_SUPER_SECRET_VALUE',
    provider: 'copilot',
    model: 'verified-model',
  });
  await store.createSession({
    sessionId: 'session-1',
    taskId: task.taskId,
    agentId: 'chief',
    provider: 'copilot',
    model: 'verified-model',
  });
  const event = {
    providerEventId: 'provider-event-1',
    timestamp: new Date().toISOString(),
    sessionId: 'session-1',
    provider: 'copilot',
    agentId: 'chief',
    taskId: task.taskId,
    eventType: 'file.changed',
    status: 'working',
    filePath: 'src/feature.js',
    message: 'Changed a file.',
    attributionSource: 'copilot_session_assignment',
  };
  assert.ok(await store.ingest(event));
  assert.equal(await store.ingest(event), null);
  await store.finishTask(task.taskId, 'session-1', {
    status: 'completed',
    outputSummary: 'Completed safely.',
  });
  await store.waitForPersistence();

  const status = store.getStatus();
  assert.equal(status.statistics.tasksCompleted, 1);
  assert.equal(status.statistics.filesChanged, 1);
  assert.equal(status.statistics.activeAgents, 0);
  assert.equal(status.tasks.length, 1);
  assert.equal(status.events.filter((entry) => entry.providerEventId === 'provider-event-1').length, 1);
  const persisted = await readFile(join(directory, 'tasks.json'), 'utf8');
  const eventLog = await readFile(join(directory, 'events.jsonl'), 'utf8');
  assert.equal(persisted.includes('SK_TEST_SUPER_SECRET_VALUE'), false);
  assert.equal(eventLog.includes('SK_TEST_SUPER_SECRET_VALUE'), false);
  assert.equal((await readFile(join(directory, '.claude-hook-token'), 'utf8')).length, 64);
});

test('unfinished persisted work is marked interrupted after a server restart', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-recovery-test-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const first = await ActivityStore.open({ directory });
  const task = await first.createTask({ owner: 'chief', prompt: 'Read-only check', model: 'verified-model' });
  await first.createSession({
    sessionId: 'session-recovery',
    taskId: task.taskId,
    agentId: 'chief',
    provider: 'copilot',
    model: 'verified-model',
  });
  await first.waitForPersistence();

  const recovered = await ActivityStore.open({ directory });
  assert.equal(recovered.getTask(task.taskId).status, 'interrupted');
  assert.ok(recovered.getEvents().some((event) => event.eventType === 'task.interrupted' && event.taskId === task.taskId));
});

test('live status follows attributed provider events and pending human questions', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-live-status-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = await ActivityStore.open({ directory });
  const task = await store.createTask({ owner: 'chief', prompt: 'Investigate', model: 'model' });
  await store.createSession({ sessionId: 'live', taskId: task.taskId, agentId: 'chief', provider: 'copilot', model: 'model' });
  const event = { sessionId: 'live', taskId: task.taskId, provider: 'copilot', agentId: 'chief' };
  await store.ingest({ ...event, eventType: 'tool.execution_complete', status: 'rejected', message: 'Tool failed.' });
  assert.equal(store.getStatus().agents[0].state, 'rejected');
  await store.ingest({ ...event, agentId: 'unmapped-subagent', eventType: 'assistant.turn_start', status: 'working' });
  assert.equal(store.getStatus().agents[0].state, 'rejected');
  await store.ingest({ ...event, eventType: 'assistant.turn_start', status: 'working' });
  assert.equal(store.getStatus().agents[0].state, 'working');
  store.addPendingQuestion({ requestId: 'question', agentId: 'chief', question: 'Which option?' });
  assert.equal(store.getStatus().mode, 'needs-you');
  assert.equal(store.getStatus().agents[0].state, 'waiting');
  store.removePendingQuestion('question');
  await store.ingest({ ...event, eventType: 'clarification.answered', status: 'working', message: 'Owner answered.' });
  assert.equal(store.getStatus().mode, 'working');
  assert.equal(store.getStatus().agents[0].state, 'working');
  await store.finishTask(task.taskId, 'live', { status: 'completed', outputSummary: 'Done' });
  assert.equal(store.getStatus().agents[0].message, 'Provider task completed.');
  await store.waitForPersistence();
});

test('nested subagent task IDs are not mistaken for office agent IDs', () => {
  const context = { sessionId: 'session', taskId: 'task', agentId: 'chief', model: 'model', workspaceRoot: tmpdir() };
  const nested = normalizeCopilotEvent({
    id: 'event', type: 'subagent.started', agentId: 'provider-child',
    data: { parentId: 'provider-parent-task', agentDisplayName: 'Researcher' },
  }, context)[0];
  const direct = normalizeCopilotEvent({
    id: 'direct', type: 'subagent.started', agentId: 'provider-child',
    data: { agentDisplayName: 'Researcher' },
  }, context)[0];
  assert.equal(nested.fromAgent, null);
  assert.equal(direct.fromAgent, 'chief');
  assert.equal(direct.toAgent, 'provider-child');
});
