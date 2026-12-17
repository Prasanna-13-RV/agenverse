import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { CabinEngine } from '../server/cabin-engine.mjs';
import { normalizeCabinPatch } from '../server/cabin-store.mjs';
import { discoverMcpServers } from '../server/mcp-discovery.mjs';

const models = [
  { id: 'auto', name: 'Auto', costTier: null },
  { id: 'haiku', name: 'Haiku', costTier: 'low' },
  { id: 'sonnet', name: 'Sonnet', costTier: 'medium' },
  { id: 'opus', name: 'Opus', costTier: 'high' },
];
const catalog = { connected: true, models };

function cabin(overrides = {}) {
  return {
    id: 'cabin-test', name: 'Test cabin', index: 0, color: '#5b91c9', provider: 'copilot', chiefModel: null, maxCost: 'medium',
    mcpServers: ['com.worldline/mcp-jira'], autoApproveReadOnlyMcp: false, chiefMode: 'delegate', workspace: { mode: 'none', path: null }, ...overrides,
  };
}

function setup(context, { config = cabin(), script, resumeFails = false, skills = [], modelCatalog = catalog, deleteFails = false, abortFails = false }) {
  const sessions = [];
  const names = new Map();
  const build = (options, sessionId) => {
    const handlers = [];
    let rejectRun = null;
    const session = {
      sessionId, options, handlers, permissionModeResult: { success: true, mode: 'manual' }, sent: [],
      rpc: { mcp: { async listConfigured() { return { servers: [{ name: 'plugin-server' }, { name: 'com.worldline/mcp-jira' }] }; }, async disable(args) { session.disabled = [...(session.disabled || []), args.serverName]; } } },
      on(handler) { handlers.push(handler); },
      emit(type, data) { handlers.forEach((handler) => handler({ type, data })); },
      async send(message) { session.sent.push(message); },
      async disconnect() {},
      async abort() { if (abortFails) throw new Error('Abort rejected'); rejectRun?.(new Error('aborted')); },
      forceAbort() { rejectRun?.(new Error('aborted')); },
      async sendAndWait({ prompt, attachments }) {
        session.attachments = attachments;
        return new Promise((resolve, reject) => {
          rejectRun = reject;
          Promise.resolve(script(session, prompt)).then((content) => resolve({ data: { content } }), reject);
        });
      },
    };
    sessions.push(session);
    return session;
  };
  const client = {
    async start() {},
    async stop() {},
    async getSessionMetadata(id) { return names.has(id) ? { sessionId: id } : undefined; },
    async deleteSession(id) {
      if (deleteFails) throw new Error('Deletion rejected');
      names.delete(id);
    },
    async createSession(options) {
      const session = build(options, `s${sessions.length}`);
      names.set(session.sessionId, options.name);
      return session;
    },
    async resumeSession(sessionId, options) {
      if (resumeFails) throw new Error('Session not found');
      assert.ok(names.has(sessionId), 'only sessions that exist can be resumed');
      assert.equal(options.name, undefined, 'a resumed session keeps its name');
      const session = build({ ...options, name: names.get(sessionId) }, sessionId);
      session.resumed = true;
      return session;
    },
  };
  const engine = new CabinEngine({
    cabinStore: {
      list: () => [config],
      get: (id) => (id === config.id ? structuredClone(config) : null),
      resolveSkills: (ids) => ids.map((id) => {
        const skill = skills.find((item) => item.id === id);
        if (!skill) throw new Error('Skill not found');
        return structuredClone(skill);
      }),
    },
    createClient: () => client,
    getCatalog: async () => modelCatalog,
    stageRoot: join(tmpdir(), `agenverse-engine-stages-${process.pid}-${Math.random().toString(16).slice(2)}`),
    discoverServers: async () => [{ name: 'com.worldline/mcp-jira' }, { name: 'com.worldline/mcp-gitlab' }],
    persist: false,
  });
  context.after(() => rm(engine.stageRoot, { recursive: true, force: true }));
  return { engine, sessions, names, client };
}

