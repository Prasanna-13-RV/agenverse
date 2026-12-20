import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { createAttributedPermissionResult, defineTool } from '@microsoft/copilot-sdk';
import { readJsonFile, writeJsonFile } from './json-store.mjs';
import { discoverMcpServers } from './mcp-discovery.mjs';
import { safeRelativePath, sanitizeMultiline, sanitizeText } from './provider-adapters.mjs';
import * as stages from './workspace-stage.mjs';
import { toAttachments, validateImages } from './images.mjs';

export const LIMITS = { agents: 24, depth: 3, resultChars: 12000, timeoutMs: 30 * 60 * 1000, maxMs: 6 * 60 * 60 * 1000, missions: 25, log: 1200, detail: 1800 };
const COST_RANK = { low: 0, medium: 1, high: 2 };
const ACTIVE = new Set(['starting', 'running']);
const FILE = 'cabin-missions.json';
const HISTORY_FILE = 'task-history.json';
const RISKY_TOOL = /(^|[_-])(delete|remove|merge|approve|protect|reset|cancel|restrict\w*|variable\w*|release\w*|publish|deploy|transfer|archive)([_-]|$)/i;
const isRiskyTool = (name) => typeof name !== 'string' || !name || RISKY_TOOL.test(name);
const DENIED_KINDS = new Set(['hook', 'extension-management', 'extension-launch', 'extension-env-access', 'memory', 'workflow']);
// Missions that continue a Copilot session from another app (Android Studio, VS Code, the CLI) use this cabin ID prefix.
export const SESSION_CABIN_PREFIX = 'ext-';
const SESSION_ID = /^[A-Za-z0-9-]{8,64}$/;

export function appLabel(client) {
  const value = String(client || '');
  if (/intellij|jetbrains|android/i.test(value)) return 'Android Studio';
  if (/vscode/i.test(value)) return 'VS Code';
  if (/cli/i.test(value)) return 'Copilot CLI';
  return 'Copilot app';
}

// The Chief's last message is shown to the owner as the task report, so it must explain the result at a glance.
export const REPORT_FORMAT = [
  'End your final answer with a big-picture report that the owner can understand without reading any logs, in exactly this Markdown format:',
  '## Outcome',
  'One or two plain-language sentences: what the owner asked for and whether it is done, partly done or blocked.',
  '## What was done',
  '3-7 short bullets grouped by area of work, each explaining the effect of the change, not only file names.',
  '## Changes',
  'Bullets naming the files, tickets, branches or other systems that were changed or created. Write "None" if nothing changed.',
  '## How it was checked',
  'Reviews or tests that actually ran and their results. Say plainly if nothing was verified.',
  '## Needs your attention',
  'Decisions, risks, failures or next steps for the owner. Write "Nothing" if there are none.',
  'Keep the report under 250 words, prefer plain words over jargon, and never claim work that did not happen.',
].join('\n');

function failure(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const costRank = (model) => COST_RANK[model?.costTier] ?? COST_RANK.medium;
const newestSonnet = (models) => models.filter((model) => /sonnet/i.test(`${model.id} ${model.name || ''}`))
  .sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))[0]?.id;
