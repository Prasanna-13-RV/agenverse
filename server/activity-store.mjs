import { randomBytes, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeText } from './provider-adapters.mjs';

const DATA_DIRECTORY = fileURLToPath(new URL('../data/', import.meta.url));
const EVENT_STATUSES = new Set(['working', 'sleeping', 'needs-you', 'idle', 'handoff', 'waiting', 'rejected', 'blocked', 'done']);

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return structuredClone(fallback);
    throw error;
  }
}

async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, path);
}

async function atomicText(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, value, { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, path);
}

function cleanTimestamp(value) {
  const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(timestamp) ? new Date().toISOString() : new Date(timestamp).toISOString();
}

function eventRecord(input, receivedAt) {
  if (!input || typeof input !== 'object' || !['copilot', 'claude', 'agenverse'].includes(input.provider)) return null;
  return {
    id: randomUUID(),
    providerEventId: sanitizeText(input.providerEventId || '', 200) || null,
    timestamp: cleanTimestamp(input.timestamp || receivedAt),
    sessionId: sanitizeText(input.sessionId || '', 160) || null,
    provider: input.provider,
    model: sanitizeText(input.model || '', 120) || null,
    agentId: sanitizeText(input.agentId || '', 160) || null,
    eventType: sanitizeText(input.eventType || '', 100) || 'unknown',
    taskId: sanitizeText(input.taskId || '', 160) || null,
    tool: sanitizeText(input.tool || '', 100) || null,
    filePath: sanitizeText(input.filePath || '', 240) || null,
    commandSummary: sanitizeText(input.commandSummary || '', 200) || null,
    status: EVENT_STATUSES.has(input.status) ? input.status : null,
    message: sanitizeText(input.message || '', 320) || null,
    fromAgent: sanitizeText(input.fromAgent || '', 160) || null,
    toAgent: sanitizeText(input.toAgent || '', 160) || null,
    attributionSource: sanitizeText(input.attributionSource || 'unattributed', 80) || 'unattributed',
  };
}

function lastEventTime(events) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const time = Date.parse(events[index].timestamp);
    if (!Number.isNaN(time)) return time;
  }
  return null;
}

export class ActivityStore {
  static async open({ directory = DATA_DIRECTORY } = {}) {
    const store = new ActivityStore(directory);
    await store.#load();
    return store;
  }

  constructor(directory) {
    this.directory = directory;
    this.eventPath = join(directory, 'events.jsonl');
    this.taskPath = join(directory, 'tasks.json');
    this.sessionPath = join(directory, 'sessions.json');
    this.statusPath = join(directory, 'team-status.json');
    this.claudeHookTokenPath = join(directory, '.claude-hook-token');
    this.events = [];
    this.tasks = [];
    this.sessions = [];
    this.runtimeAgents = new Map();
    this.rosterIds = null;
    this.listeners = new Set();
    this.providerEventKeys = new Set();
    this.persistenceQueue = Promise.resolve();
    this.startedAt = new Date().toISOString();
    this.workspaceRoot = fileURLToPath(new URL('../../', import.meta.url));
    this.pendingApprovals = new Map();
    this.pendingQuestions = new Map();
  }