async function until(read, predicate, label = 'state') {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const value = read();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

const tool = (session, name) => session.options.tools.definitions.find((definition) => definition.name === name);

test('new tasks replace the cabin agents without losing history or reviving older tasks', async (context) => {
  const { engine, sessions } = setup(context, { script: async () => 'Done' });
  const first = await engine.startMission('cabin-test', 'First task');
  await until(() => engine.getMission(first.id), (mission) => mission.status === 'completed' && mission.endedAt, 'first task');
  const second = await engine.startMission('cabin-test', 'Second task');
  await until(() => engine.getMission(second.id), (mission) => mission.status === 'completed' && mission.endedAt, 'second task');
  assert.notEqual(sessions[0].sessionId, sessions[1].sessionId);
  assert.equal(engine.snapshot().cabins[0].missionId, second.id);
  assert.ok(engine.getLog(first.id).log.length);
  await assert.rejects(engine.continueMission(first.id, engine.getMission(first.id).agents[0].id, 'continue'), /no longer active/);
  engine.dismissMission(second.id);
  assert.equal(engine.snapshot().cabins[0].missionId, null);
});

test('removing a running agent stops its delegated agents but keeps the log and Chief', async (context) => {
  const { engine } = setup(context, {
    async script(session) {
      if (session.options.name.endsWith('Chief')) return tool(session, 'create_agent').handler({ role: 'Worker', task: 'Work', model: 'haiku', reason: 'Simple' });
      if (session.options.name.endsWith('Worker')) return tool(session, 'create_agent').handler({ role: 'Helper', task: 'Help', model: 'haiku', reason: 'Simple' });
      return tool(session, 'ask_owner').handler({ question: 'Continue?', choices: [] });
    },
  });
  const { id } = await engine.startMission('cabin-test', 'Task');
  await until(() => engine.snapshot().questions.length, (count) => count === 1, 'helper question');
  const worker = engine.snapshot().cabins[0].agents.find((agent) => agent.role === 'Worker');
  const result = await engine.removeAgent(id, worker.id);
  assert.equal(result.removed, 2);
  await until(() => engine.getMission(id), (mission) => mission.status === 'completed' && mission.endedAt, 'completion');
  assert.deepEqual(engine.snapshot().cabins[0].agents.map((agent) => agent.role), ['Chief']);
  assert.equal(engine.snapshot().questions.length, 0);
  assert.ok(engine.getLog(id).agents.some((agent) => agent.role === 'Worker'));
  assert.ok(engine.getLog(id).log.some((entry) => /removed Worker/.test(entry.text)));
  await assert.rejects(engine.continueMission(id, worker.id, 'again'), /Agent not found/);
});

test('removing the Chief stops its mission and keeps its log', async (context) => {
  const { engine } = setup(context, { script: () => new Promise(() => {}) });
  const { id } = await engine.startMission('cabin-test', 'Task');
  const chief = await until(() => engine.snapshot().cabins[0].agents[0], (agent) => agent?.state === 'working', 'Chief');
  await engine.removeAgent(id, chief.id);
  await until(() => engine.getMission(id), (mission) => mission.status === 'stopped' && mission.endedAt, 'stopped');
  assert.equal(engine.snapshot().cabins[0].agents.length, 0);
  assert.ok(engine.getLog(id).log.some((entry) => /removed Chief/.test(entry.text)));
  await assert.rejects(engine.commandCabin('cabin-test', 'Continue'), /Chief was removed/);
});

test('failed agent abort remains visible and reports the failure', async (context) => {
  const { engine, sessions } = setup(context, { abortFails: true, script: () => new Promise(() => {}) });
  const { id } = await engine.startMission('cabin-test', 'Task');
  const chief = await until(() => engine.snapshot().cabins[0].agents[0], (agent) => agent?.state === 'working' && sessions.length, 'Chief');
  await assert.rejects(engine.removeAgent(id, chief.id), /Abort rejected/);
  assert.equal(engine.snapshot().cabins[0].agents[0].id, chief.id);
  sessions[0].forceAbort();
  await until(() => engine.getMission(id), (mission) => mission.status === 'stopped' && mission.endedAt, 'stopped');
});

test('clearing cabin memory deletes recorded sessions and logs, while failures retain history', async (context) => {
  const successful = setup(context, { script: async () => 'Done' });
  const first = await successful.engine.startMission('cabin-test', 'First task');
  await until(() => successful.engine.getMission(first.id), (mission) => mission.status === 'completed' && mission.endedAt, 'first task');
  const second = await successful.engine.startMission('cabin-test', 'Second task');
  await until(() => successful.engine.getMission(second.id), (mission) => mission.status === 'completed' && mission.endedAt, 'second task');
  const result = await successful.engine.clearCabinMemory('cabin-test');
  assert.deepEqual(result, { clearedMissions: 2, clearedSessions: 2 });
  assert.equal(successful.names.size, 0);
  assert.equal(successful.engine.listMissions().length, 0);
  assert.throws(() => successful.engine.getLog(first.id), /Mission not found/);
  assert.equal(successful.engine.snapshot().cabins[0].missionId, null);

  const failure = setup(context, { deleteFails: true, script: async () => 'Done' });
  const failed = await failure.engine.startMission('cabin-test', 'Task');
  await until(() => failure.engine.getMission(failed.id), (mission) => mission.status === 'completed' && mission.endedAt, 'completion');
  await assert.rejects(failure.engine.clearCabinMemory('cabin-test'), /Deletion rejected/);
  assert.ok(failure.engine.getLog(failed.id).log.length);
  assert.equal(failure.names.size, 1);
});

test('clearing memory refuses active tasks and pending changes', async (context) => {
  const { engine, sessions } = setup(context, { script: () => new Promise(() => {}) });
  const { id } = await engine.startMission('cabin-test', 'Task');
  await until(() => sessions.length, (count) => count === 1, 'running session');
  await assert.rejects(engine.clearCabinMemory('cabin-test'), /Stop the cabin/);
  await engine.stopMission(id);
  await until(() => engine.getMission(id), (mission) => mission.status === 'stopped' && mission.endedAt, 'stopped');
  engine.missions.find((mission) => mission.id === id).changes.state = 'pending';
  await assert.rejects(engine.clearCabinMemory('cabin-test'), /pending staged changes/);
  assert.ok(engine.getLog(id).log.length);
});

test('the chief delegates with validated, cost-capped models, agents can ask the owner, and results flow back', async (context) => {
  let rejected;
  const { engine, sessions } = setup(context, {
    async script(session, prompt) {
      const name = session.options.name;
      if (name.endsWith('Chief')) {
        assert.equal(session.options.model, 'sonnet', 'the chief defaults to Sonnet');
        assert.deepEqual(session.options.mcp.disabledServers, ['github-mcp-server', 'com.worldline/mcp-jira', 'com.worldline/mcp-gitlab'], 'a delegating chief loads no MCP servers');
        assert.deepEqual(session.options.tools.availableTools, ['custom:*'], 'a delegating chief has only create_agent and ask_owner');
        assert.match(session.options.systemMessage.content, /You PLAN, DELEGATE and REVIEW/);
        rejected = await tool(session, 'create_agent').handler({ role: 'Planner', task: 'Plan', model: 'opus', reason: 'Too costly for the cabin cap' });
        const [jira, analyst] = await Promise.all([
          tool(session, 'create_agent').handler({ role: 'Jira reader', task: 'Read ticket ABC-1', model: 'haiku', reason: 'Simple lookup' }),
          tool(session, 'create_agent').handler({ role: 'Analyst', task: 'Draft a roadmap', model: 'sonnet', reason: 'Needs analysis' }),
        ]);
        return `Summary using:\n${jira}\n${analyst}`;
      }
      if (name.endsWith('Jira reader')) {
        assert.deepEqual(session.options.mcp.disabledServers, ['github-mcp-server', 'com.worldline/mcp-gitlab'], 'agents get only the cabin\'s MCP servers');
        assert.deepEqual(session.options.tools.availableTools, ['mcp:*', 'custom:*']);
        const answer = await tool(session, 'ask_owner').handler({ question: 'Which project key?', choices: ['ABC', 'XYZ'] });
        return `Ticket details (${answer})`;
      }
      return `Roadmap for ${prompt}`;
    },
  });
  const { id } = await engine.startMission('cabin-test', 'Complete ticket ABC-1');
  const question = await until(() => engine.snapshot().questions[0], Boolean, 'the question');
  assert.equal(question.role, 'Jira reader');
  assert.deepEqual(question.choices, ['ABC', 'XYZ']);
  const waiting = engine.snapshot().cabins[0].agents.find((agent) => agent.role === 'Jira reader');
  assert.equal(waiting.state, 'waiting');
  assert.equal(engine.snapshot().cabins[0].questions, 1);
  assert.throws(() => engine.answerQuestion(question.id, { answer: '' }), /Provide an answer/);
  engine.answerQuestion(question.id, { choiceIndex: 1 });
  await until(() => engine.getMission(id).status, (status) => status === 'completed', 'completion');
  const mission = engine.getMission(id);
  assert.match(rejected, /not available for this cabin/);
  assert.deepEqual(mission.agents.map((agent) => [agent.role, agent.model, agent.state]), [
    ['Chief', 'sonnet', 'done'], ['Jira reader', 'haiku', 'done'], ['Analyst', 'sonnet', 'done'],
  ]);
  assert.equal(mission.agents[1].modelReason, 'Simple lookup');
  assert.match(mission.summary, /Ticket details \(The owner answered: XYZ\)/);
  assert.match(mission.summary, /Roadmap for Draft a roadmap/);
  assert.equal(mission.agents[1].parentId, mission.agents[0].id);
  assert.equal(mission.log.some((entry) => entry.text.includes('You answered') && !entry.text.includes('XYZ')), true);
  assert.equal(sessions.length, 3);
  assert.ok(sessions.every((session) => session.disabled?.includes('plugin-server')), 'unconfigured servers are disabled after session creation');
});

test('selected skills reach the Chief, delegated agents, and resumed sessions only for that cabin', async (context) => {
  const skills = [
    { id: 'skill-a', name: 'Jira tests', content: 'Use issue type Test Case.' },
    { id: 'skill-b', name: 'Test format', content: 'Include expected results.' },
    { id: 'skill-c', name: 'Not selected', content: 'Do not include this.' },
  ];
  const { engine, sessions } = setup(context, {
    config: cabin({ chiefModel: 'opus', skillIds: ['skill-a', 'skill-b'] }),
    skills,
    async script(session) {
      if (session.options.name.endsWith('Chief') && !session.resumed) {
        await tool(session, 'create_agent').handler({ role: 'Tester', task: 'Create tests', model: 'haiku', reason: 'Simple' });
      }
      return 'Done';
    },
  });
  const { id } = await engine.startMission('cabin-test', 'Create Jira tests');
  await until(() => engine.getMission(id), (mission) => mission.status === 'completed' && mission.endedAt, 'completion');
  assert.equal(sessions[0].options.model, 'opus');
  await engine.continueMission(id, engine.getMission(id).agents[0].id, 'Continue');
  await until(() => engine.getMission(id), (mission) => mission.status === 'completed' && mission.endedAt, 'continuation');
  assert.equal(sessions.length, 3);
  for (const session of sessions) {
    assert.match(session.options.systemMessage.content, /Use issue type Test Case/);
    assert.match(session.options.systemMessage.content, /Include expected results/);
    assert.doesNotMatch(session.options.systemMessage.content, /Do not include this/);
    assert.equal(session.options.skills.enabled, false, 'native skill discovery remains disabled');
  }
});

test('a missing Sonnet default requires an explicit available model', async (context) => {
  const withoutSonnet = { connected: true, models: [{ id: 'opus', name: 'Opus', costTier: 'high' }] };
  const first = setup(context, { modelCatalog: withoutSonnet, script: async () => 'Done' });
  await assert.rejects(first.engine.startMission('cabin-test', 'Task'), /No Sonnet model is available/);
  const second = setup(context, { config: cabin({ chiefModel: 'opus' }), modelCatalog: withoutSonnet, script: async () => 'Done' });
  const { id } = await second.engine.startMission('cabin-test', 'Task');
  await until(() => second.engine.getMission(id), (mission) => mission.status === 'completed' && mission.endedAt, 'completion');
  assert.equal(second.sessions[0].options.model, 'opus');
});

test('a cabin refuses providers without an execution adapter and a busy cabin refuses a second mission', async (context) => {
  const claude = setup(context, { config: cabin({ provider: 'claude' }), script: async () => 'x' });
  await assert.rejects(claude.engine.startMission('cabin-test', 'Do it'), /not implemented yet/);
  const busy = setup(context, { script: () => new Promise(() => {}) });
  await busy.engine.startMission('cabin-test', 'Long task');
  await assert.rejects(busy.engine.startMission('cabin-test', 'Another'), /busy/);
  await assert.rejects(busy.engine.startMission('cabin-test', ''), /Describe the work/);
  const id = busy.engine.snapshot().cabins[0].missionId;
  await busy.engine.stopMission(id);
  await until(() => busy.engine.getMission(id).status, (status) => status === 'stopped', 'stop');
  assert.equal(busy.engine.getMission(id).agents[0].state, 'stopped');
});

test('permissions: staged files are auto-approved, other actions wait for the owner, disabled servers are refused', async (context) => {
  const source = await mkdtemp(join(tmpdir(), 'agenverse-engine-project-'));
  context.after(() => rm(source, { recursive: true, force: true }));
  await writeFile(join(source, 'a.txt'), 'original');
  const results = {};
  const { engine } = setup(context, {
    config: cabin({ workspace: { mode: 'local', path: source }, autoApproveReadOnlyMcp: true, chiefMode: 'hands-on' }),
    async script(session) {
      const ask = session.options.permissions.onRequest;
      assert.deepEqual(session.options.tools.availableTools, ['mcp:*', 'custom:*', 'view', 'edit', 'create', 'glob', 'grep'], 'staged cabins get file tools only: no shell, web or provider sub-agents');
      const root = session.options.workingDirectory;
      results.stagedWrite = await ask({ kind: 'write', fileName: join(root, 'a.txt'), diff: '--- a\n+++ b' }, { requestId: 'p1' });
      results.outside = ask({ kind: 'write', fileName: join(source, 'a.txt'), diff: 'secret=abc123456789' }, { requestId: 'p2' });
      results.disabledServer = await ask({ kind: 'mcp', serverName: 'com.worldline/mcp-gitlab', toolName: 'x', readOnly: true }, { requestId: 'p3' });
      results.readOnlyMcp = await ask({ kind: 'mcp', serverName: 'com.worldline/mcp-jira', toolName: 'get', readOnly: true }, { requestId: 'p4' });
      results.mcpWrite = ask({ kind: 'mcp', serverName: 'com.worldline/mcp-jira', toolName: 'create', toolTitle: 'Create issue', readOnly: false, args: { summary: 'Hi' } }, { requestId: 'p5' });
      results.hook = await ask({ kind: 'hook' }, { requestId: 'p6' });
      await writeFile(join(root, 'a.txt'), 'changed by agent');
      await writeFile(join(root, 'b.txt'), 'new');
      const outside = await results.outside;
      const write = await results.mcpWrite;
      results.decided = [outside.result.kind, write.result.kind];
      return 'Done editing';
    },
  });
  const { id } = await engine.startMission('cabin-test', 'Edit the project');
  const first = await until(() => engine.snapshot().approvals.find((approval) => approval.id === 'p2'), Boolean, 'first approval');
  assert.equal(first.detail.includes('abc123456789'), false, 'secret-like values are redacted from approval details');
  const second = await until(() => engine.snapshot().approvals.find((approval) => approval.id === 'p5'), Boolean, 'MCP approval');
  assert.equal(engine.snapshot().cabins[0].approvals, 2);
  engine.decideApproval('p2', 'reject');
  assert.equal(second.title, 'mcp-jira → Create issue');
  assert.match(second.detail, /"summary": "Hi"/);
  engine.decideApproval('p5', 'approve');
  await until(() => engine.getMission(id).status, (status) => status === 'review', 'review');
  assert.equal(results.stagedWrite.kind, 'approve-once');
  assert.equal(results.disabledServer.kind, 'reject');
  assert.equal(results.readOnlyMcp.kind, 'approve-once');
  assert.equal(results.hook.kind, 'reject');
  assert.deepEqual(results.decided, ['reject', 'approve-once']);
  assert.equal(await readFile(join(source, 'a.txt'), 'utf8'), 'original', 'the real folder is untouched during the mission');
  assert.equal(engine.snapshot().cabins[0].changes, 2);
  await assert.rejects(engine.startMission('cabin-test', 'More'), /busy/);

  const changes = await engine.getChanges(id);
  assert.deepEqual(changes.map((change) => change.path), ['a.txt', 'b.txt']);
  assert.match(changes[0].diff, /-original\n\+changed by agent/);
  const outcome = await engine.decideChanges(id, { decision: 'approve', paths: ['a.txt'] });
  assert.equal(outcome.state, 'partial');
  assert.equal(await readFile(join(source, 'a.txt'), 'utf8'), 'changed by agent');
  await assert.rejects(readFile(join(source, 'b.txt')), /ENOENT/);
  assert.equal(engine.getMission(id).status, 'completed');
  engine.dismissMission(id);
  assert.equal(engine.snapshot().cabins[0].missionId, null);
});

test('rejecting staged changes leaves the project untouched', async (context) => {
  const source = await mkdtemp(join(tmpdir(), 'agenverse-engine-reject-'));
  context.after(() => rm(source, { recursive: true, force: true }));
  await mkdir(join(source, 'src'));
  await writeFile(join(source, 'src', 'x.js'), 'x');
  const { engine } = setup(context, {
    config: cabin({ workspace: { mode: 'local', path: source } }),
    async script(session) {
      await writeFile(join(session.options.workingDirectory, 'src', 'x.js'), 'tampered');
      return 'Edited';
    },
  });
  const { id } = await engine.startMission('cabin-test', 'Edit');
  await until(() => engine.getMission(id).status, (status) => status === 'review', 'review');
  assert.equal((await engine.decideChanges(id, { decision: 'reject' })).state, 'rejected');
  assert.equal(await readFile(join(source, 'src', 'x.js'), 'utf8'), 'x');
  assert.equal(engine.getMission(id).status, 'completed');
  assert.equal(engine.listTaskHistory().find((task) => task.id === id).changes, 'rejected');
  await assert.rejects(engine.getChanges(id), /no staged changes|ENOENT/);
});

test('metadata history survives the mission retention limit and clears with cabin memory', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-task-history-'));
  const previous = process.env.AGENVERSE_DATA_DIR;
  process.env.AGENVERSE_DATA_DIR = directory;
  context.after(async () => {
    if (previous === undefined) delete process.env.AGENVERSE_DATA_DIR;
    else process.env.AGENVERSE_DATA_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const { engine } = setup(context, { script: async () => 'Done' });
  engine.persist = true;
  await engine.init();
  for (let index = 0; index < 27; index += 1) {
    const { id } = await engine.startMission('cabin-test', `Private prompt ${index}`, [], index % 2 ? 'desktop' : 'mobile');
    await until(() => engine.getMission(id), (mission) => mission.status === 'completed' && mission.endedAt, 'task completion');
  }
  await engine.flush();
  const stored = JSON.parse(await readFile(join(directory, 'task-history.json'), 'utf8'));
  assert.equal(stored.tasks.length, 27);
  assert.equal(JSON.stringify(stored).includes('Private prompt'), false);
  assert.deepEqual(new Set(stored.tasks.map((task) => task.device)), new Set(['mobile', 'desktop']));
  const restarted = setup(context, { script: async () => 'Done' }).engine;
  restarted.persist = true;
  await restarted.init();
  assert.equal(restarted.listMissions().length, 25);
  assert.equal(restarted.listTaskHistory().length, 27);
  await restarted.clearCabinMemory('cabin-test');
  assert.equal(restarted.listTaskHistory().length, 0);
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'task-history.json'), 'utf8')).tasks, []);
});