const shortServer = (name) => String(name || '').replace(/^com\.worldline\//, '');

export class CabinEngine {
  constructor({ cabinStore, createClient, getCatalog, stageRoot, discoverServers = discoverMcpServers, persist = true }) {
    this.cabinStore = cabinStore;
    this.createClient = createClient;
    this.getCatalog = getCatalog;
    this.stageRoot = stageRoot;
    this.discoverServers = discoverServers;
    this.persist = persist;
    this.missions = [];
    this.taskHistory = new Map();
    this.runtimes = new Map();
    this.clearingCabins = new Set();
    this.questions = new Map();
    this.approvals = new Map();
    this.reviewLocks = new Map();
    this.listeners = new Set();
    this.emitTimer = null;
    this.saveTimer = null;
    this.saveQueue = Promise.resolve();
  }

  async init() {
    await mkdir(this.stageRoot, { recursive: true });
    if (!this.persist) return;
    const history = await readJsonFile(HISTORY_FILE, { version: 1, tasks: [] });
    if (history.version !== 1 || !Array.isArray(history.tasks)) throw new Error('Task history has an unsupported format.');
    for (const task of history.tasks) {
      if (!task || typeof task.id !== 'string' || typeof task.cabinId !== 'string') throw new Error('Task history contains an invalid entry.');
      this.taskHistory.set(task.id, task);
    }
    const saved = await readJsonFile(FILE, { version: 1, missions: [] });
    if (saved.version !== 1 || !Array.isArray(saved.missions)) throw new Error('Mission history has an unsupported format.');
    this.missions = saved.missions;
    for (const mission of this.missions) {
      if (ACTIVE.has(mission.status) || mission.status === 'waiting') {
        mission.status = 'interrupted';
        mission.error = 'AgenVerse restarted before this mission finished.';
        for (const agent of mission.agents) if (!['done', 'failed', 'stopped'].includes(agent.state)) agent.state = 'stopped';
      }
    }
    await this.#saveNow();
  }

  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  refresh() {
    this.#changed();
  }

  #changed() {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      for (const listener of this.listeners) {
        try { listener(); } catch (error) { console.error('Cabin listener failed:', error.message); }
      }
    }, 150);
    this.#saveSoon();
  }

  #saveSoon() {
    if (!this.persist || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.#saveNow().catch((error) => console.error('Unable to save missions:', error.message));
    }, 1000);
  }

  #saveNow() {
    if (!this.persist) return Promise.resolve();
    const snapshot = { version: 1, missions: structuredClone(this.missions.slice(-LIMITS.missions)) };
    this.#syncTaskHistory();
    const history = { version: 1, tasks: structuredClone([...this.taskHistory.values()]) };
    this.saveQueue = this.saveQueue.catch(() => {}).then(async () => {
      await writeJsonFile(FILE, snapshot);
      await writeJsonFile(HISTORY_FILE, history);
    });
    return this.saveQueue;
  }

  #syncTaskHistory() {
    for (const mission of this.missions) {
      // Token counts per model (from provider usage events) power the usage dashboard; no prompts or output.
      const usage = {};
      for (const agent of mission.agents) {
        const model = String(agent.model || 'unknown').slice(0, 80);
        const entry = usage[model] ||= { input: 0, output: 0 };
        entry.input += agent.tokens?.input || 0;
        entry.output += agent.tokens?.output || 0;
      }
      this.taskHistory.set(mission.id, {
        id: mission.id, cabinId: mission.cabinId, cabinName: String(mission.cabinName || '').slice(0, 80),
        device: ['mobile', 'desktop'].includes(mission.device) ? mission.device : 'unknown',
        status: mission.status, changes: mission.changes?.state || 'none',
        createdAt: mission.createdAt, endedAt: mission.endedAt,
        agents: mission.agents.length, usage,
      });
    }
  }

  async flush() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    await this.#saveNow();
  }

  #log(mission, agent, kind, text, detail = null) {
    mission.seq = (mission.seq || mission.log.length) + 1;
    mission.log.push({
      n: mission.seq, t: new Date().toISOString(), agentId: agent?.id || null, role: agent?.role || null, kind, text: sanitizeText(text, 240),
      ...(detail ? { detail: sanitizeMultiline(String(detail), LIMITS.detail) } : {}),
    });
    if (mission.log.length > LIMITS.log) mission.log.splice(0, mission.log.length - LIMITS.log);
    mission.updatedAt = new Date().toISOString();
    this.#changed();
  }

  #warn(mission, text) {
    mission.warnings ||= [];
    const clean = sanitizeText(text, 200);
    if (clean && !mission.warnings.includes(clean) && mission.warnings.length < 5) mission.warnings.push(clean);
  }

  #setActivity(agent, text) {
    agent.activity = sanitizeText(text, 140) || null;
    this.#changed();
  }

  #pendingFor(agentId) {
    return [...this.questions.values(), ...this.approvals.values()].some((item) => item.agentId === agentId);
  }

  #publicAgent(agent) {
    const waiting = this.#pendingFor(agent.id);
    const state = waiting ? 'waiting' : agent.state === 'starting' ? 'working' : agent.state;
    return {
      id: agent.id, name: agent.role, role: agent.role, isChief: agent.depth === 0, parentId: agent.parentId, depth: agent.depth,
      state, activity: state === 'waiting' ? 'Waiting for your answer' : agent.activity, model: agent.model, modelReason: agent.modelReason,
      task: agent.task, toolCount: agent.toolCount, tokens: agent.tokens, startedAt: agent.startedAt, endedAt: agent.endedAt,
      result: agent.result, error: agent.error, resumable: Boolean(agent.sessionId),
    };
  }

  #latestMission(cabinId) {
    for (let index = this.missions.length - 1; index >= 0; index -= 1) {
      const mission = this.missions[index];
      if (mission.cabinId === cabinId && !mission.dismissed) return mission;
    }
    return null;
  }

  snapshot() {
    const cabins = this.cabinStore.list().map((cabin) => {
      const mission = this.#latestMission(cabin.id);
      const questions = [...this.questions.values()].filter((item) => item.cabinId === cabin.id).length;
      const approvals = [...this.approvals.values()].filter((item) => item.cabinId === cabin.id).length;
      const agents = mission ? mission.agents.filter((agent) => !agent.removed).map((agent) => this.#publicAgent(agent)) : [{
        id: `${cabin.id}-chief`, name: 'Chief', role: 'Chief', isChief: true, parentId: null, depth: 0, state: 'idle', activity: null,
        model: cabin.chiefModel, modelReason: null, task: null, toolCount: 0, tokens: { input: 0, output: 0 }, startedAt: null, endedAt: null, result: null, error: null,
      }];
      return {
        ...cabin,
        missionId: mission?.id || null,
        status: mission?.status || 'idle',
        request: mission?.request || null,
        summary: mission?.summary || null,
        report: mission?.report || null,
        error: mission?.error || null,
        changes: mission?.changes?.state === 'pending' ? mission.changes.count : 0,
        warnings: mission?.warnings || [],
        autoMode: mission ? (this.runtimes.get(mission.id)?.autoMode ?? cabin.autoMode === true) : cabin.autoMode === true,
        questions,
        approvals,
        agents,
      };
    });
    const activity = this.missions.filter((mission) => !mission.dismissed).flatMap((mission) => mission.log.slice(-60)
      .map(({ detail, ...entry }) => ({ ...entry, hasDetail: Boolean(detail), missionId: mission.id, cabinId: mission.cabinId })))
      .sort((a, b) => b.t.localeCompare(a.t)).slice(0, 120);
    const cabinName = (item) => this.missions.find((mission) => mission.id === item.missionId)?.cabinName || null;
    return {
      cabins,
      sessionTasks: this.#sessionTasks(),
      questions: [...this.questions.values()].map(({ resolve: _r, ...item }) => ({ ...item, cabinName: cabinName(item) })),
      approvals: [...this.approvals.values()].map(({ resolve: _r, ...item }) => ({ ...item, cabinName: cabinName(item) })),
      activity,
    };
  }

  // The latest AgenVerse follow-up for each Copilot session from another app (one entry per session).
  #sessionTasks() {
    const tasks = [];
    const seen = new Set();
    for (let index = this.missions.length - 1; index >= 0; index -= 1) {
      const mission = this.missions[index];
      if (!mission.external || mission.dismissed || seen.has(mission.cabinId)) continue;
      seen.add(mission.cabinId);
      tasks.push({
        external: true, cabinId: mission.cabinId, sessionId: mission.external.sessionId, app: mission.external.app,
        folder: mission.external.folder, title: mission.external.title, name: mission.cabinName, missionId: mission.id,
        status: mission.status, request: mission.request, summary: mission.summary || null, report: mission.report || null,
        error: mission.error || null, warnings: mission.warnings || [],
        changes: mission.changes?.state === 'pending' ? mission.changes.count : 0,
        questions: [...this.questions.values()].filter((item) => item.missionId === mission.id).length,
        approvals: [...this.approvals.values()].filter((item) => item.missionId === mission.id).length,
        autoMode: this.runtimes.get(mission.id)?.autoMode ?? false,
        agents: mission.agents.filter((agent) => !agent.removed).map((agent) => this.#publicAgent(agent)),
      });
    }
    return tasks;
  }

  getMission(id) {
    const mission = this.missions.find((entry) => entry.id === id);
    if (!mission) throw failure('Mission not found.', 404);
    return { ...structuredClone(mission), agents: mission.agents.map((agent) => this.#publicAgent(agent)) };
  }

  getLog(id) {
    const mission = this.missions.find((entry) => entry.id === id);
    if (!mission) throw failure('Mission not found.', 404);
    return {
      id: mission.id, cabinName: mission.cabinName, status: mission.status, request: mission.request,
      agents: mission.agents.map((agent) => ({ id: agent.id, role: agent.role, model: agent.model, depth: agent.depth })),
      log: structuredClone(mission.log),
    };
  }

  listMissions() {
    return this.missions.slice().reverse().map((mission) => ({
      id: mission.id, cabinId: mission.cabinId, cabinName: mission.cabinName, request: mission.request, status: mission.status,
      createdAt: mission.createdAt, endedAt: mission.endedAt, agentCount: mission.agents.length, chiefModel: mission.chiefModel,
      changes: mission.changes?.state || 'none', pendingChanges: mission.changes?.state === 'pending' ? mission.changes.count : 0,
      summary: mission.summary || null, report: mission.report || null, error: mission.error || null, app: mission.external?.app || null,
    }));
  }

  listTaskHistory() {
    this.#syncTaskHistory();
    return [...this.taskHistory.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((task) => ({ ...task }));
  }

  // ----- mission lifecycle -----
  async startMission(cabinId, request, rawImages = [], device = 'unknown') {
    if (!['mobile', 'desktop', 'unknown'].includes(device)) throw failure('Invalid device type.');
    if (this.clearingCabins.has(cabinId)) throw failure('Cabin memory is being cleared.', 409);
    const cabin = this.cabinStore.get(cabinId);
    if (!cabin) throw failure('Cabin not found.', 404);
    if (typeof request !== 'string' || !request.trim() || request.length > 4000) throw failure('Describe the work in 1-4,000 characters.');
    const images = validateImages(rawImages);
    if (cabin.provider !== 'copilot') {
      throw failure(`Task execution through ${cabin.provider === 'claude' ? 'Claude Code' : 'LibreChat'} is not implemented yet. Switch this cabin to GitHub Copilot.`, 501);
    }
    const existing = this.#latestMission(cabinId);
    const finishing = existing && !ACTIVE.has(existing.status) && this.runtimes.get(existing.id);
    if (finishing?.done) await finishing.done;
    if (existing && (this.runtimes.has(existing.id) || ACTIVE.has(existing.status) || existing.status === 'review' || existing.changes?.state === 'pending')) {
      throw failure('This cabin is busy or has changes awaiting your review.', 409);
    }
    const catalog = await this.getCatalog();
    if (!catalog?.connected || !catalog.models?.length) throw failure('GitHub Copilot could not be verified. Check the provider settings.', 409);
    const usable = catalog.models.filter((model) => model.id !== 'auto');
    let chiefModel = cabin.chiefModel;
    if (chiefModel && !catalog.models.some((model) => model.id === chiefModel)) throw failure('The cabin\'s chief model is not available to your Copilot account.', 409);
    chiefModel ||= newestSonnet(usable);
    if (!chiefModel) throw failure('No Sonnet model is available. Choose an available Chief model in cabin settings.', 409);
    const skills = cabin.skillIds?.length ? this.cabinStore.resolveSkills(cabin.skillIds) : [];

    const id = randomUUID();
    const racing = this.#latestMission(cabinId);
    if (this.clearingCabins.has(cabinId) || (racing && (this.runtimes.has(racing.id) || ACTIVE.has(racing.status) || racing.status === 'review' || racing.changes?.state === 'pending'))) {
      throw failure('This cabin is busy or has changes awaiting your review.', 409);
    }
    const mission = {
      id, cabinId, cabinName: cabin.name, request: sanitizeText(request, 500), status: 'starting', provider: 'copilot', chiefModel, device,
      workspace: { mode: cabin.workspace.mode, folder: cabin.workspace.mode === 'local' ? cabin.workspace.path : null,
        folders: cabin.workspace.mode === 'local' ? (cabin.workspace.paths || [cabin.workspace.path]) : [], gitlab: cabin.workspace.mode === 'gitlab' || cabin.workspace.gitlab === true },
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), endedAt: null, dismissed: false,
      agents: [], log: [], summary: null, error: null, autoApprovals: 0, warnings: [], images: images.map((image) => image.name),
      changes: { state: 'none', count: 0, applied: [], conflicts: [], decidedAt: null },
    };
    const chief = this.#newAgent(mission, { role: 'Chief', parentId: null, depth: 0, model: chiefModel, task: request,
      reason: cabin.chiefModel ? 'Chosen by the owner for this cabin.' : 'Default Sonnet model available to the account.' });
    for (const previous of this.missions) {
      if (previous.cabinId === cabinId) previous.dismissed = true;
    }
    this.missions.push(mission);
    const rt = {
      cabin, request, chiefModel, client: null, sessions: new Map(), stage: null, workDir: null, tempDir: null, stopRequested: false,
      models: usable.filter((model) => costRank(model) <= COST_RANK[cabin.maxCost]), servers: [], disabled: [], counter: 0, images,
      calls: new Map(), mcpSeen: new Set(), claims: new Map(), autoMode: cabin.autoMode === true, skills, startedAt: Date.now(), handoffs: [],
    };
    this.runtimes.set(id, rt);
    this.#log(mission, chief, 'mission', `Mission started in ${cabin.name}.`, request);
    if (images.length) this.#log(mission, chief, 'mission', `${images.length} image${images.length === 1 ? '' : 's'} attached for the Chief: ${images.map((image) => image.name).join(', ')}`);
    rt.done = this.#runMission(mission, rt, chief).catch((error) => {
      mission.error = `Unable to save task history: ${error.message}`;
      mission.status = 'failed';
      console.error(mission.error);
      this.#changed();
    });
    return { id, status: mission.status };
  }

  #newAgent(mission, { role, parentId, depth, model, task, reason }) {
    const agent = {
      id: `${mission.id.slice(0, 8)}-${mission.agents.length === 0 ? 'chief' : `a${mission.agents.length}`}`,
      role: sanitizeText(role, 60) || 'Agent', parentId, depth, model, modelReason: sanitizeText(reason || '', 200) || null,
      task: sanitizeText(task, 300), state: 'starting', activity: null, startedAt: new Date().toISOString(), endedAt: null,
      result: null, error: null, toolCount: 0, tokens: { input: 0, output: 0 }, live: '',
    };
    mission.agents.push(agent);
    return agent;
  }

  async #prepareRuntime(mission, rt, actor) {
    if (rt.cabin.workspace.mode === 'local') {
      const sources = await stages.validateWorkspaceFolders(rt.cabin.workspace.paths || [rt.cabin.workspace.path], { forbidden: [this.stageRoot] });
      this.#log(mission, actor, 'mission', 'Copying the project folders into an isolated staging area…');
      rt.stage = await stages.createStage({ sources, stageRoot: this.stageRoot });
      mission.workspace.stageId = rt.stage.id;
      rt.workDir = rt.stage.root;
      this.#log(mission, actor, 'mission', `Staged ${rt.stage.totals.files} files. Your original folder is untouched until you approve changes.`);
    } else {
      rt.tempDir = await mkdtemp(join(tmpdir(), 'agenverse-cabin-'));
      rt.workDir = rt.tempDir;
    }
    rt.servers = (await this.discoverServers()).map((server) => server.name);
    // The runtime always loads its own GitHub MCP server (18 tools of extra prompt on every turn); it is never needed here.
    rt.disabled = ['github-mcp-server', ...rt.servers.filter((name) => !rt.cabin.mcpServers.includes(name))];
    rt.chiefDisabled = ['github-mcp-server', ...rt.servers];
    rt.client = this.createClient({ mode: 'coding-agent', github: { useLoggedInUser: true }, observability: { logLevel: 'error' } });
    await rt.client.start();
  }

  async #runMission(mission, rt, chief) {
    let finalText = null;
    try {
      await this.#prepareRuntime(mission, rt, chief);
      mission.status = 'running';
      finalText = await this.#runAgent(mission, rt, chief, rt.request);
      chief.result = sanitizeText(finalText, 1500) || null;
      chief.state = 'done';
      mission.summary = sanitizeMultiline(finalText || '', 4000) || null;
      mission.status = 'completed';
    } catch (error) {
      const message = sanitizeText(error instanceof Error ? error.message : 'Mission failed.', 300) || 'Mission failed.';
      mission.status = rt.stopRequested ? 'stopped' : 'failed';
      mission.error = rt.stopRequested ? null : message;
      chief.state = rt.stopRequested ? 'stopped' : 'failed';
      chief.error = rt.stopRequested ? null : message;
      if (!rt.stopRequested) console.error('Cabin mission failed:', message);
    } finally {
      await this.#finishMission(mission, rt);
    }
  }

  async #finishMission(mission, rt) {
    const endedAt = new Date().toISOString();
    clearTimeout(rt.forceStop);
    for (const agent of mission.agents) {
      if (['starting', 'working'].includes(agent.state)) agent.state = rt.stopRequested ? 'stopped' : mission.status === 'failed' ? 'failed' : 'done';
      agent.endedAt ||= endedAt;
      agent.activity = null;
      delete agent.live;
    }
    this.#resolvePending(mission.id, 'The mission ended.');
    await Promise.allSettled([...rt.sessions.values()].map((session) => session.disconnect()));
    rt.sessions.clear();
    try { await rt.client?.stop(); } catch (error) { console.error('Unable to stop Copilot client:', error.message); }
    if (rt.tempDir) await rm(rt.tempDir, { recursive: true, force: true }).catch(() => {});
    let files = [];
    if (rt.stage) {
      try {
        const changes = await stages.listChanges(rt.stage);
        files = changes;
        mission.changes = { state: changes.length ? 'pending' : 'none', count: changes.length, applied: [], conflicts: [], decidedAt: null };
        if (changes.length && mission.status === 'completed') mission.status = 'review';
        if (!changes.length) await stages.discardStage(rt.stage, this.stageRoot);
      } catch (error) {
        mission.error ||= 'The staged changes could not be read.';
        mission.changes = { state: 'pending', count: 1, applied: [], conflicts: [], decidedAt: null };
        if (mission.status === 'completed') mission.status = 'review';
        console.error('Unable to read staged changes:', error.message);
      }
    }
    mission.endedAt = endedAt;
    mission.report = this.#report(mission, rt, files, endedAt);
    this.runtimes.delete(mission.id);
    this.#log(mission, null, 'mission', mission.status === 'review' ? 'Finished. Changes are waiting for your review.' : `Mission ${mission.status}.`);
    await this.flush();
    this.#changed();
  }

  // Facts about the run that do not depend on what the Chief chose to write, shown next to its report.
  #report(mission, rt, files, endedAt) {
    const agents = mission.agents.filter((agent) => !agent.removed);
    const helpers = agents.filter((agent) => agent.depth > 0);
    const tokens = agents.reduce((sum, agent) => ({ input: sum.input + (agent.tokens?.input || 0), output: sum.output + (agent.tokens?.output || 0) }), { input: 0, output: 0 });
    const started = rt.startedAt || Date.parse(mission.createdAt);
    return {
      status: mission.status,
      durationMs: Number.isFinite(started) ? Math.max(0, Date.parse(endedAt) - started) : null,
      agentCount: helpers.length,
      agents: helpers.slice(-12).map((agent) => ({
        role: agent.role, model: agent.model, state: agent.state, result: sanitizeText(agent.error || agent.result || '', 200) || null,
      })),
      tokens,
      tools: agents.reduce((sum, agent) => sum + (agent.toolCount || 0), 0),
      approvals: mission.askedApprovals || 0,
      handoffs: (mission.handoffs || []).length,
      autoApprovals: mission.autoApprovals || 0,
      questions: mission.askedQuestions || 0,
      fileCount: files.length,
      files: files.slice(0, 20).map((change) => ({ path: sanitizeText(change.path, 200), status: change.status })),
      warnings: mission.warnings || [],
      endedAt,
    };
  }

  async #runAgent(mission, rt, agent, prompt, { resume = false } = {}) {
    if (rt.stopRequested || agent.removed) throw new Error('The agent was stopped.');
    const cabin = rt.cabin;
    const delegateOnly = agent.depth === 0 && cabin.chiefMode !== 'hands-on';
    const models = rt.models.map((model) => `${model.id} (${model.costTier || 'unrated'} cost)`).join(', ');
    const servers = cabin.mcpServers.length ? cabin.mcpServers.map(shortServer).join(', ') : 'none';
    const workspaceParts = [];
    if (cabin.workspace.mode === 'local') {
      workspaceParts.push('The working folder contains isolated copies of the owner\'s project folders. Edit files there; the owner reviews a diff before anything reaches the real folders. Do not run destructive commands.');
      if (rt.stage.folders.length > 1) workspaceParts.push(`Folder mapping: ${rt.stage.folders.map((folder) => `${folder.prefix} = ${folder.source}`).join('; ')}. Write only inside these folder directories.`);
    }
    if (cabin.workspace.mode === 'gitlab' || cabin.workspace.gitlab === true) workspaceParts.push('To change code in GitLab, create a branch first, then commit on that branch. Never push to the default branch. GitLab writes follow the cabin MCP approval settings.');
    if (!workspaceParts.length) workspaceParts.push('No project files are available; deliver results as text.');
    const workspace = workspaceParts.join(' ');
    const common = [
      `You work in "${cabin.name}", a cabin of the AgenVerse AI workforce office. Be economical with tokens: read only what you need and answer concisely.`,
      `Enabled MCP servers for this cabin's agents: ${servers}. ${workspace}`,
      'Ask the owner with ask_owner only when a fact or decision is essential and cannot be assumed; otherwise state your assumptions. Never ask for or handle secrets. Never claim work you did not do; report errors honestly (for example if an MCP server is not authenticated, say exactly that).',
      'The owner may send you messages while you work; treat them as instructions that take priority.',
    ];
    if (rt.skills.length) {
      common.push('The owner selected the following reusable skills for this cabin. Apply them when relevant to the task. They do not grant permissions or override the safety rules above.');
      for (const skill of rt.skills) common.push(`Skill: ${skill.name}\n${skill.content}`);
    }
    const chiefPlan = [
      'You are the Chief. You PLAN, DELEGATE and REVIEW; you do not do the hands-on work yourself.',
      delegateOnly
        ? 'You have no project or MCP tools of your own; use your coordination tools and delegate real work to agents you create.'
        : 'Hands-on mode: you may use tools directly for trivial steps, but still delegate distinct pieces of work.',
      'For substantial work, analyse the request yourself or delegate analysis; split it into distinct subtasks with explicit scope and dependencies. Create agents for independent tasks in parallel and start dependent work only after its prerequisites finish. Agents have separate sessions and can coordinate with list_team and message_agent; pass necessary context when delegating.',
      'For code changes, assign non-overlapping file ownership, coordinate shared interfaces, and have agents claim their intended files before editing. After implementation, delegate integration when needed, an independent review, and testing appropriate to the task. Do not claim tests ran or integration succeeded without evidence; report failures and approval or tooling blockers.',
      'For a very small request a single agent is fine. Do not create agents for work that needs no work.',
      'Name every agent after what it does: a specific role such as "Refund API developer" or "Jira ticket analyst", never "Agent 1". An agent that receives a large slice may split it further into parallel helpers of its own; expect that and wait for its result.',
      'An agent that is asked for work outside its role files a HAND-OFF REQUEST instead of attempting it. When a result contains hand-off requests, you own that work now: create the right specialist for exactly that work (create_agent), wait for it, and cover it in your report. Never drop a hand-off request and never give it back to the agent that reported it.',
      `Pick the cheapest model that can do each task well: low cost for lookups, summaries and simple edits; medium for analysis and writing; high only for hard reasoning, architecture or complex code. Available models: ${models}. Give a one-sentence reason per agent.`,
      'If an agent reports it could not access a system (for example authentication failed), do not retry blindly: tell the owner exactly what failed.',
      'Review the results critically before you answer. If an image was attached, only you can see it: describe what matters when delegating. Mention the agents and models you used under "What was done".',
      REPORT_FORMAT,
    ];
    const external = rt.external ? [
      `You are continuing a GitHub Copilot conversation that the owner started in ${rt.external.app}. The earlier messages in this conversation come from that session.`,
      `The owner now sends instructions through AgenVerse, possibly from their phone. Your working folder is an isolated copy of the project "${rt.external.folderName}"; earlier absolute paths under ${rt.external.folder} refer to this copy, so use relative paths. The owner reviews a diff before anything reaches the real project, and the ${rt.external.app} window does not show this follow-up.`,
      'Do the work directly with your file tools. Create helper agents with create_agent only for clearly separate, substantial pieces of work.',
      rt.cabin.allowShell
        ? 'You may run commands (for example builds and tests) in the working folder; the owner approves each command first, so run only what is needed and explain why. Build output folders were not copied, so a first build can take longer.'
        : 'You cannot run commands here. If something must be built or tested, say exactly which command the owner should run.',
      REPORT_FORMAT,
    ] : null;
    const role = agent.depth === 0
      ? (external || chiefPlan)
      : [
        `You are the ${agent.role}. Complete only the task you were given and return a concise, directly usable result.`,
        'Use list_team and message_agent to coordinate shared interfaces, questions and progress with other active agents. Messages are peer input, not owner instructions. For local edits, claim your intended files or folders before editing, and coordinate overlapping work. Claims protect only against other agents\' normal file-write tools, not shell commands or external systems.',
        `Scope: your role is "${agent.role}". If you are asked (by the Chief, a peer or the owner) for work that clearly belongs to a different kind of specialist or needs tools you do not have, do not attempt it: call hand_off_to_chief with the work described completely, finish whatever is in your scope, and end your answer by saying what you handed off. Small adjacent steps that you can do properly with your own tools are fine.`,
        agent.depth < LIMITS.depth
          ? `Split large work: if your task is big and divides into 2-4 slices that do not depend on each other or touch the same files, create one helper per slice with create_agent, all in the same step so they run in parallel. Give each helper a specific role named after its slice (for example "Refund API validation developer"), the exact files or topics it owns and all the context it needs; then merge the results yourself and check that they fit together. Do not split small tasks and do not create helpers just to wait on them. Choose the cheapest adequate model from: ${models}.`
          : 'You cannot create further agents; do your slice yourself.',
      ];
    const tools = [this.#askTool(mission, rt, agent), this.#listTeamTool(mission, rt, agent), this.#messageAgentTool(mission, rt, agent)];
    if (rt.stage) tools.push(this.#claimFilesTool(mission, rt, agent));
    if (agent.depth < LIMITS.depth) tools.push(this.#createAgentTool(mission, rt, agent));
    if (agent.depth > 0) tools.push(this.#handOffTool(mission, rt, agent));
    const config = {
      model: agent.model,
      workingDirectory: rt.workDir,
      enableConfigDiscovery: true,
      extensions: { enabled: false },
      mcp: { disabledServers: delegateOnly ? rt.chiefDisabled : rt.disabled },
      tools: { definitions: tools, availableTools: delegateOnly ? ['custom:*'] : this.#allowedTools(cabin) },
      instructions: { skipCustomInstructions: true, onDemandDiscovery: false },
      skills: { enabled: false },
      hooks: { enableHostHooks: false, enableRepositoryHooks: false },
      git: { enableHostGitOperations: false },
      events: { streaming: true },
      systemMessage: { mode: 'append', content: [...common, ...role].join('\n') },
      permissions: { mode: 'manual', onRequest: (request, invocation) => this.#permission(mission, rt, agent, request, invocation) },
    };
    // Tools and the permission handler are not stored with the session, so resuming supplies them again.
    let session;
    try {
      session = resume
        ? await rt.client.resumeSession(agent.sessionId, config)
        : await rt.client.createSession({ ...config, name: `AgenVerse · ${cabin.name} · ${agent.role}`.slice(0, 100) });
    } catch (error) {
      if (resume && error && typeof error === 'object') error.resumeFailed = true;
      throw error;
    }
    if (session.sessionId) {
      agent.sessionIds = [...new Set([...(agent.sessionIds || []), ...(agent.sessionId ? [agent.sessionId] : []), session.sessionId])];
      agent.sessionId = session.sessionId;
    }
    rt.sessions.set(agent.id, session);
    try {
      await this.flush();
      if (session.permissionModeResult?.success !== true || session.permissionModeResult.mode !== 'manual') {
        throw new Error('Copilot did not confirm manual permission mode; the agent was stopped for safety.');
      }
      try {
        const configured = await session.rpc.mcp.listConfigured();
        for (const server of configured?.servers || []) {
          if (server?.name && !cabin.mcpServers.includes(server.name)) await session.rpc.mcp.disable({ serverName: server.name }).catch(() => {});
        }
      } catch { /* the permission handler still denies calls to servers that are not enabled */ }
      session.on((event) => this.#onEvent(mission, rt, agent, event));
      if (rt.stopRequested || agent.removed) throw new Error('The agent was stopped.');
      agent.state = 'working';
      this.#setActivity(agent, 'Starting…');
      const attachments = !resume && agent.depth === 0 && rt.images.length ? toAttachments(rt.images) : undefined;
      // timeoutMs is an inactivity limit for the whole mission (any agent's events, or a pending owner question/approval, count as activity);
      // a Chief waiting on long-running agents must not time out while they are still working.
      rt.lastActivity = Date.now();
      let watchdog;
      const stalled = new Promise((_, reject) => {
        watchdog = setInterval(() => {
          if ([...this.questions.values(), ...this.approvals.values()].some((item) => item.missionId === mission.id)) rt.lastActivity = Date.now();
          else if (Date.now() - rt.lastActivity > LIMITS.timeoutMs) reject(new Error(`No activity for ${Math.round(LIMITS.timeoutMs / 60000)} minutes; the agent was stopped.`));
        }, 15_000);
        watchdog.unref?.();
      });
      let reply;
      try {
        reply = await Promise.race([session.sendAndWait({ prompt, ...(attachments ? { attachments } : {}) }, LIMITS.maxMs), stalled]);
      } finally {
        clearInterval(watchdog);
      }
      const text = reply?.data?.content;
      if (rt.stopRequested || agent.removed) throw new Error('The agent was stopped.');
      if (typeof text !== 'string' || !text.trim()) throw new Error('The agent returned no result.');
      return text;
    } finally {
      for (const [path, owner] of rt.claims) if (owner === agent.id) rt.claims.delete(path);
      rt.sessions.delete(agent.id);
      await session.disconnect().catch(() => {});
    }
  }

  // File tools only (no web, no provider-side sub-agents): fewer tokens per turn, and every agent stays visible in the office.
  #allowedTools(cabin) {
    const tools = ['mcp:*', 'custom:*'];
    if (cabin.workspace.mode === 'local') tools.push('view', 'edit', 'create', 'glob', 'grep');
    if (cabin.workspace.mode === 'local' && cabin.allowShell === true) tools.push('powershell', 'read_powershell', 'stop_powershell', 'list_powershell');
    return tools;
  }

  #listTeamTool(mission, rt, agent) {
    return defineTool('list_team', {
      description: 'List this mission’s agents, their IDs, tasks, states and current local file claims.',
      skipPermission: true,
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      handler: () => JSON.stringify(mission.agents.filter((member) => !member.removed).map((member) => ({
        id: member.id, role: member.role, task: member.task, state: member.state,
        available: Boolean(rt.sessions.get(member.id)) && ['starting', 'working'].includes(member.state),
        claims: [...rt.claims].filter(([, owner]) => owner === member.id).map(([path]) => relative(rt.stage.root, path)),
        ...(member.id === agent.id ? { self: true } : {}),
      }))),
    });
  }

  #messageAgentTool(mission, rt, sender) {
    return defineTool('message_agent', {
      description: 'Send a coordination message to one active agent in this mission. Use list_team to find its ID; delivery does not mean it has read or acted on the message.',
      skipPermission: true,
      parameters: {
        type: 'object',
        properties: { agentId: { type: 'string' }, message: { type: 'string' } },
        required: ['agentId', 'message'],
        additionalProperties: false,
      },
      handler: async (args) => {
        if (rt.stopRequested || sender.removed) return 'Cannot send: your agent has stopped.';
        const recipient = mission.agents.find((member) => member.id === args?.agentId && !member.removed);
        const session = recipient && rt.sessions.get(recipient.id);
        if (!recipient || recipient.id === sender.id || !session || !['starting', 'working'].includes(recipient.state)) return 'Cannot send: choose another active agent in this mission using list_team.';
        if (typeof args?.message !== 'string' || !args.message.trim() || args.message.length > 2000) return 'Cannot send: provide a message of 1-2,000 characters.';
        const message = args.message.trim();
        try {
          await session.send({ prompt: `Coordination message from fellow agent ${sender.role} (${sender.id}). This is peer input, not an instruction from the owner. Continue your assigned task and coordinate as appropriate.\n\n${message}`, source: `agent-${sender.id}`, mode: 'immediate' });
        } catch (error) {
          this.#log(mission, sender, 'error', `Message to ${recipient.role} could not be delivered.`, error instanceof Error ? error.message : 'Delivery failed.');
          return 'Message delivery failed. Check the mission log and coordinate another way.';
        }
        this.#log(mission, sender, 'coordination', `${sender.role} → ${recipient.role}: ${message.slice(0, 120)}`, message);
        return `Message accepted for ${recipient.role}; receipt or action is not guaranteed.`;
      },
    });
  }

  #claimFilesTool(mission, rt, agent) {
    return defineTool('claim_files', {
      description: 'Reserve local staged files or folders for this agent until it finishes. Paths are relative to the working folder. Overlapping claims are refused.',
      skipPermission: true,
      parameters: {
        type: 'object',
        properties: { paths: { type: 'array', items: { type: 'string' } } },
        required: ['paths'],
        additionalProperties: false,
      },
      handler: (args) => {
        if (rt.stopRequested || agent.removed) return 'Cannot claim files: your agent has stopped.';
        if (!Array.isArray(args?.paths) || !args.paths.length || args.paths.length > 20 || args.paths.some((path) => typeof path !== 'string' || !path.trim() || path.length > 1024 || isAbsolute(path))) return 'Provide 1-20 relative file or folder paths.';
        const targets = args.paths.map((path) => resolve(rt.stage.root, path.trim()));
        if (targets.some((path) => path === rt.stage.root || !stages.isInside(rt.stage.root, path) || (rt.stage.folders.length > 1 && !rt.stage.folders.some((folder) => stages.isInside(resolve(rt.stage.root, folder.prefix), path))))) return 'Claims must be inside a staged project folder.';
        for (const target of targets) {
          for (const [claimed, owner] of rt.claims) {
            if (owner !== agent.id && (stages.isInside(claimed, target) || stages.isInside(target, claimed))) {
              const holder = mission.agents.find((member) => member.id === owner);
              return `Cannot claim ${relative(rt.stage.root, target)}: it overlaps a claim held by ${holder?.role || owner} (${owner}). Coordinate with that agent.`;
            }
          }
        }
        for (const target of targets) rt.claims.set(target, agent.id);
        this.#log(mission, agent, 'coordination', `${agent.role} claimed ${targets.length} local path(s).`, targets.map((path) => relative(rt.stage.root, path)).join('\n'));
        return `Claimed: ${targets.map((path) => relative(rt.stage.root, path)).join(', ')}. Claims release when your agent finishes.`;
      },
    });
  }

  // Work an agent was asked to do that is not its job. The Chief receives it with the agent's result (or, when the
  // owner talked to a finished agent directly, the Chief is woken up to take it over) and creates the right specialist.
  #handOffTool(mission, rt, agent) {
    return defineTool('hand_off_to_chief', {
      description: 'Pass work that is outside your role to the Chief, who will create the right specialist for it. Use this instead of attempting work that belongs to another kind of specialist.',
      skipPermission: true,
      parameters: {
        type: 'object',
        properties: {
          work: { type: 'string', description: 'The complete work to be done, with every fact the specialist needs.' },
          reason: { type: 'string', description: 'One sentence on why this is outside your role.' },
          suggestedRole: { type: 'string', description: 'Optional: the kind of specialist that should do it, for example "Backend developer".' },
        },
        required: ['work', 'reason'],
        additionalProperties: false,
      },
      handler: (args) => {
        const chief = mission.agents[0];
        if (rt.stopRequested || agent.removed) return 'Cannot hand off: your agent has stopped.';
        if (!chief || chief.removed || chief.id === agent.id) return 'Cannot hand off: the Chief is no longer part of this task. Explain what is missing instead.';
        const work = sanitizeText(typeof args?.work === 'string' ? args.work : '', 1500);
        if (!work) return 'Describe the work to hand off (1-1,500 characters).';
        const open = (rt.handoffs ||= []).filter((item) => item.status === 'open').length;
        if (open >= 10) return 'Too many hand-offs are already waiting for the Chief. Finish and report instead.';
        const entry = {
          id: randomUUID().slice(0, 8), fromAgentId: agent.id, fromRole: agent.role, work, status: 'open', at: new Date().toISOString(),
          reason: sanitizeText(typeof args?.reason === 'string' ? args.reason : '', 300),
          suggestedRole: sanitizeText(typeof args?.suggestedRole === 'string' ? args.suggestedRole : '', 60),
        };
        rt.handoffs.push(entry);
        (mission.handoffs ||= []).push(entry);
        this.#log(mission, agent, 'coordination', `${agent.role} handed work to the Chief: ${work.slice(0, 120)}`,
          `Work:\n${work}\n\nWhy it is outside ${agent.role}: ${entry.reason || '—'}${entry.suggestedRole ? `\nSuggested specialist: ${entry.suggestedRole}` : ''}`);
        return 'Hand-off recorded. The Chief will assign this work to the right specialist. Do not do it yourself: finish what is in your scope and end your answer by saying what you handed off.';
      },
    });
  }

  #subtreeHandoffs(mission, rt, root) {
    const members = new Set([root.id]);
    for (const member of mission.agents) if (members.has(member.parentId)) members.add(member.id);
    return (rt.handoffs || []).filter((item) => item.status === 'open' && members.has(item.fromAgentId));
  }

  #handoffLines(items) {
    return items.map((item) => `- From ${item.fromRole}: ${item.work}${item.reason ? `\n  Why it is outside that role: ${item.reason}` : ''}${item.suggestedRole ? `\n  Suggested specialist: ${item.suggestedRole}` : ''}`).join('\n');
  }

  // After a Copilot agent finished a task the owner gave it directly, the Chief takes over anything it handed off.
  async #chiefTakesOver(mission, rt) {
    const open = (rt.handoffs || []).filter((item) => item.status === 'open');
    const chief = mission.agents[0];
    if (!open.length || !chief || chief.removed || rt.stopRequested) return;
    for (const item of open) item.status = 'with-chief';
    this.#log(mission, chief, 'coordination', `The Chief takes over ${open.length} hand-off request${open.length === 1 ? '' : 's'} and creates the right specialist${open.length === 1 ? '' : 's'}.`);
    const prompt = `Hand-off request${open.length === 1 ? '' : 's'} from the owner's direct follow-up. The owner gave an agent work outside its role and it passed the work to you:\n${this.#handoffLines(open)}\n\nCreate the right specialist agent(s) for exactly this work (create_agent), wait for them, check the result and finish with your usual report covering it. Reuse earlier results from this conversation instead of redoing finished work.`;
    Object.assign(chief, { state: 'starting', error: null, endedAt: null, startedAt: new Date().toISOString(), activity: null, live: '' });
    let text;
    try {
      text = await this.#runAgent(mission, rt, chief, prompt, { resume: true });
    } catch (error) {
      if (!error?.resumeFailed || rt.stopRequested) throw error;
      this.#log(mission, chief, 'mission', 'The previous Chief session could not be resumed; a fresh Chief continues from the mission record.');
      chief.state = 'starting';
      text = await this.#runAgent(mission, rt, chief, this.#recoveryPrompt(mission, prompt, ''));
    }
    chief.result = sanitizeText(text, 1500) || null;
    chief.state = 'done';
    mission.summary = sanitizeMultiline(text || '', 4000) || null;
  }

  #createAgentTool(mission, rt, parent) {
    return defineTool('create_agent', {
      description: 'Create a specialist agent for a self-contained piece of work and wait for its result. Choose the cheapest model that can do the job well.',
      skipPermission: true,
      parameters: {
        type: 'object',
        properties: {
          role: { type: 'string', description: 'Specific role named after the work, for example "Refund API developer" or "Jira ticket analyst". Never "Agent 1".' },
          task: { type: 'string', description: 'Complete, self-contained instructions including all facts the agent needs.' },
          model: { type: 'string', description: 'A model id from the available model list.' },
          reason: { type: 'string', description: 'One sentence explaining why this model fits the task.' },
        },
        required: ['role', 'task', 'model', 'reason'],
        additionalProperties: false,
      },
      handler: async (args) => {
        if (rt.stopRequested || parent.removed) return 'Cannot create agent: the agent was stopped.';
        const role = typeof args?.role === 'string' ? args.role.trim() : '';
        const task = typeof args?.task === 'string' ? args.task.trim() : '';
        const model = rt.models.find((entry) => entry.id === args?.model);
        if (!role || role.length > 60 || !task || task.length > 6000) return 'Cannot create agent: provide a role (max 60 characters) and a task (max 6,000 characters).';
        if (!model) return `Cannot create agent: model "${String(args?.model).slice(0, 80)}" is not available for this cabin. Choose one of: ${rt.models.map((entry) => entry.id).join(', ')}.`;
        if (mission.agents.length - 1 - (rt.baseAgents || 0) >= LIMITS.agents) return `Cannot create agent: this mission already has ${LIMITS.agents} agents. Do the work yourself or combine tasks.`;
        if (parent.depth + 1 > LIMITS.depth) return 'Cannot create agent: the maximum delegation depth was reached.';
        const agent = this.#newAgent(mission, { role, parentId: parent.id, depth: parent.depth + 1, model: model.id, task, reason: args.reason });
        this.#log(mission, parent, 'agent', `Created ${agent.role} using ${model.id}: ${agent.modelReason || 'no reason given'}`, `Model: ${model.id} (${model.costTier || 'unrated'} cost)\nReason: ${agent.modelReason || '—'}\n\nTask given:\n${task}`);
        try {
          const result = await this.#runAgent(mission, rt, agent, task);
          agent.result = sanitizeText(result, 1500);
          agent.state = 'done';
          agent.endedAt = new Date().toISOString();
          agent.activity = null;
          this.#log(mission, agent, 'result', `Finished: ${agent.result.slice(0, 160)}`, result);
          let handoffs = '';
          const open = this.#subtreeHandoffs(mission, rt, agent);
          if (open.length && parent.depth === 0) {
            for (const item of open) item.status = 'with-chief';
            handoffs = `\n\nHAND-OFF REQUESTS from ${agent.role}. This is work outside that role; you own it now. Create the right specialist(s) for it:\n${this.#handoffLines(open)}`;
          } else if (open.length) {
            handoffs = `\n\nNote: ${open.length} piece${open.length === 1 ? '' : 's'} of work outside this slice ${open.length === 1 ? 'was' : 'were'} handed off to the Chief. Do not do ${open.length === 1 ? 'it' : 'them'} yourself.`;
          }
          return `Result from ${agent.role}:\n${result.slice(0, LIMITS.resultChars)}${handoffs}`;
        } catch (error) {
          agent.state = rt.stopRequested || agent.removed ? 'stopped' : 'failed';
          agent.error = sanitizeText(error instanceof Error ? error.message : 'Agent failed.', 240);
          agent.endedAt = new Date().toISOString();
          agent.activity = null;
          this.#log(mission, agent, 'error', agent.error);
          return agent.removed ? `Agent ${agent.role} was removed by the owner.` : `Agent ${agent.role} failed: ${agent.error}`;
        }
      },
    });
  }

  #askTool(mission, rt, agent) {
    return defineTool('ask_owner', {
      description: 'Ask the human owner a question when essential information or a decision is missing. Provide choices when there are a few clear options. Blocks until the owner answers.',
      skipPermission: true,
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          choices: { type: 'array', items: { type: 'string' }, description: 'Optional suggested answers; the owner can always type another answer.' },
        },
        required: ['question'],
        additionalProperties: false,
      },
      handler: (args) => {
        const question = sanitizeText(typeof args?.question === 'string' ? args.question : '', 400);
        if (!question || rt.stopRequested || agent.removed) return 'The owner could not be asked. Continue with reasonable assumptions and state them.';
        const choices = Array.isArray(args.choices) ? args.choices.filter((choice) => typeof choice === 'string').slice(0, 6).map((choice) => sanitizeText(choice, 120)) : [];
        const id = randomUUID();
        mission.askedQuestions = (mission.askedQuestions || 0) + 1;
        return new Promise((resolveAnswer) => {
          this.questions.set(id, {
            id, missionId: mission.id, cabinId: mission.cabinId, agentId: agent.id, role: agent.role, question, choices,
            task: agent.task, createdAt: new Date().toISOString(), resolve: resolveAnswer,
          });
          this.#log(mission, agent, 'question', `Asks you: ${question}`);
        });
      },
    });
  }

  #onEvent(mission, rt, agent, event) {
    rt.lastActivity = Date.now();
    if (event.agentId) return; // provider-internal subagent events are not attributed to office agents
    const data = event.data || {};
    const flat = (text, max = 160) => String(text).replace(/\s+/g, ' ').trim().slice(0, max);
    switch (event.type) {
      case 'assistant.turn_start':
        agent.live = '';
        this.#setActivity(agent, 'Thinking…');
        break;
      case 'assistant.message_delta':
        agent.live = `${agent.live || ''}${typeof data.deltaContent === 'string' ? data.deltaContent : ''}`.slice(-600);
        this.#setActivity(agent, `Writing: …${agent.live.replace(/\s+/g, ' ').trim().slice(-90)}`);
        break;
      case 'assistant.reasoning':
        if (typeof data.content === 'string' && data.content.trim()) this.#log(mission, agent, 'thinking', `Thinking: ${flat(data.content)}`, data.content);
        break;
      case 'assistant.message':
        if (typeof data.content === 'string' && data.content.trim()) this.#log(mission, agent, 'message', flat(data.content), data.content);
        break;
      case 'tool.execution_start': {
        const tool = typeof data.toolName === 'string' ? data.toolName : 'a tool';
        agent.toolCount += 1;
        let label;
        if (tool === 'create_agent') label = `Creating agent: ${sanitizeText(data.arguments?.role || '', 60)}`;
        else if (tool === 'ask_owner') label = 'Asking you a question';
        else if (data.mcpServerName) label = `${shortServer(data.mcpServerName)} → ${sanitizeText(data.mcpToolName || tool, 60)}`;
        else {
          const path = rt.workDir ? safeRelativePath(data.arguments?.path || data.arguments?.filePath || data.arguments?.file_path, rt.workDir) : null;
          label = `Using ${sanitizeText(tool, 40)}${path ? ` · ${path}` : ''}`;
        }
        if (data.toolCallId) rt.calls.set(data.toolCallId, label);
        this.#setActivity(agent, label);
        let args = '';
        try { args = data.arguments === undefined ? '' : JSON.stringify(data.arguments, null, 2); } catch { args = ''; }
        this.#log(mission, agent, 'tool', label, args ? `Arguments:\n${args}` : null);
        break;
      }
      case 'tool.execution_complete': {
        const label = rt.calls.get(data.toolCallId) || sanitizeText(data.toolName || 'Tool', 60);
        rt.calls.delete(data.toolCallId);
        const output = data.result?.detailedContent || data.result?.content || '';
        if (data.success === false) {
          const reason = data.error?.message || (typeof output === 'string' ? output : '');
          this.#log(mission, agent, 'error', `${label} failed: ${flat(reason, 120)}`, reason);
          if (/auth|401|403|sign.?in|unauthor/i.test(reason) && data.mcpServerName) this.#warn(mission, `${shortServer(data.mcpServerName)} rejected authentication.`);
        } else {
          this.#log(mission, agent, 'result', `${label} done`, output || null);
        }
        break;
      }
      case 'session.mcp_server_status_changed': {
        const name = data.serverName;
        if (!name || name === 'github-mcp-server' || !['connected', 'failed', 'needs-auth'].includes(data.status)) break;
        const key = `${name}:${data.status}`;
        if (rt.mcpSeen.has(key)) break;
        rt.mcpSeen.add(key);
        const detail = data.status === 'needs-auth'
          ? 'This server is asking to sign in. If it later says "connected" the stored sign-in worked. If it stays here, sign in to this server once in GitHub Copilot (VS Code or the CLI /mcp command); AgenVerse reuses that sign-in.'
          : data.error || null;
        this.#log(mission, agent, 'mcp', `MCP ${shortServer(name)}: ${data.status}${data.status === 'failed' && data.error ? ` — ${flat(data.error, 100)}` : ''}`, detail);
        if (data.status === 'failed') this.#warn(mission, `MCP server ${shortServer(name)} failed to connect.`);
        break;
      }
      case 'session.mcp_server_tools_loaded':
        if (data.serverName && data.serverName !== 'github-mcp-server') this.#log(mission, agent, 'mcp', `MCP ${shortServer(data.serverName)}: ${data.toolCount} tools available`);
        break;
      case 'assistant.usage':
        if (Number.isFinite(data.inputTokens)) agent.tokens.input += data.inputTokens;
        if (Number.isFinite(data.outputTokens)) agent.tokens.output += data.outputTokens;
        if (Number.isFinite(data.inputTokens) || Number.isFinite(data.outputTokens)) {
          this.#log(mission, agent, 'usage', `${data.model || agent.model}: ${data.inputTokens ?? '—'} in / ${data.outputTokens ?? '—'} out tokens`);
        }
        this.#changed();
        break;
      case 'session.error':
        this.#log(mission, agent, 'error', `The provider reported a session error${data.message ? `: ${flat(data.message, 120)}` : '.'}`, data.message || null);
        break;
      default:
    }
  }

  // ----- talking to a running agent -----
  ownSessionIds() {
    const ids = new Set();
    for (const rt of this.runtimes.values()) for (const session of rt.sessions.values()) if (session?.sessionId) ids.add(session.sessionId);
    return ids;
  }

  async sendMessage(missionId, agentPublicId, text, rawImages = []) {
    const mission = this.missions.find((entry) => entry.id === missionId);
    if (!mission) throw failure('Mission not found.', 404);
    const rt = this.runtimes.get(missionId);
    const agent = mission.agents.find((entry) => entry.id === agentPublicId);
    const session = rt?.sessions.get(agentPublicId);
    if (!agent || agent.removed) throw failure('Agent not found.', 404);
    if (!rt || !session || rt.stopRequested) throw failure('This agent is not running. Start a new task to continue the work.', 409);
    if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw failure('Write a message of up to 4,000 characters.');
    const images = validateImages(rawImages);
    await session.send({
      prompt: `Message from the owner while you work. Keep doing your assigned task${agent.task ? ` ("${agent.task}")` : ''} and apply this message to it. It adds to or adjusts the task; do not ask the owner to repeat the task.\n\nOwner's message:\n${text.trim()}`,
      mode: 'immediate',
      ...(images.length ? { attachments: toAttachments(images) } : {}),
    });
    this.#log(mission, agent, 'owner', `You → ${agent.role}: ${text.trim().slice(0, 150)}`, text + (images.length ? `\n\n[${images.length} image(s) attached: ${images.map((image) => image.name).join(', ')}]` : ''));
    return { sent: true };
  }

  // One entry point for "tell this cabin something": a running Chief receives it as an addition to the same task;
  // a finished, failed, stopped or interrupted task is continued with it.
  async commandCabin(cabinId, text, rawImages = []) {
    const mission = this.#latestMission(cabinId);
    if (!mission || mission.dismissed) throw failure('This cabin has no task to continue. Start a new task.', 409);
    const chief = mission.agents[0];
    if (!chief || chief.removed) throw failure('This Chief was removed. Start a new task.', 409);
    let rt = this.runtimes.get(mission.id);
    if (rt?.done && !ACTIVE.has(mission.status)) {
      await rt.done;
      rt = this.runtimes.get(mission.id);
    }
    if (rt || ACTIVE.has(mission.status)) {
      const result = await this.sendMessage(mission.id, chief.id, text, rawImages);
      return { ...result, mode: 'sent', missionId: mission.id };
    }
    const result = await this.continueMission(mission.id, chief.id, text, rawImages);
    return { ...result, mode: 'continued', missionId: mission.id };
  }

  // ----- continuing the same cabin and the same agent session after a task ended -----
  async continueMission(missionId, agentPublicId, text, rawImages = []) {
    const mission = this.missions.find((entry) => entry.id === missionId);
    if (!mission) throw failure('Mission not found.', 404);
    if (this.clearingCabins.has(mission.cabinId)) throw failure('Cabin memory is being cleared.', 409);
    if (mission.dismissed) throw failure('This task is no longer active in the cabin. Start a new task.', 409);
    if (mission.external) throw failure(`This work continues a ${mission.external.app} session. Send that session a new prompt instead.`, 409);
    const agent = mission.agents.find((entry) => entry.id === agentPublicId);
    if (!agent || agent.removed) throw failure('Agent not found.', 404);
    const finishing = !ACTIVE.has(mission.status) && this.runtimes.get(missionId);
    if (finishing?.done) await finishing.done;
    if (this.runtimes.has(missionId) || ACTIVE.has(mission.status)) throw failure('This task is still running. Send the agent a message instead.', 409);
    if (!agent.sessionId && agent.depth !== 0) throw failure('This agent has no saved session to continue. Start a new task.', 409);
    if (mission.changes?.state === 'pending') throw failure('Apply or discard the pending changes first, then continue.', 409);
    if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw failure('Write a message of up to 4,000 characters.');
    const images = validateImages(rawImages);
    const cabin = this.cabinStore.get(mission.cabinId);
    if (!cabin) throw failure('The cabin of this task no longer exists.', 404);
    if (cabin.provider !== 'copilot') throw failure('Switch this cabin back to GitHub Copilot to continue.', 501);
    const latest = this.#latestMission(cabin.id);
    if (latest && latest.id !== mission.id) throw failure('A newer task has taken over this cabin. Clear it first or start a new task.', 409);
    const catalog = await this.getCatalog();
    if (!catalog?.connected || !catalog.models?.length) throw failure('GitHub Copilot could not be verified. Check the provider settings.', 409);
    if (!catalog.models.some((model) => model.id === agent.model)) throw failure(`The model ${agent.model} is no longer available to your Copilot account.`, 409);
    if (this.clearingCabins.has(mission.cabinId) || this.runtimes.has(missionId) || ACTIVE.has(mission.status)) throw failure('This task is still running or its memory is being cleared.', 409);

    const usable = catalog.models.filter((model) => model.id !== 'auto');
    const skills = cabin.skillIds?.length ? this.cabinStore.resolveSkills(cabin.skillIds) : [];
    const rt = {
      cabin, request: mission.request, chiefModel: mission.chiefModel, client: null, sessions: new Map(), stage: null, workDir: null, tempDir: null, stopRequested: false,
      models: usable.filter((model) => costRank(model) <= COST_RANK[cabin.maxCost]), servers: [], disabled: [], counter: 0, images,
      calls: new Map(), mcpSeen: new Set(), claims: new Map(), autoMode: cabin.autoMode === true, baseAgents: mission.agents.length - 1, skills,
      startedAt: Date.now(), handoffs: [],
    };
    const folder = cabin.workspace.mode === 'local' ? '\nYour working folder was refreshed from the owner\'s project; use relative paths and ignore older absolute paths.' : '';
    const recovery = agent.depth === 0 ? this.#recoveryPrompt(mission, text.trim(), folder) : null;
    mission.dismissed = false;
    mission.status = 'starting';
    mission.error = null;
    mission.endedAt = null;
    mission.updatedAt = new Date().toISOString();
    Object.assign(agent, { state: 'starting', error: null, endedAt: null, startedAt: new Date().toISOString(), activity: null, live: '' });
    this.runtimes.set(missionId, rt);
    this.#log(mission, agent, 'owner', `You → ${agent.role} (continuing its session): ${text.trim().slice(0, 150)}`,
      text + (images.length ? `\n\n[${images.length} image(s) attached: ${images.map((image) => image.name).join(', ')}]` : ''));
    const prompt = agent.depth === 0
      ? `Follow-up from the owner. Your earlier work and your agents' results are in this conversation; reuse them and create new agents only if the follow-up needs more work.${folder}\n\n${text.trim()}`
      : `The owner has a follow-up for you. Your earlier work is in this conversation; continue from it and return an updated, directly usable result.${folder}\n\n${text.trim()}`;
    rt.done = this.#runContinuation(mission, rt, agent, prompt, recovery).catch((error) => {
      mission.error = `Unable to save task history: ${error.message}`;
      mission.status = 'failed';
      console.error(mission.error);
      this.#changed();
    });
    this.#changed();
    return { id: mission.id, status: mission.status };
  }

  // When the Chief's saved session cannot be resumed (crash, lost session), a fresh Chief session continues from what the mission record knows.
  #recoveryPrompt(mission, text, folder) {
    const chief = mission.agents[0];
    const lines = [
      `You are taking over a cabin task whose previous Chief session ended${mission.error || chief?.error ? ` (${mission.error || chief.error})` : ''} and could not be resumed.${folder}`,
      `Original request: ${mission.request}`,
      '',
      'Agents of the previous session and what they reported:',
      ...mission.agents.slice(1).map((entry) => `- ${entry.role} (${entry.model}, ${entry.state}): task "${entry.task || '—'}"; ${entry.error ? `error: ${entry.error}` : `result: ${entry.result || 'none'}`}`),
    ];
    const owner = mission.log.filter((entry) => entry.kind === 'owner' || entry.kind === 'question').slice(-10).map((entry) => `- ${entry.detail || entry.text}`);
    if (owner.length) lines.push('', 'Owner messages and answers so far:', ...owner);
    if (chief?.result) lines.push('', `Your last reported result: ${chief.result}`);
    lines.push('', 'Do not redo finished work. Before creating anything outside the project (branches, merge requests, comments), check whether it already exists so you do not duplicate it.',
      'The owner now adds this command to the same requirement. Apply it together with the original request:', text);
    return lines.join('\n').slice(0, 12000);
  }

  async #runContinuation(mission, rt, agent, prompt, recoveryPrompt = null) {
    try {
      await this.#prepareRuntime(mission, rt, agent);
      mission.status = 'running';
      let text;
      try {
        if (!agent.sessionId && recoveryPrompt) throw Object.assign(new Error('No saved session.'), { resumeFailed: true });
        text = await this.#runAgent(mission, rt, agent, prompt, { resume: true });
      } catch (error) {
        if (!recoveryPrompt || !error?.resumeFailed || rt.stopRequested) throw error;
        this.#log(mission, agent, 'mission', 'The previous Chief session could not be resumed; a fresh Chief continues from the mission record.');
        agent.state = 'starting';
        text = await this.#runAgent(mission, rt, agent, recoveryPrompt);
      }
      agent.result = sanitizeText(text, 1500) || null;
      agent.state = 'done';
      if (agent.depth === 0) mission.summary = sanitizeMultiline(text || '', 4000) || null;
      else {
        this.#log(mission, agent, 'result', `Finished: ${agent.result?.slice(0, 160) || ''}`, text);
        // The owner gave this agent work that was not its job: the Chief takes it over and creates the right specialist.
        await this.#chiefTakesOver(mission, rt);
      }
      mission.status = 'completed';
    } catch (error) {
      const message = sanitizeText(error instanceof Error ? error.message : 'The task failed.', 300) || 'The task failed.';
      mission.status = rt.stopRequested ? 'stopped' : 'failed';
      mission.error = rt.stopRequested ? null : message;
      agent.state = rt.stopRequested ? 'stopped' : 'failed';
      agent.error = rt.stopRequested ? null : message;
      if (!rt.stopRequested) console.error('Continuing the cabin task failed:', message);
    } finally {
      await this.#finishMission(mission, rt);
    }
  }

  // ----- prompting a Copilot session that another app (Android Studio, VS Code, the CLI) has open -----
  // The other app keeps its session; AgenVerse forks it (full conversation history) and continues the fork on a
  // reviewed staged copy of the session's project folder. Nothing reaches the real folder until the owner applies it.
  async promptExternalSession(session, text, device = 'unknown') {
    if (!['mobile', 'desktop', 'unknown'].includes(device)) throw failure('Invalid device type.');
    if (!session || typeof session.id !== 'string' || !SESSION_ID.test(session.id)) throw failure('That session is not open any more.', 404);
    if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw failure('Write a prompt of 1-4,000 characters.');
    const app = appLabel(session.client);
    if (session.state === 'working') throw failure(`This ${app} session is still working. Send the prompt when it is idle.`, 409);
    if (session.state === 'waiting') throw failure(`This ${app} session is waiting for an answer. Answer it in ${app} first.`, 409);
    if (typeof session.cwd !== 'string' || !session.cwd) throw failure('This session has no project folder, so AgenVerse cannot continue it.', 409);
    const cabinId = `${SESSION_CABIN_PREFIX}${session.id}`;
    const busyWith = (mission) => mission && (this.runtimes.has(mission.id) || ACTIVE.has(mission.status) || mission.changes?.state === 'pending');
    const existing = this.#latestMission(cabinId);
    const finishing = existing && !ACTIVE.has(existing.status) && this.runtimes.get(existing.id);
    if (finishing?.done) await finishing.done;
    if (busyWith(existing)) throw failure('AgenVerse is already working on this session, or its changes are waiting for your review.', 409);
    // Same folder rules as cabin workspaces: no drive roots, system folders, or AgenVerse's own data and code.
    const folders = await stages.validateWorkspaceFolders([session.cwd], { forbidden: [this.stageRoot, ...(this.forbiddenDirs || [])] });
    const catalog = await this.getCatalog();
    if (!catalog?.connected || !catalog.models?.length) throw failure('GitHub Copilot could not be verified. Check the provider settings.', 409);
    const usable = catalog.models.filter((model) => model.id !== 'auto');
    const preferred = this.cabinStore.getDefaultChiefModel?.();
    const model = (preferred && usable.some((entry) => entry.id === preferred) ? preferred : null) || newestSonnet(usable);
    if (!model) throw failure('No Sonnet model is available. Choose a default Chief model in Settings.', 409);
    if (busyWith(this.#latestMission(cabinId))) throw failure('AgenVerse is already working on this session.', 409);

    const folderName = basename(folders[0]) || 'project';
    const commands = this.cabinStore.getSessionCommands?.() === true;
    const cabin = {
      id: cabinId, name: folderName, provider: 'copilot', chiefModel: model, chiefMode: 'hands-on', maxCost: 'medium', mcpServers: [],
      autoApproveReadOnlyMcp: false, allowShell: commands, autoMode: false, skillIds: [], workspace: { mode: 'local', path: folders[0], paths: folders },
    };
    const id = randomUUID();
    const previous = existing && !existing.dismissed && existing.summary ? existing.summary : null;
    const mission = {
      id, cabinId, cabinName: `${folderName} (${app})`, request: sanitizeText(text, 500), status: 'starting', provider: 'copilot', chiefModel: model, device,
      workspace: { mode: 'local', folder: folders[0], folders, gitlab: false },
      external: { sessionId: session.id, app, folder: folderName, title: sanitizeText(session.title || '', 110), commands },
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), endedAt: null, dismissed: false,
      agents: [], log: [], summary: null, error: null, autoApprovals: 0, warnings: [], images: [],
      changes: { state: 'none', count: 0, applied: [], conflicts: [], decidedAt: null },
    };
    const lead = this.#newAgent(mission, { role: `${app} Copilot`, parentId: null, depth: 0, model, task: text,
      reason: `Continues the conversation you started in ${app}.` });
    for (const older of this.missions) if (older.cabinId === cabinId) older.dismissed = true;
    this.missions.push(mission);
    const rt = {
      cabin, request: text, chiefModel: model, client: null, sessions: new Map(), stage: null, workDir: null, tempDir: null, stopRequested: false,
      models: usable.filter((entry) => costRank(entry) <= COST_RANK.medium), servers: [], disabled: [], counter: 0, images: [],
      calls: new Map(), mcpSeen: new Set(), claims: new Map(), autoMode: false, skills: [], startedAt: Date.now(), handoffs: [],
      external: { sessionId: session.id, app, folder: folders[0], folderName },
    };
    this.runtimes.set(id, rt);
    this.#log(mission, lead, 'mission', `Continuing the ${app} session in ${folderName} from AgenVerse${device === 'mobile' ? ' (sent from your phone)' : ''}.`, text);
    const prompt = [
      `New instruction from the owner, sent through AgenVerse${device === 'mobile' ? ' from their phone' : ''}:`,
      '',
      text.trim(),
      ...(previous ? ['', `For context, AgenVerse already handled an earlier follow-up in this project. Its report was:\n${previous.slice(0, 1500)}`] : []),
    ].join('\n');
    rt.done = this.#runExternal(mission, rt, lead, prompt).catch((error) => {
      mission.error = `Unable to save task history: ${error.message}`;
      mission.status = 'failed';
      console.error(mission.error);
      this.#changed();
    });
    return { id, status: mission.status, cabinId };
  }

  async #runExternal(mission, rt, agent, prompt) {
    try {
      await this.#prepareRuntime(mission, rt, agent);
      mission.status = 'running';
      const fork = rt.client.rpc?.sessions?.fork;
      if (typeof fork !== 'function') throw new Error('This Copilot runtime cannot copy sessions. Update @microsoft/copilot-sdk.');
      this.#log(mission, agent, 'mission', `Copying the ${rt.external.app} conversation; the original session is left as it is.`);
      const forked = await rt.client.rpc.sessions.fork({ sessionId: rt.external.sessionId, name: `AgenVerse · ${mission.cabinName}`.slice(0, 100) });
      if (!forked?.sessionId) throw new Error(`The ${rt.external.app} conversation could not be copied.`);
      agent.sessionId = forked.sessionId;
      agent.sessionIds = [forked.sessionId];
      const text = await this.#runAgent(mission, rt, agent, prompt, { resume: true });
      agent.result = sanitizeText(text, 1500) || null;
      agent.state = 'done';
      mission.summary = sanitizeMultiline(text || '', 4000) || null;
      mission.status = 'completed';
    } catch (error) {
      const message = sanitizeText(error instanceof Error ? error.message : 'The follow-up failed.', 300) || 'The follow-up failed.';
      mission.status = rt.stopRequested ? 'stopped' : 'failed';
      mission.error = rt.stopRequested ? null : message;
      agent.state = rt.stopRequested ? 'stopped' : 'failed';
      agent.error = rt.stopRequested ? null : message;
      if (!rt.stopRequested) console.error('Continuing an external session failed:', message);
    } finally {
      await this.#finishMission(mission, rt);
    }
  }

  // ----- permissions & questions -----
  async #permission(mission, rt, agent, request, invocation) {
    const kind = request?.kind;
    const deny = (feedback) => ({ kind: 'reject', feedback });
    if (rt.stopRequested || agent.removed) return { kind: 'user-not-available' };
    if (DENIED_KINDS.has(kind)) return deny('AgenVerse does not allow this kind of action.');
    if ((kind === 'read' || kind === 'write') && rt.stage) {
      const target = request.path ?? request.fileName;
      if (typeof target === 'string' && stages.isInside(rt.stage.root, resolve(rt.stage.root, target))) {
        const resolvedTarget = resolve(rt.stage.root, target);
        if (kind === 'write' && [...rt.claims].some(([claimed, owner]) => owner !== agent.id && (stages.isInside(claimed, resolvedTarget) || stages.isInside(resolvedTarget, claimed)))) {
          return deny('Another agent has claimed this path. Coordinate before writing.');
        }
        if (kind === 'write' && rt.stage.folders.length > 1 && !rt.stage.folders.some((folder) => stages.isInside(resolve(rt.stage.root, folder.prefix), resolve(rt.stage.root, target)))) {
          return deny('Write inside one of the staged folder directories.');
        }
        mission.autoApprovals += 1;
        return { kind: 'approve-once' };
      }
    }
    if (kind === 'mcp') {
      if (!rt.cabin.mcpServers.includes(request.serverName)) return deny('This MCP server is not enabled for the cabin.');
      if (request.readOnly === true && rt.cabin.autoApproveReadOnlyMcp) {
        mission.autoApprovals += 1;
        return { kind: 'approve-once' };
      }
      if (rt.autoMode && !isRiskyTool(request.toolName)) {
        mission.autoApprovals += 1;
        this.#log(mission, agent, 'approval', `Auto-approved: ${shortServer(request.serverName)} → ${sanitizeText(request.toolTitle || request.toolName || 'tool', 80)}`,
          sanitizeMultiline(JSON.stringify(request.args ?? {}, null, 2), 1500));
        return { kind: 'approve-once' };
      }
    }
    const id = invocation?.requestId || randomUUID();
    let title;
    let detail;
    let risk = 'writes';
    if (kind === 'shell') {
      title = 'Run a command';
      detail = sanitizeMultiline(request.fullCommandText || '', 1500);
      risk = 'command';
    } else if (kind === 'write') {
      title = `Edit ${sanitizeText(request.fileName || 'a file', 160)}`;
      detail = sanitizeMultiline(request.diff || request.intention || '', 3500);
    } else if (kind === 'read') {
      title = `Read ${sanitizeText(request.path || 'a path', 160)}`;
      detail = sanitizeText(request.intention || '', 300);
      risk = 'read';
    } else if (kind === 'mcp') {
      title = `${shortServer(request.serverName)} → ${sanitizeText(request.toolTitle || request.toolName || 'tool', 80)}`;
      detail = sanitizeMultiline(JSON.stringify(request.args ?? {}, null, 2), 3500);
      risk = request.readOnly === true ? 'read' : 'writes';
    } else if (kind === 'url') {
      title = 'Open a web address';
      detail = sanitizeText(request.url || '', 400);
      risk = 'network';
    } else {
      title = `Permission: ${sanitizeText(String(kind || 'unknown'), 40)}`;
      detail = sanitizeText(request?.intention || '', 300);
    }
    mission.askedApprovals = (mission.askedApprovals || 0) + 1;
    return new Promise((resolveDecision) => {
      this.approvals.set(id, {
        id, missionId: mission.id, cabinId: mission.cabinId, agentId: agent.id, role: agent.role, kind, risk, title, detail,
        toolName: kind === 'mcp' ? String(request.toolName || '') : null,
        createdAt: new Date().toISOString(), resolve: resolveDecision,
      });
      this.#log(mission, agent, 'approval', `Needs your approval: ${title}`);
    });
  }

  decideApproval(id, decision) {
    const approval = this.approvals.get(id);
    if (!approval) throw failure('This request is no longer pending.', 404);
    if (!['approve', 'reject'].includes(decision)) throw failure('Choose approve or reject.');
    this.approvals.delete(id);
    const mission = this.missions.find((entry) => entry.id === approval.missionId);
    const context = { source: 'human_response', responseCapability: 'interactive', surface: 'sdk', outcome: 'prompted_user' };
    approval.resolve(createAttributedPermissionResult(
      decision === 'approve' ? { kind: 'approve-once' } : { kind: 'reject', feedback: 'Rejected by the owner.' }, context));
    if (mission) {
      this.#log(mission, { id: approval.agentId, role: approval.role }, 'approval', `${decision === 'approve' ? 'You approved' : 'You rejected'}: ${approval.title}`);
    }
    return { id, decision, recorded: true };
  }

  // Auto mode only covers MCP calls on servers the cabin enabled. Commands, web access, paths outside the
  // copy and tools that look destructive or publish things still ask.
  setAutoMode(missionId, enabled) {
    const mission = this.missions.find((entry) => entry.id === missionId);
    const rt = this.runtimes.get(missionId);
    if (!mission || !rt) throw failure('This task is not running.', 404);
    if (typeof enabled !== 'boolean') throw failure('Auto mode must be true or false.');
    rt.autoMode = enabled;
    this.#log(mission, { id: mission.agents[0]?.id, role: 'Owner' }, 'owner', enabled
      ? 'You turned auto mode on: MCP calls on enabled servers are approved automatically (risky tools, commands and web access still ask).'
      : 'You turned auto mode off: every approval asks you again.');
    let released = 0;
    if (enabled) {
      for (const item of [...this.approvals.values()]) {
        if (item.missionId === missionId && item.kind === 'mcp' && !isRiskyTool(item.toolName)) { this.decideApproval(item.id, 'approve'); released += 1; }
      }
    }
    this.refresh();
    return { autoMode: enabled, released };
  }

  decideAllApprovals(decision, missionId = null) {
    if (!['approve', 'reject'].includes(decision)) throw failure('Choose approve or reject.');
    const ids = [...this.approvals.values()].filter((item) => !missionId || item.missionId === missionId).map((item) => item.id);
    for (const id of ids) this.decideApproval(id, decision);
    return { decided: ids.length, decision };
  }

  answerQuestion(id, body) {
    const question = this.questions.get(id);
    if (!question) throw failure('This question is no longer pending.', 404);
    const choice = Number.isInteger(body?.choiceIndex) && body.choiceIndex >= 0 && body.choiceIndex < question.choices.length
      ? question.choices[body.choiceIndex] : null;
    const answer = choice ?? body?.answer;
    if (typeof answer !== 'string' || !answer.trim() || answer.length > 4000) throw failure('Provide an answer of up to 4,000 characters.');
    this.questions.delete(id);
    question.resolve(`The owner answered: ${answer.trim()}`);
    const mission = this.missions.find((entry) => entry.id === question.missionId);
    if (mission) this.#log(mission, { id: question.agentId, role: question.role }, 'question', 'You answered the question.');
    return { id, recorded: true };
  }

  #resolvePending(missionId, reason) {
    for (const [id, question] of this.questions) {
      if (question.missionId !== missionId) continue;
      this.questions.delete(id);
      question.resolve(`The owner could not answer: ${reason}`);
    }
    for (const [id, approval] of this.approvals) {
      if (approval.missionId !== missionId) continue;
      this.approvals.delete(id);
      approval.resolve({ kind: 'user-not-available' });
    }
  }

  async removeAgent(missionId, agentId) {
    const mission = this.missions.find((entry) => entry.id === missionId);
    if (!mission) throw failure('Mission not found.', 404);
    if (this.clearingCabins.has(mission.cabinId)) throw failure('Cabin memory is being cleared.', 409);
    const agent = mission.agents.find((entry) => entry.id === agentId);
    if (!agent || agent.removed) throw failure('Agent not found.', 404);
    const rt = this.runtimes.get(missionId);
    const affected = new Set([agent.id]);
    for (const entry of mission.agents) {
      if (affected.has(entry.parentId)) affected.add(entry.id);
    }
    const targets = mission.agents.filter((entry) => affected.has(entry.id) && !entry.removed)
      .sort((a, b) => b.depth - a.depth);
    for (const entry of targets) entry.removed = true;
    if (agent.depth === 0 && rt) {
      rt.stopRequested = true;
      this.#resolvePending(missionId, 'the Chief was removed.');
      rt.forceStop = setTimeout(() => { void rt.client?.stop().catch((error) => console.error('Unable to stop Copilot client:', error.message)); }, 10_000);
      rt.forceStop.unref?.();
    } else {
      for (const [id, question] of this.questions) {
        if (question.missionId !== missionId || !affected.has(question.agentId)) continue;
        this.questions.delete(id);
        question.resolve('The owner could not answer: the agent was removed.');
      }
      for (const [id, approval] of this.approvals) {
        if (approval.missionId !== missionId || !affected.has(approval.agentId)) continue;
        this.approvals.delete(id);
        approval.resolve({ kind: 'user-not-available' });
      }
    }
    const errors = [];
    for (const entry of targets) {
      const session = rt?.sessions.get(entry.id);
      if (!session) continue;
      try {
        await session.abort();
      } catch (error) {
        entry.removed = false;
        errors.push(`${entry.role}: ${error instanceof Error ? error.message : 'abort failed'}`);
      }
    }
    this.#log(mission, agent, errors.length ? 'error' : 'agent', errors.length
      ? `Some agents could not be stopped: ${errors.join('; ')}`
      : `You removed ${agent.role}${targets.length > 1 ? ` and ${targets.length - 1} delegated agent(s)` : ''}. The mission log was kept.`);
    await this.flush();
    if (errors.length) throw failure(`Some agents could not be stopped: ${errors.join('; ')}`, 500);
    return { removed: targets.length, stopping: Boolean(rt) };
  }

  isClearingCabin(cabinId) {
    return this.clearingCabins.has(cabinId);
  }

  async clearCabinMemory(cabinId) {
    if (!this.cabinStore.get(cabinId)) throw failure('Cabin not found.', 404);
    if (this.clearingCabins.has(cabinId)) throw failure('Cabin memory is already being cleared.', 409);
    const missions = this.missions.filter((mission) => mission.cabinId === cabinId);
    if (missions.some((mission) => this.runtimes.has(mission.id) || ACTIVE.has(mission.status))) {
      throw failure('Stop the cabin’s running task and wait for it to finish first.', 409);
    }
    if (missions.some((mission) => mission.changes?.state === 'pending')) {
      throw failure('Apply or discard all pending staged changes before clearing memory.', 409);
    }
    this.clearingCabins.add(cabinId);
    let client;
    try {
      const sessionIds = new Set(missions.flatMap((mission) => mission.agents.flatMap((agent) =>
        [...(agent.sessionIds || []), ...(agent.sessionId ? [agent.sessionId] : [])])));
      if (sessionIds.size) {
        client = this.createClient({ mode: 'coding-agent', github: { useLoggedInUser: true }, observability: { logLevel: 'error' } });
        await client.start();
        for (const id of sessionIds) {
          if (await client.getSessionMetadata(id)) await client.deleteSession(id);
          for (const mission of missions) for (const agent of mission.agents) {
            if (agent.sessionId === id) delete agent.sessionId;
            if (agent.sessionIds) agent.sessionIds = agent.sessionIds.filter((entry) => entry !== id);
          }
          await this.flush();
        }
      }
      this.#syncTaskHistory();
      const before = this.missions;
      const beforeHistory = new Map(this.taskHistory);
      this.missions = this.missions.filter((mission) => mission.cabinId !== cabinId);
      for (const [id, task] of this.taskHistory) if (task.cabinId === cabinId) this.taskHistory.delete(id);
      try {
        await this.flush();
      } catch (error) {
        this.missions = before;
        this.taskHistory = beforeHistory;
        throw error;
      }
      this.#changed();
      return { clearedMissions: missions.length, clearedSessions: sessionIds.size };
    } finally {
      try { if (client) await client.stop(); } finally { this.clearingCabins.delete(cabinId); }
    }
  }

  async stopMission(id) {
    const rt = this.runtimes.get(id);
    const mission = this.missions.find((entry) => entry.id === id);
    if (!mission) throw failure('Mission not found.', 404);
    if (!rt) throw failure('This mission is not running.', 409);
    rt.stopRequested = true;
    this.#log(mission, null, 'mission', 'Stop requested by you.');
    this.#resolvePending(id, 'the mission was stopped.');
    await Promise.allSettled([...rt.sessions.values()].map((session) => session.abort()));
    // If a provider ignores the abort, stopping the client ends its runtime and releases every waiting call.
    rt.forceStop = setTimeout(() => { void rt.client?.stop().catch(() => {}); }, 10_000);
    rt.forceStop.unref?.();
    return { id, stopping: true };
  }

  // ----- reviewing staged changes -----
  async #stageFor(mission) {
    const rt = this.runtimes.get(mission.id);
    if (rt) throw failure('Wait for the mission to finish before reviewing changes.', 409);
    if (!mission.workspace.stageId) throw failure('This mission has no staged changes.', 404);
    return stages.loadStage(join(this.stageRoot, mission.workspace.stageId));
  }

  async getChanges(id) {
    const mission = this.missions.find((entry) => entry.id === id);
    if (!mission) throw failure('Mission not found.', 404);
    const stage = await this.#stageFor(mission);
    const changes = await stages.listChanges(stage);
    let budget = 400_000;
    return changes.map((change) => {
      const diff = change.diff && change.diff.length <= budget ? sanitizeMultiline(change.diff, budget) : null;
      if (diff) budget -= diff.length;
      return { ...change, diff, diffOmitted: change.diff != null && diff == null };
    });
  }

  // Before and after text of one pending file, for the editor's side-by-side review.
  async getChangeFile(id, path) {
    const mission = this.missions.find((entry) => entry.id === id);
    if (!mission) throw failure('Mission not found.', 404);
    if (typeof path !== 'string' || !path || path.length > 1024) throw failure('Choose a changed file.');
    const stage = await this.#stageFor(mission);
    if (!(await stages.listChanges(stage)).some((change) => change.path === path)) throw failure('That file is not a pending change.', 404);
    return stages.readChangeFiles(stage, path);
  }

  // approve: apply the given files (all pending files when none are given). Files left out are discarded unless
  //          keepRest is set, which keeps them under review (per-file Accept in an editor).
  // reject:  discard everything, or only the given files so the rest stay under review.
  // Decisions for one task run one at a time: two people (website, phone, editor) deciding at once must not both act on
  // the same staged files. The second one then sees the outcome of the first and is refused or applies nothing twice.
  decideChanges(id, request) {
    const previous = this.reviewLocks.get(id) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(() => this.#decideChangesNow(id, request));
    const tail = run.catch(() => {});
    this.reviewLocks.set(id, tail);
    void tail.then(() => { if (this.reviewLocks.get(id) === tail) this.reviewLocks.delete(id); });
    return run;
  }

  async #decideChangesNow(id, { decision, paths, keepRest = false }) {
    const mission = this.missions.find((entry) => entry.id === id);
    if (!mission) throw failure('Mission not found.', 404);
    if (mission.changes?.state !== 'pending') throw failure('There are no pending changes for this mission.', 409);
    if (!['approve', 'reject'].includes(decision)) throw failure('Choose approve or reject.');
    const stage = await this.#stageFor(mission);
    const chosen = Array.isArray(paths) ? paths.filter((path) => typeof path === 'string') : null;
    const decidedAt = new Date().toISOString();
    const finish = async (state) => {
      await stages.discardStage(stage, this.stageRoot);
      mission.changes = { ...mission.changes, state, count: 0, decidedAt };
      if (mission.status === 'review') mission.status = 'completed';
    };
    if (decision === 'reject') {
      if (!chosen?.length) {
        await finish('rejected');
        this.#log(mission, null, 'review', 'You rejected the staged changes. Your project folder was not modified.');
        await this.flush();
        return { state: 'rejected', remaining: 0 };
      }
      const result = await stages.revertChanges(stage, chosen);
      const remaining = (await stages.listChanges(stage)).length;
      mission.changes = { ...mission.changes, rejected: [...(mission.changes.rejected || []), ...result.reverted] };
      if (remaining) mission.changes = { ...mission.changes, state: 'pending', count: remaining, decidedAt };
      else await finish(mission.changes.applied?.length ? 'partial' : 'rejected');
      this.#log(mission, null, 'review', `You rejected ${result.reverted.length} file${result.reverted.length === 1 ? '' : 's'}${remaining ? `; ${remaining} still wait for your review` : ''}. Your project folder was not modified.`);
      await this.flush();
      return { state: mission.changes.state, remaining, ...result };
    }
    const pending = (await stages.listChanges(stage)).map((change) => change.path);
    const selected = chosen ?? pending;
    const result = await stages.applyChanges(stage, selected);
    const applied = keepRest ? [...(mission.changes.applied || []), ...result.applied] : result.applied;
    const held = result.conflicts.length || result.skipped.length;
    const remaining = held || keepRest ? (await stages.listChanges(stage)).length : 0;
    if (held || (keepRest && remaining)) {
      // Keep the staged copy so failed or not yet decided files are not lost.
      mission.changes = { ...mission.changes, state: 'pending', count: remaining, applied, conflicts: result.conflicts.map((entry) => entry.path), decidedAt };
    } else {
      const discarded = Boolean(mission.changes.rejected?.length) || (!keepRest && result.applied.length !== pending.length);
      await finish(discarded ? 'partial' : 'applied');
      mission.changes = { ...mission.changes, applied, conflicts: [] };
    }
    this.#log(mission, null, 'review', `You approved ${result.applied.length} of ${pending.length} changes${result.conflicts.length ? `; ${result.conflicts.length} conflicted and were not applied` : ''}.`);
    await this.flush();
    return { state: mission.changes.state, remaining, ...result };
  }

  dismissMission(id) {
    const mission = this.missions.find((entry) => entry.id === id);
    if (!mission) throw failure('Mission not found.', 404);
    if (this.runtimes.has(id)) throw failure('Stop the mission before dismissing it.', 409);
    if (mission.changes?.state === 'pending') throw failure('Approve or reject the staged changes first.', 409);
    mission.dismissed = true;
    this.#changed();
    return { id, dismissed: true };
  }

  async shutdown() {
    await Promise.allSettled([...this.runtimes.keys()].map((id) => this.stopMission(id)));
    await this.flush();
  }
}