  async #load() {
    await mkdir(this.directory, { recursive: true });
    try {
      await readFile(this.claudeHookTokenPath, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await writeFile(this.claudeHookTokenPath, randomBytes(32).toString('hex'), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    }
    const rawEvents = await readFile(this.eventPath, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    for (const line of rawEvents.split(/\r?\n/)) {
      if (!line) continue;
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object' || typeof parsed.id !== 'string') continue;
      this.events.push(parsed);
      if (parsed.providerEventId && parsed.sessionId) {
        this.providerEventKeys.add(`${parsed.provider}:${parsed.sessionId}:${parsed.providerEventId}`);
      }
    }
    this.tasks = await readJson(this.taskPath, []);
    this.sessions = await readJson(this.sessionPath, []);
    for (const session of this.sessions) {
      session.eventCount = this.events.filter((event) => event.sessionId === session.sessionId).length;
    }

    const interruptedAt = new Date().toISOString();
    const previouslyActive = this.tasks.filter((task) => ['queued', 'working', 'waiting', 'handoff'].includes(task.status));
    for (const task of previouslyActive) {
      task.status = 'interrupted';
      task.updatedAt = interruptedAt;
      const session = this.sessions.find((item) => item.taskId === task.taskId && item.status === 'working');
      if (session) {
        session.status = 'interrupted';
        session.endedAt = interruptedAt;
      }
      this.events.push(eventRecord({
        timestamp: interruptedAt,
        sessionId: session?.sessionId,
        provider: 'agenverse',
        agentId: task.owner,
        eventType: 'task.interrupted',
        taskId: task.taskId,
        status: 'rejected',
        message: 'AgenVerse restarted before this task completed.',
        attributionSource: 'verified_restart_recovery',
      }, interruptedAt));
      if (session) session.eventCount += 1;
    }
    for (const task of this.tasks) {
      if (!task.owner || !task.provider) continue;
      this.#setRuntimeAgent(task.owner, {
        name: task.owner,
        provider: task.provider,
        model: task.model || null,
        state: task.status === 'completed' ? 'done'
          : ['failed', 'cancelled', 'interrupted'].includes(task.status) ? 'rejected'
            : ['working', 'queued', 'waiting', 'handoff'].includes(task.status) ? 'working' : 'idle',
        currentTask: task.title || '—',
        since: task.updatedAt || task.createdAt || null,
      });
    }
    if (previouslyActive.length) {
      await this.#writeTasks();
      await this.#writeSessions();
      await atomicText(this.eventPath, this.events.map((event) => JSON.stringify(event)).join('\n') + '\n');
    }
    await this.#writeStatus();
  }