test('multiple local folders and GitLab are available together with staged review', async (context) => {
  const base = await mkdtemp(join(tmpdir(), 'agenverse-engine-multiple-'));
  context.after(() => rm(base, { recursive: true, force: true }));
  const first = join(base, 'first');
  const second = join(base, 'second');
  await mkdir(first);
  await mkdir(second);
  await writeFile(join(first, 'a.txt'), 'first');
  await writeFile(join(second, 'a.txt'), 'second');
  const config = cabin({ workspace: { mode: 'local', path: first, paths: [first, second], gitlab: true }, chiefMode: 'hands-on' });
  const { engine } = setup(context, {
    config,
    async script(session) {
      const root = session.options.workingDirectory;
      assert.match(session.options.systemMessage.content, /folder-1 =/);
      assert.match(session.options.systemMessage.content, /change code in GitLab/);
      const permission = session.options.permissions.onRequest;
      assert.equal((await permission({ kind: 'write', fileName: join(root, 'outside.txt') }, { requestId: 'p' })).kind, 'reject');
      await writeFile(join(root, 'folder-1', 'a.txt'), 'changed first');
      await writeFile(join(root, 'folder-2', 'a.txt'), 'changed second');
      return 'Done';
    },
  });
  const { id } = await engine.startMission('cabin-test', 'Edit both folders');
  await until(() => engine.getMission(id).status, (status) => status === 'review', 'review');
  assert.equal(await readFile(join(first, 'a.txt'), 'utf8'), 'first');
  assert.deepEqual((await engine.getChanges(id)).map((change) => change.path), ['folder-1/a.txt', 'folder-2/a.txt']);
  assert.equal((await engine.decideChanges(id, { decision: 'approve' })).state, 'applied');
  assert.equal(await readFile(join(first, 'a.txt'), 'utf8'), 'changed first');
  assert.equal(await readFile(join(second, 'a.txt'), 'utf8'), 'changed second');
});

test('agents coordinate within a mission and conflicting file claims block writes until released', async (context) => {
  const source = await mkdtemp(join(tmpdir(), 'agenverse-team-'));
  context.after(() => rm(source, { recursive: true, force: true }));
  await mkdir(join(source, 'src'));
  await writeFile(join(source, 'src', 'app.js'), 'original');
  let releaseWriter;
  const writerDone = new Promise((resolve) => { releaseWriter = resolve; });
  let writerReady;
  const ready = new Promise((resolve) => { writerReady = resolve; });
  const results = {};
  const { engine, sessions } = setup(context, {
    config: cabin({ workspace: { mode: 'local', path: source } }),
    async script(session) {
      if (session.options.name.endsWith('Chief')) {
        const writer = tool(session, 'create_agent').handler({ role: 'Writer', task: 'Implement', model: 'haiku', reason: 'Edit' });
        await ready;
        await tool(session, 'create_agent').handler({ role: 'Tester', task: 'Coordinate tests', model: 'haiku', reason: 'Test' });
        releaseWriter();
        await writer;
        await tool(session, 'create_agent').handler({ role: 'Reviewer', task: 'Review', model: 'haiku', reason: 'Review' });
        return 'Complete';
      }
      if (session.options.name.endsWith('Writer')) {
        results.writerClaim = await tool(session, 'claim_files').handler({ paths: ['src'] });
        writerReady();
        await writerDone;
        return 'Implemented';
      }
      if (session.options.name.endsWith('Tester')) {
        const team = JSON.parse(await tool(session, 'list_team').handler({}));
        const writer = team.find((member) => member.role === 'Writer');
        results.team = team;
        results.overlap = await tool(session, 'claim_files').handler({ paths: ['src/app.js'] });
        results.batch = await tool(session, 'claim_files').handler({ paths: ['test', 'src/app.js'] });
        results.afterBatch = JSON.parse(await tool(session, 'list_team').handler({})).find((member) => member.self).claims;
        results.outside = await tool(session, 'claim_files').handler({ paths: ['..'] });
        results.denied = await session.options.permissions.onRequest({ kind: 'write', fileName: join(session.options.workingDirectory, 'src', 'app.js') }, { requestId: 'conflict' });
        results.invalid = await tool(session, 'message_agent').handler({ agentId: 'other-mission-agent', message: 'Hello' });
        const writerSession = sessions.find((item) => item.options.name.endsWith('Writer'));
        const send = writerSession.send;
        writerSession.send = async () => { throw new Error('delivery unavailable'); };
        results.failedSend = await tool(session, 'message_agent').handler({ agentId: writer.id, message: 'Test failure' });
        writerSession.send = send;
        results.sent = await tool(session, 'message_agent').handler({ agentId: writer.id, message: 'Please share the API contract.' });
        return 'Tests prepared';
      }
      results.reclaimed = await tool(session, 'claim_files').handler({ paths: ['src/app.js'] });
      return 'Reviewed';
    },
  });
  const { id } = await engine.startMission('cabin-test', 'Implement and test');
  await until(() => engine.getMission(id), (mission) => mission.status === 'completed' && mission.endedAt, 'coordination completion');
  assert.match(results.writerClaim, /Claimed/);
  assert.match(results.overlap, /overlaps a claim/);
  assert.match(results.batch, /overlaps a claim/);
  assert.deepEqual(results.afterBatch, []);
  assert.match(results.outside, /inside a staged project folder/);
  assert.equal(results.denied.kind, 'reject');
  assert.match(results.invalid, /another active agent/);
  assert.match(results.failedSend, /delivery failed/i);
  assert.match(results.sent, /accepted/);
  assert.match(results.reclaimed, /Claimed/);
  assert.ok(results.team.find((member) => member.role === 'Writer').claims.includes('src'));
  assert.match(sessions.find((session) => session.options.name.endsWith('Writer')).sent[0].prompt, /Please share the API contract/);
  assert.match(sessions.find((session) => session.options.name.endsWith('Writer')).sent[0].source, /^agent-/);
  assert.ok(engine.getLog(id).log.some((entry) => entry.kind === 'coordination' && entry.text.includes('Tester → Writer')));
});