  #enqueuePersistence(operation) {
    this.persistenceQueue = this.persistenceQueue
      .then(operation)
      .catch((error) => {
        console.error('AgenVerse activity persistence failed:', error.message);
      });
    return this.persistenceQueue;
  }

  async #writeTasks() {
    await atomicJson(this.taskPath, this.tasks);
  }

  async #writeSessions() {
    await atomicJson(this.sessionPath, this.sessions);
  }

  async #writeStatus() {
    await atomicJson(this.statusPath, this.getStatus());
  }

  #queueSnapshotWrites({ tasks = false, sessions = false } = {}) {
    return this.#enqueuePersistence(async () => {
      if (tasks) await this.#writeTasks();
      if (sessions) await this.#writeSessions();
      await this.#writeStatus();
    });
  }

  ingest(input) {
    const receivedAt = new Date().toISOString();
    const record = eventRecord(input, receivedAt);
    if (!record) return Promise.resolve(null);
    const key = record.providerEventId && record.sessionId
      ? `${record.provider}:${record.sessionId}:${record.providerEventId}`
      : null;
    if (key && this.providerEventKeys.has(key)) return Promise.resolve(null);
    if (key) this.providerEventKeys.add(key);
    this.events.push(record);
    this.#applyEvent(record);
    this.#notify({ type: 'activity.event', event: record });
    return this.#enqueuePersistence(async () => {
      await appendFile(this.eventPath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
      if (record.sessionId && this.sessions.some((session) => session.sessionId === record.sessionId)) {
        await this.#writeSessions();
      }
      await this.#writeStatus();
    }).then(() => record);
  }

  #applyEvent(event) {
    if (event.filePath && event.eventType === 'file.changed') {
      const task = this.tasks.find((item) => item.taskId === event.taskId);
      if (task) task.updatedAt = event.timestamp;
    }
    if (event.sessionId) {
      const session = this.sessions.find((item) => item.sessionId === event.sessionId);
      if (session) {
        session.eventCount = (session.eventCount || 0) + 1;
        if (event.model) session.model = event.model;
        const task = this.tasks.find((item) => item.taskId === session.taskId);
        if (event.agentId === session.agentId && task && ['queued', 'working', 'waiting', 'handoff'].includes(task.status)) {
          const current = this.runtimeAgents.get(session.agentId);
          const state = event.status && ['working', 'waiting', 'handoff', 'rejected', 'blocked'].includes(event.status)
            ? event.status : current?.state || 'working';
          this.#setRuntimeAgent(session.agentId, {
            state,
            message: event.message || current?.message,
            since: state !== current?.state ? event.timestamp : current?.since,
          });
        }
      }
    }
  }

  async createTask({ owner, prompt, provider = 'copilot', model }) {
    if (typeof prompt !== 'string' || prompt.trim().length === 0 || prompt.length > 4000) {
      const error = new Error('Task prompt must contain between 1 and 4,000 characters.');
      error.status = 400;
      throw error;
    }
    const now = new Date().toISOString();
    const safePrompt = sanitizeText(prompt, 320);
    const task = {
      taskId: randomUUID(),
      title: safePrompt || 'AgenVerse provider task',
      description: safePrompt || '—',
      owner,
      assignedAgents: [owner],
      status: 'queued',
      priority: 'normal',
      dependencies: [],
      createdAt: now,
      updatedAt: now,
      provider,
      model: sanitizeText(model || '', 120) || null,
      outputSummary: null,
      error: null,
    };
    this.tasks.push(task);
    await this.#queueSnapshotWrites({ tasks: true });
    this.#notify({ type: 'activity.snapshot' });
    return task;
  }

  async createSession({ sessionId, taskId, agentId, provider, model }) {
    const now = new Date().toISOString();
    const session = {
      sessionId,
      taskId,
      agentId,
      provider,
      model: sanitizeText(model || '', 120) || null,
      status: 'working',
      startedAt: now,
      endedAt: null,
      outputSummary: null,
      error: null,
      eventCount: 0,
    };
    this.sessions.push(session);
    await this.updateTask(taskId, { status: 'working' }, false);
    this.#setRuntimeAgent(agentId, { provider, model, state: 'working', since: now, message: 'Provider session started.', currentTask: this.getTask(taskId)?.title || '—' });
    await this.#queueSnapshotWrites({ sessions: true, tasks: true });
    this.#notify({ type: 'activity.snapshot' });
    return session;
  }

  async updateTask(taskId, changes, persist = true) {
    const task = this.tasks.find((item) => item.taskId === taskId);
    if (!task) return null;
    Object.assign(task, changes, { updatedAt: new Date().toISOString() });
    if (persist) await this.#queueSnapshotWrites({ tasks: true });
    this.#notify({ type: 'activity.snapshot' });
    return task;
  }

  async finishTask(taskId, sessionId, { status, outputSummary = null, error = null } = {}) {
    const now = new Date().toISOString();
    const task = this.tasks.find((item) => item.taskId === taskId);
    if (!task) return;
    task.status = status;
    task.updatedAt = now;
    task.outputSummary = sanitizeText(outputSummary || '', 400) || null;
    task.error = sanitizeText(error || '', 240) || null;
    const session = this.sessions.find((item) => item.sessionId === sessionId);
    if (session) {
      session.status = status;
      session.endedAt = now;
      session.outputSummary = task.outputSummary;
      session.error = task.error;
    }
    const state = status === 'completed' ? 'done' : 'rejected';
    this.#setRuntimeAgent(task.owner, {
      state, currentTask: task.title, provider: task.provider, model: task.model, since: now,
      message: status === 'completed' ? 'Provider task completed.' : task.error || `Provider task ${status}.`,
    });
    const eventType = status === 'completed' ? 'task.completed' : status === 'cancelled' ? 'task.rejected' : 'task.failed';
    await this.ingest({
      timestamp: now,
      sessionId,
      provider: task.provider,
      agentId: task.owner,
      model: task.model,
      eventType,
      taskId,
      status: state,
      message: status === 'completed' ? 'Provider task completed.' : `Provider task ${status}.`,
      attributionSource: 'copilot_task_lifecycle',
    });
    await this.#queueSnapshotWrites({ tasks: true, sessions: true });
    this.#notify({ type: 'activity.snapshot' });
  }

  setAgentRuntime(agentId, patch) {
    this.#setRuntimeAgent(agentId, patch);
    this.#notify({ type: 'activity.snapshot' });
    return this.#enqueuePersistence(() => this.#writeStatus());
  }

  #setRuntimeAgent(agentId, patch) {
    if (!agentId) return;
    const existing = this.runtimeAgents.get(agentId) || {
      id: agentId,
      name: agentId,
      provider: null,
      model: null,
      state: 'idle',
      message: null,
      currentTask: null,
      currentFile: null,
      lastTool: null,
      toolCount: 0,
      filesTouched: [],
      since: null,
    };
    const next = { ...existing, ...patch };
    this.runtimeAgents.set(agentId, next);
  }

  addPendingApproval({ requestId, sessionId, taskId, agentId, kind, intention, summary, risk }) {
    const approval = {
      requestId,
      sessionId,
      taskId,
      agentId,
      kind,
      intention: sanitizeText(intention || '', 240) || 'Copilot requested a permission decision.',
      summary: sanitizeText(summary || '', 400) || null,
      risk: sanitizeText(risk || '', 240) || null,
      createdAt: new Date().toISOString(),
    };
    this.pendingApprovals.set(requestId, approval);
    this.#setRuntimeAgent(agentId, { state: 'waiting', message: 'Waiting for your approval.' });
    this.#notify({ type: 'activity.approval', approval });
    void this.#queueSnapshotWrites();
    return approval;
  }

  removePendingApproval(requestId) {
    const approval = this.pendingApprovals.get(requestId);
    if (!approval) return null;
    this.pendingApprovals.delete(requestId);
    this.#setRuntimeAgent(approval.agentId, { state: 'working', message: 'Approval decision recorded.' });
    this.#notify({ type: 'activity.snapshot' });
    void this.#queueSnapshotWrites();
    return approval;
  }

  addPendingQuestion(question) {
    this.pendingQuestions.set(question.requestId, question);
    this.#setRuntimeAgent(question.agentId, { state: 'waiting', message: question.question });
    this.#notify({ type: 'activity.question', question });
    void this.#queueSnapshotWrites();
  }

  removePendingQuestion(requestId) {
    const question = this.pendingQuestions.get(requestId);
    if (!question) return null;
    this.pendingQuestions.delete(requestId);
    this.#notify({ type: 'activity.snapshot' });
    void this.#queueSnapshotWrites();
    return question;
  }

  setRoster(agents) {
    this.rosterIds = new Set(agents.map((agent) => agent.id));
    for (const [id, agent] of this.runtimeAgents) {
      const known = agents.find((entry) => entry.id === id);
      if (known) {
        agent.name = known.displayName;
        agent.role = known.role;
      }
    }
  }

  #notify(message) {
    for (const listener of this.listeners) {
      try {
        listener(message);
      } catch (error) {
        console.error('AgenVerse activity listener failed:', error.message);
      }
    }
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getTask(taskId) {
    return this.tasks.find((task) => task.taskId === taskId) || null;
  }

  getEvents({ sessionId = null, limit = 50 } = {}) {
    const selected = sessionId ? this.events.filter((event) => event.sessionId === sessionId) : this.events;
    return selected.slice(-Math.min(Math.max(Number(limit) || 50, 1), 500)).reverse();
  }

  getTasks() {
    return [...this.tasks].reverse();
  }

  getSessions() {
    return [...this.sessions].reverse().map(({ sessionId, taskId, agentId, provider, model, status, startedAt, endedAt, outputSummary, error }) => ({
      sessionId, taskId, agentId, provider, model, status, startedAt, endedAt, outputSummary, error,
      eventCount: this.events.filter((event) => event.sessionId === sessionId).length,
    }));
  }

  getStatus() {
    const now = Date.now();
    const activeTasks = this.tasks.filter((task) => ['queued', 'working', 'waiting', 'handoff'].includes(task.status));
    const pending = this.pendingApprovals.size > 0 || this.pendingQuestions.size > 0;
    const recentEventTime = lastEventTime(this.events);
    const mode = pending ? 'needs-you'
      : activeTasks.length ? 'working'
        : recentEventTime !== null && now - recentEventTime < 180_000 ? 'working' : 'sleeping';
    const statusAgents = [...this.runtimeAgents.values()]
      .filter((agent) => this.rosterIds === null || this.rosterIds.has(agent.id))
      .map((agent) => {
      const events = this.events.filter((event) => event.sessionId && event.agentId === agent.id);
      const latest = [...events].reverse().find((event) => event.status);
      const touched = [...new Set(events.filter((event) => event.eventType === 'file.changed' && event.filePath).map((event) => event.filePath))];
      return {
        id: agent.id,
        name: agent.name,
        provider: agent.provider || '—',
        model: agent.model || '—',
        state: [...this.pendingApprovals.values(), ...this.pendingQuestions.values()].some((item) => item.agentId === agent.id) ? 'waiting' : agent.state,
        message: agent.message || latest?.message || '—',
        currentTask: agent.currentTask || '—',
        currentFile: [...events].reverse().find((event) => event.filePath)?.filePath || '—',
        lastTool: [...events].reverse().find((event) => event.tool)?.tool || '—',
        toolCount: events.filter((event) => event.eventType === 'tool.execution_complete').length,
        filesTouched: touched,
        lastActivityAt: events.length ? events[events.length - 1].timestamp : null,
        since: agent.since || '—',
      };
      });
    const minuteAgo = now - 60_000;
    const fileEvents = this.events.filter((event) => event.eventType === 'file.changed' && event.filePath);
    const rejected = this.events.filter((event) => event.status === 'rejected');
    const blocked = this.events.filter((event) => event.status === 'blocked' || (event.eventType === 'permission.decision' && event.status === 'rejected' && event.tool));
    const completed = this.tasks.filter((task) => task.status === 'completed').length;
    const uniqueFiles = new Set(fileEvents.map((event) => event.filePath));
    const latestTask = this.tasks[this.tasks.length - 1];
    const activeSession = this.sessions.find((session) => session.status === 'working');
    const currentObjective = activeTasks[0]?.title || latestTask?.title || '—';

    return {
      mode,
      sessionStart: activeSession?.startedAt || this.sessions[this.sessions.length - 1]?.startedAt || '—',
      runtimeSec: Math.max(0, Math.floor((now - Date.parse(this.startedAt)) / 1000)),
      lastEventAgoSec: recentEventTime === null ? '—' : Math.max(0, Math.floor((now - recentEventTime) / 1000)),
      agents: statusAgents,
      tasks: this.getTasks(),
      events: this.getEvents({ limit: 50 }),
      project: {
        currentObjective,
        milestones: [],
        deliverables: [...uniqueFiles],
        decisions: this.events.filter((event) => event.eventType === 'permission.decision').map((event) => event.message),
        qaResults: [],
        evidence: [...uniqueFiles],
        validationResults: [],
      },
      statistics: {
        handoffs: this.events.filter((event) => event.status === 'handoff').length,
        rejectedActions: rejected.length,
        blockedCommands: blocked.length,
        filesChanged: uniqueFiles.size,
        tasksCompleted: completed,
        activeAgents: statusAgents.filter((agent) => ['working', 'handoff', 'waiting'].includes(agent.state)).length,
        eventsPerMinute: this.events.filter((event) => Date.parse(event.timestamp) >= minuteAgo).length,
      },
    };
  }

  async waitForPersistence() {
    await this.persistenceQueue;
  }

  async getClaudeHookToken() {
    return (await readFile(this.claudeHookTokenPath, 'utf8')).trim();
  }
}

export function getActivityDataDirectory() {
  return DATA_DIRECTORY;
}