test('a chief can create ten delegated agents', async (context) => {
  const { engine } = setup(context, {
    async script(session) {
      if (session.options.name.endsWith('Chief')) {
        await Promise.all(Array.from({ length: 10 }, (_, index) => tool(session, 'create_agent').handler({ role: `Worker ${index}`, task: `Task ${index}`, model: 'haiku', reason: 'Independent' })));
      }
      return 'Done';
    },
  });
  const { id } = await engine.startMission('cabin-test', 'Run ten independent subtasks');
  const mission = await until(() => engine.getMission(id), (item) => item.status === 'completed' && item.endedAt, 'ten workers');
  assert.equal(mission.agents.length, 11);
  assert.ok(mission.agents.every((agent) => agent.state === 'done'));
});

test('a delegating chief and its agents record full logs, MCP status, owner messages, images and approve-all', async (context) => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]).toString('base64');
  let helperSession = null;
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const { engine, sessions } = setup(context, {
    async script(session) {
      if (session.options.name.endsWith('Chief')) {
        assert.equal(session.attachments?.[0]?.type, 'blob', 'images go to the chief as blob attachments');
        assert.equal(session.attachments[0].mimeType, 'image/png');
        const result = await tool(session, 'create_agent').handler({ role: 'Jira reader', task: 'Read ABC-1', model: 'haiku', reason: 'Simple lookup' });
        return `Done: ${result}`;
      }
      helperSession = session;
      session.emit('session.mcp_server_status_changed', { serverName: 'com.worldline/mcp-jira', status: 'needs-auth' });
      session.emit('session.mcp_server_status_changed', { serverName: 'com.worldline/mcp-jira', status: 'needs-auth' });
      session.emit('session.mcp_server_status_changed', { serverName: 'github-mcp-server', status: 'connected' });
      session.emit('tool.execution_start', { toolCallId: 'c1', toolName: 'jira_get_issue', mcpServerName: 'com.worldline/mcp-jira', mcpToolName: 'get_issue', arguments: { key: 'ABC-1', token: 'secret=hunter2hunter2' } });
      session.emit('tool.execution_complete', { toolCallId: 'c1', toolName: 'jira_get_issue', mcpServerName: 'com.worldline/mcp-jira', success: false, error: { message: 'Authentication required (401)' } });
      session.emit('assistant.message', { content: 'I could not read the ticket because authentication failed.' });
      session.emit('assistant.usage', { model: 'haiku', inputTokens: 100, outputTokens: 7 });
      const approval = session.options.permissions.onRequest({ kind: 'mcp', serverName: 'com.worldline/mcp-jira', toolName: 'create', toolTitle: 'Create', readOnly: false, args: {} }, { requestId: 'a1' });
      const approval2 = session.options.permissions.onRequest({ kind: 'mcp', serverName: 'com.worldline/mcp-jira', toolName: 'comment', toolTitle: 'Comment', readOnly: false, args: {} }, { requestId: 'a2' });
      const decisions = await Promise.all([approval, approval2]);
      await gate;
      return `Authentication failed. approvals=${decisions.map((entry) => entry.result.kind).join(',')}`;
    },
  });
  await assert.rejects(engine.startMission('cabin-test', 'Do it', [{ name: 'x', mimeType: 'image/png', data: Buffer.from('not an image').toString('base64') }]), /do not match the image type/);
  await assert.rejects(engine.startMission('cabin-test', 'Do it', [{ name: 'x', mimeType: 'image/svg+xml', data: png }]), /Only PNG, JPEG, GIF and WebP/);
  const { id } = await engine.startMission('cabin-test', 'Complete ABC-1', [{ name: 'shot.png', mimeType: 'image/png', data: png }]);
  await until(() => engine.snapshot().approvals.length, (count) => count === 2, 'two approvals');
  assert.equal(engine.snapshot().cabins[0].approvals, 2);

  const helper = engine.getLog(id).agents.find((agent) => agent.role === 'Jira reader');
  await assert.rejects(engine.sendMessage(id, 'missing', 'hi'), /Agent not found/);
  await engine.sendMessage(id, helper.id, 'Use project key XYZ instead.');
  assert.equal(helperSession.sent[0].mode, 'immediate');
  assert.match(helperSession.sent[0].prompt, /Use project key XYZ instead/);
  await assert.rejects(engine.sendMessage(id, helper.id, ''), /Write a message/);

  assert.deepEqual(engine.decideAllApprovals('approve', id), { decided: 2, decision: 'approve' });
  assert.equal(engine.snapshot().approvals.length, 0);
  release();
  await until(() => engine.getMission(id).status, (status) => status === 'completed', 'completion');

  const { log } = engine.getLog(id);
  const kinds = new Set(log.map((entry) => entry.kind));
  for (const kind of ['agent', 'tool', 'error', 'message', 'usage', 'mcp', 'owner', 'approval', 'result']) assert.ok(kinds.has(kind), `log has ${kind} entries`);
  assert.equal(log.filter((entry) => entry.text === 'MCP mcp-jira: needs-auth').length, 1, 'repeated MCP statuses are logged once');
  assert.equal(log.some((entry) => entry.text.includes('github-mcp-server')), false);
  const toolEntry = log.find((entry) => entry.kind === 'tool');
  assert.match(toolEntry.detail, /"key": "ABC-1"/);
  assert.equal(toolEntry.detail.includes('hunter2hunter2'), false, 'secret-like values are redacted from log details');
  assert.match(log.find((entry) => entry.kind === 'agent').detail, /Task given:\nRead ABC-1/);
  assert.ok(engine.snapshot().cabins[0].warnings.some((warning) => /rejected authentication|failed/.test(warning)) || engine.getMission(id).warnings.length >= 1);
  assert.equal(engine.snapshot().activity.every((entry) => !('detail' in entry)), true, 'live snapshots stay small: details are fetched per mission');
  assert.equal(sessions.length, 2);
});

test('auto mode approves safe MCP calls, but risky tools, commands and disabled servers still wait or are refused', async (context) => {
  let helper = null;
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const mcp = (toolName) => ({ kind: 'mcp', serverName: 'com.worldline/mcp-jira', toolName, toolTitle: toolName, readOnly: false, args: {} });
  const { engine } = setup(context, {
    async script(session) {
      if (session.options.name.endsWith('Chief')) return `Done: ${await tool(session, 'create_agent').handler({ role: 'Worker', task: 'Do it', model: 'haiku', reason: 'Simple' })}`;
      helper = session;
      const ask = session.options.permissions.onRequest;
      const results = [];
      results.push(await ask(mcp('jira_add_comment'), { requestId: 'm1' }));
      const risky = ask(mcp('gitlab_merge_merge_request'), { requestId: 'm2' });
      const shell = ask({ kind: 'shell', fullCommandText: 'dir' }, { requestId: 'm3' });
      results.push(await ask({ ...mcp('jira_get_issue'), serverName: 'com.worldline/mcp-gitlab' }, { requestId: 'm4' }));
      results.push(await Promise.all([risky, shell]));
      await gate;
      return JSON.stringify(results.flat().map((entry) => entry.result?.kind ?? entry.kind));
    },
  });
  const { id } = await engine.startMission('cabin-test', 'Do it');
  assert.throws(() => engine.setAutoMode(id, 'yes'), /true or false/);
  engine.setAutoMode(id, true);
  assert.equal(engine.snapshot().cabins[0].autoMode, true);
  await until(() => engine.snapshot().approvals.length, (count) => count === 2, 'risky + shell approvals still wait');
  const waiting = engine.snapshot().approvals.map((item) => item.toolName || item.kind).sort();
  assert.deepEqual(waiting, ['gitlab_merge_merge_request', 'shell']);
  const log = engine.getLog(id).log;
  assert.ok(log.some((entry) => entry.text.startsWith('Auto-approved: mcp-jira')), 'auto approvals are recorded in the log');
  assert.equal(log.some((entry) => /Auto-approved: .*merge/.test(entry.text)), false);

  engine.setAutoMode(id, false);
  const pending = helper.options.permissions.onRequest(mcp('jira_update_issue_fields'), { requestId: 'm5' });
  await until(() => engine.snapshot().approvals.length, (count) => count === 3, 'approval after auto mode is off');
  engine.setAutoMode(id, true);
  await pending;
  assert.equal(engine.snapshot().approvals.length, 2, 'turning auto mode on releases pending safe MCP approvals only');
  engine.decideAllApprovals('reject', id);
  release();
  await until(() => engine.getMission(id).status, (status) => status === 'completed', 'completion');
});

test('a finished task can be continued in the same cabin by resuming the same agent session', async (context) => {
  let round = 0;
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const { engine, sessions } = setup(context, {
    async script(session, prompt) {
      if (session.options.name.endsWith('Chief')) {
        if (!session.resumed) {
          const result = await tool(session, 'create_agent').handler({ role: 'Writer', task: 'Write v1', model: 'haiku', reason: 'Simple' });
          return `Chief v1: ${result}`;
        }
        round += 1;
        await gate;
        assert.match(prompt, /Follow-up from the owner/);
        assert.match(prompt, /Add a title/);
        const result = await tool(session, 'create_agent').handler({ role: 'Editor', task: 'Edit it', model: 'haiku', reason: 'Simple' });
        return `Chief v2: ${result}`;
      }
      return session.resumed ? `Writer revised (${prompt.includes('shorter') ? 'shorter' : 'same'})` : session.options.name.includes('Editor') ? 'Edited' : 'Writer v1';
    },
  });
  const { id } = await engine.startMission('cabin-test', 'Write something');
  await until(() => engine.getMission(id), (mission) => mission.status === 'completed' && mission.endedAt, 'first run');
  const chief = engine.getMission(id).agents[0];
  const writer = engine.getMission(id).agents[1];
  assert.equal(chief.resumable, true);
  assert.equal(engine.snapshot().cabins[0].agents[0].resumable, true);
  assert.equal(sessions.filter((entry) => entry.resumed).length, 0);

  await assert.rejects(engine.continueMission(id, chief.id, ''), /Write a message/);
  await assert.rejects(engine.continueMission(id, 'missing', 'hi'), /Agent not found/);
  const started = await engine.continueMission(id, chief.id, 'Add a title');
  assert.equal(started.id, id, 'the same mission (and cabin) continues');
  await assert.rejects(engine.continueMission(id, chief.id, 'again'), /still running/);
  release();
  await until(() => engine.getMission(id), (mission) => mission.status === 'completed' && mission.endedAt, 'continued run');
  assert.equal(round, 1);
  const resumedChief = sessions.find((entry) => entry.resumed && entry.options.name.endsWith('Chief'));
  assert.equal(resumedChief.sessionId, sessions[0].sessionId, 'the Chief resumes its original session');
  assert.ok(sessions.some((entry) => !entry.resumed));
  assert.ok(sessions.every((entry) => entry.options.extensions?.enabled === false));
  assert.ok(sessions.every((entry) => entry.options.enableConfigDiscovery === true));
  assert.match(engine.getMission(id).summary, /Chief v2/);
  assert.equal(engine.getMission(id).agents.length, 3, 'new agents join the same mission');

  await engine.continueMission(id, writer.id, 'Make it shorter');
  await until(() => engine.getMission(id), (mission) => mission.status === 'completed' && mission.endedAt && mission.agents[1].result?.includes('revised'), 'sub-agent run');
  assert.match(engine.getMission(id).agents[1].result, /shorter/);
  assert.equal(engine.getMission(id).agents[1].state, 'done');
  assert.ok(engine.getLog(id).log.some((entry) => /continuing its session/.test(entry.text)));
});

test('a command to a cabin reaches a running Chief, and continues a crashed task even when its session cannot be resumed', async (context) => {
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const { engine, sessions } = setup(context, {
    resumeFails: true,
    async script(session, prompt) {
      if (/taking over/.test(prompt)) return `Recovered: ${prompt}`;
      if (/crash/.test(prompt)) throw new Error('Timeout after 1800000ms waiting for session.idle');
      await gate;
      return 'Done';
    },
  });
  await assert.rejects(engine.commandCabin('cabin-test', 'hello'), /no task to continue/);

  const running = await engine.startMission('cabin-test', 'Fix the ticket');
  await until(() => engine.snapshot().cabins[0].status, (status) => status === 'running', 'running');
  await until(() => sessions.length, (count) => count === 1, 'chief session');
  const sent = await engine.commandCabin('cabin-test', 'Also update the docs');
  assert.equal(sent.mode, 'sent');
  assert.match(sessions[0].sent[0].prompt, /Also update the docs/);
  release();
  await until(() => engine.getMission(running.id).status, (status) => status === 'completed', 'first mission');

  const crashed = await engine.startMission('cabin-test', 'please crash');
  await until(() => engine.getMission(crashed.id).status, (status) => status === 'failed', 'crash');
  const resumed = await engine.commandCabin('cabin-test', 'Continue and add tests');
  assert.equal(resumed.mode, 'continued');
  assert.equal(resumed.missionId, crashed.id, 'the same mission continues');
  await until(() => engine.getMission(crashed.id), (mission) => mission.status === 'completed' && mission.endedAt, 'recovery');
  const summary = engine.getMission(crashed.id).summary;
  assert.match(summary, /Original request: please crash/);
  assert.match(summary, /Timeout after 1800000ms/);
  assert.match(summary, /Continue and add tests/);
  assert.ok(engine.getLog(crashed.id).log.some((entry) => /could not be resumed/.test(entry.text)));
});

test('continuation waits for the failed mission to finish cleaning up', async (context) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let stopping;
  const enteredStop = new Promise((resolve) => { stopping = resolve; });
  const { engine, client } = setup(context, {
    resumeFails: true,
    script: async (_session, prompt) => {
      if (/taking over/.test(prompt)) return 'Recovered';
      throw new Error('Simulated failure');
    },
  });
  client.stop = async () => { stopping(); await gate; };
  const { id } = await engine.startMission('cabin-test', 'Fail');
  await enteredStop;
  assert.equal(engine.getMission(id).status, 'failed');
  let settled = false;
  const continuation = engine.commandCabin('cabin-test', 'Continue').then((value) => { settled = true; return value; }, (error) => { settled = true; throw error; });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(settled, false);
  release();
  assert.equal((await continuation).mode, 'continued');
  await until(() => engine.getMission(id), (mission) => mission.status === 'completed' && mission.endedAt, 'recovery');
});

test('cabin settings are validated and MCP discovery never exposes credentials', async (context) => {
  const existing = cabin();
  assert.equal(normalizeCabinPatch({ name: ' Ops ' }, existing).name, 'Ops');
  assert.equal(normalizeCabinPatch({ allowShell: true }, existing).allowShell, true);
  assert.throws(() => normalizeCabinPatch({ allowShell: 'yes' }, existing), /true or false/);
  assert.throws(() => normalizeCabinPatch({ maxCost: 'free' }, existing), /low, medium or high/);
  assert.throws(() => normalizeCabinPatch({ provider: 'other' }, existing), /Unsupported provider/);
  assert.throws(() => normalizeCabinPatch({ workspace: { mode: 'ftp' } }, existing), /Workspace mode/);
  assert.throws(() => normalizeCabinPatch({ mcpServers: 'jira' }, existing), /list of up to 30/);
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-mcp-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'mcp-config.json');
  await writeFile(path, JSON.stringify({ mcpServers: { jira: { type: 'http', url: 'https://jira.example.test/mcp', headers: { Authorization: 'Bearer tok_SECRET' } } } }));
  const servers = await discoverMcpServers(path);
  assert.deepEqual(servers, [{ name: 'jira', type: 'http', host: 'jira.example.test', hasCredentials: true }]);
  assert.equal(JSON.stringify(servers).includes('SECRET'), false);
  assert.deepEqual(await discoverMcpServers(join(directory, 'missing.json')), []);
});

test('every finished task records a big-picture report: the Chief is asked for one and the engine adds the facts', async (context) => {
  const answer = '## Outcome\nDone.\n\n## Needs your attention\nNothing';
  const { engine, sessions } = setup(context, {
    async script(session) {
      if (session.options.systemMessage.content.includes('You are the Chief')) {
        const created = await tool(session, 'create_agent').handler({ role: 'Writer', task: 'Write it', model: 'haiku', reason: 'Cheap' });
        assert.match(created, /Result from Writer/);
        return answer;
      }
      session.emit('assistant.usage', { inputTokens: 100, outputTokens: 20 });
      return 'Written';
    },
  });
  const { id } = await engine.startMission('cabin-test', 'Write a note');
  const mission = await until(() => engine.getMission(id), (value) => value.status === 'completed' && value.endedAt, 'report');
  assert.match(sessions[0].options.systemMessage.content, /## Outcome[\s\S]*## What was done[\s\S]*## Needs your attention/);
  assert.equal(mission.summary, answer);
  assert.equal(mission.report.status, 'completed');
  assert.equal(mission.report.agentCount, 1);
  assert.deepEqual(mission.report.agents.map((agent) => [agent.role, agent.model, agent.state, agent.result]), [['Writer', 'haiku', 'done', 'Written']]);
  assert.deepEqual(mission.report.tokens, { input: 100, output: 20 });
  assert.equal(mission.report.fileCount, 0);
  assert.ok(mission.report.durationMs >= 0);
  assert.equal(engine.snapshot().cabins[0].report.agentCount, 1);
});

test('an idle session from another app is forked and continued on a reviewed copy of its folder', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'agenverse-engine-session-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'App.kt'), 'fun main() {}\n');
  const answer = '## Outcome\nAdded a greeting.\n\n## Needs your attention\nApply the change.';
  const prompts = [];
  const { engine, sessions, names, client } = setup(context, {
    async script(session, prompt) {
      prompts.push(prompt);
      await writeFile(join(session.options.workingDirectory, 'Greeting.kt'), 'val hi = "hi"\n');
      return answer;
    },
  });
  const forks = [];
  client.rpc = { sessions: { async fork(params) {
    forks.push(params);
    const id = `fork-${forks.length}`;
    names.set(id, params.name);
    return { sessionId: id, name: params.name };
  } } };
  const external = { id: 'abcdef12-3456', client: 'copilot-intellij', state: 'idle', cwd: folder, title: 'Fix the unit tests' };
  await assert.rejects(engine.promptExternalSession({ ...external, state: 'working' }, 'Add a greeting'), /still working/);
  await assert.rejects(engine.promptExternalSession({ ...external, state: 'waiting' }, 'Add a greeting'), /waiting for an answer/);
  await assert.rejects(engine.promptExternalSession({ ...external, cwd: '' }, 'Add a greeting'), /no project folder/);
  await assert.rejects(engine.promptExternalSession(external, ''), /1-4,000/);

  const started = await engine.promptExternalSession(external, 'Add a greeting', 'mobile');
  assert.equal(started.cabinId, 'ext-abcdef12-3456');
  await assert.rejects(engine.promptExternalSession(external, 'Again'), /already working/);
  const mission = await until(() => engine.getMission(started.id), (value) => value.status === 'review' && value.endedAt, 'session follow-up');

  assert.deepEqual(forks.map((fork) => fork.sessionId), ['abcdef12-3456'], 'the other app\'s session is copied, not taken over');
  assert.equal(sessions[0].resumed, true);
  assert.equal(sessions[0].sessionId, 'fork-1');
  assert.notEqual(sessions[0].options.workingDirectory, folder, 'the follow-up works on a staged copy');
  assert.match(sessions[0].options.systemMessage.content, /continuing a GitHub Copilot conversation that the owner started in Android Studio/);
  assert.match(sessions[0].options.systemMessage.content, /## Outcome/);
  assert.ok(sessions[0].options.tools.availableTools.includes('edit'));
  assert.ok(!sessions[0].options.tools.availableTools.includes('powershell'), 'no commands for session follow-ups');
  assert.match(prompts[0], /from their phone:\n\nAdd a greeting/);
  assert.equal(mission.external.app, 'Android Studio');
  assert.equal(mission.summary, answer);
  assert.equal(mission.report.fileCount, 1);
  assert.deepEqual(mission.report.files, [{ path: 'Greeting.kt', status: 'added' }]);
  await assert.rejects(readFile(join(folder, 'Greeting.kt')), 'the real project folder is untouched until the owner applies');

  const snapshot = engine.snapshot();
  assert.equal(snapshot.cabins.some((cabin) => cabin.id.startsWith('ext-')), false);
  assert.deepEqual(snapshot.sessionTasks.map((task) => [task.sessionId, task.status, task.changes, task.app, task.folder]),
    [['abcdef12-3456', 'review', 1, 'Android Studio', basename(folder)]]);
  await assert.rejects(engine.promptExternalSession(external, 'Again'), /waiting for your review/);
  await assert.rejects(engine.continueMission(started.id, mission.agents[0].id, 'More'), /new prompt/);

  assert.equal((await engine.decideChanges(started.id, { decision: 'approve' })).state, 'applied');
  assert.equal(await readFile(join(folder, 'Greeting.kt'), 'utf8'), 'val hi = "hi"\n');
  const second = await engine.promptExternalSession(external, 'Now add a farewell');
  await until(() => engine.getMission(second.id), (value) => value.endedAt && value.status !== 'running', 'second follow-up');
  assert.equal(forks.length, 2, 'each prompt copies the latest state of the app\'s session');
  assert.match(prompts[1], /earlier follow-up[\s\S]*Added a greeting/);
  assert.equal(engine.snapshot().sessionTasks.length, 1, 'one entry per session');
});

test('session follow-ups may run commands only when the owner allows it, and usage is archived per model', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'agenverse-engine-commands-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const { engine, sessions, names, client } = setup(context, {
    async script(session) {
      session.emit('assistant.usage', { inputTokens: 40, outputTokens: 2 });
      const permission = session.options.permissions.onRequest;
      const pending = permission({ kind: 'shell', fullCommandText: './gradlew test' }, { requestId: 'cmd-1' });
      await until(() => engine.snapshot().approvals, (items) => items.length === 1, 'command approval');
      engine.decideApproval('cmd-1', 'approve');
      assert.equal((await pending).kind, 'approve-once', 'every command waits for the owner');
      return '## Outcome\nTests pass.';
    },
  });
  client.rpc = { sessions: { async fork() { names.set('fork-x', 'fork'); return { sessionId: 'fork-x' }; } } };
  let allowed = true;
  engine.cabinStore.getSessionCommands = () => allowed;
  const external = { id: 'cmd-session-1', client: 'copilot-intellij', state: 'idle', cwd: folder, title: 'Tests' };
  const { id } = await engine.promptExternalSession(external, 'Run the tests');
  await until(() => engine.getMission(id), (mission) => mission.endedAt, 'follow-up with commands');
  assert.ok(sessions[0].options.tools.availableTools.includes('powershell'));
  assert.match(sessions[0].options.systemMessage.content, /owner approves each command/);
  const archived = engine.listTaskHistory().find((task) => task.id === id);
  assert.deepEqual(archived.usage, { sonnet: { input: 40, output: 2 } });
  assert.equal(archived.cabinName, `${basename(folder)} (Android Studio)`);
  allowed = false;
  const second = await engine.promptExternalSession(external, 'Again');
  await until(() => engine.getMission(second.id), (mission) => mission.endedAt, 'follow-up without commands');
  assert.ok(!sessions[1].options.tools.availableTools.includes('powershell'));
});
