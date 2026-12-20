import { ApiError } from './client.ts';
import type { OfficeApi } from './client.ts';
import { ConnectionError, SUPPORTED_API_VERSION } from './connection.ts';
import type { Connection } from './connection.ts';
import { Emitter } from './emitter.ts';
import { taskViews } from './tasks.ts';
import { ACTIVE_STATUSES, FINISHED_STATUSES } from './types.ts';
import type { Approval, ConnectionStatus, ExternalSession, MissionStatus, OfficeSnapshot, OfficeState, Question, TaskView } from './types.ts';

/** Things worth telling the user about, derived from changes between snapshots. */
export type OfficeEvent =
  | { kind: 'approval'; item: Approval }
  | { kind: 'question'; item: Question }
  | { kind: 'finished'; task: TaskView }
  | { kind: 'connected' }
  | { kind: 'disconnected'; status: ConnectionStatus };

export interface StoreDeps {
  discover(): Promise<Connection>;
  createClient(connection: Connection): OfficeApi;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /** How often the list of other apps' sessions is refreshed; 0 turns it off. */
  sessionsIntervalMs?: number;
}

const OFFLINE: ConnectionStatus = { phase: 'connecting', message: 'Connecting to AgenVerse…' };

export function describeFailure(error: unknown): ConnectionStatus {
  if (error instanceof ConnectionError) {
    return { phase: error.code === 'not-running' ? 'offline' : 'setup', message: error.message, hint: error.hint };
  }
  if (error instanceof ApiError) {
    if (error.status === 401) return { phase: 'setup', message: 'AgenVerse did not accept the editor access token.', hint: 'Restart AgenVerse, then use "AgenVerse: Reconnect".' };
    if (error.status === 403 || error.status === 404) {
      return { phase: 'setup', message: 'This AgenVerse is too old for the extension.', hint: 'Update AgenVerse (git pull, npm install), then restart it.' };
    }
    if (error.status === 0) return { phase: 'offline', message: 'AgenVerse is not reachable.', hint: 'Start it with npm start in the AgenVerse folder.' };
  }
  return { phase: 'reconnecting', message: error instanceof Error ? error.message : 'The connection to AgenVerse was lost.' };
}

export class OfficeStore {
  readonly onDidChange = new Emitter<OfficeState>();
  readonly onEvent = new Emitter<OfficeEvent>();

  private readonly deps: StoreDeps;
  private current: OfficeState = { connection: OFFLINE, snapshot: null, sessions: [] };
  private api: OfficeApi | null = null;
  private controller: AbortController | null = null;
  private loop: Promise<void> | null = null;
  private primed = false;
  private readonly seenItems = new Set<string>();
  private readonly seenStatus = new Map<string, { missionId: string | null; status: MissionStatus }>();

  constructor(deps: StoreDeps) {
    this.deps = deps;
  }

  get state(): OfficeState { return this.current; }
  get connected(): boolean { return this.current.connection.phase === 'connected'; }

  /** The server connection, or an error that says what to do when there is none. */
  get client(): OfficeApi {
    if (!this.api || !this.connected) throw new Error(`AgenVerse is not connected. ${this.current.connection.hint ?? this.current.connection.message}`);
    return this.api;
  }

  start(): void {
    if (this.controller) return;
    const controller = new AbortController();
    this.controller = controller;
    this.loop = this.run(controller.signal).catch((error) => console.error('AgenVerse connection loop stopped:', error));
  }

  async stop(): Promise<void> {
    this.controller?.abort();
    this.controller = null;
    await this.loop;
    this.loop = null;
  }

  /** Drops the current connection and connects again right away. */
  async reconnect(): Promise<void> {
    await this.stop();
    this.setConnection(OFFLINE);
    this.start();
  }

  private set(next: Partial<OfficeState>): void {
    this.current = { ...this.current, ...next };
    this.onDidChange.emit(this.current);
  }

  private setConnection(connection: ConnectionStatus): void {
    const was = this.current.connection;
    if (was.phase === connection.phase && was.message === connection.message && was.hint === connection.hint) return;
    this.set({ connection });
  }

  private async run(signal: AbortSignal): Promise<void> {
    let attempt = 0;
    while (!signal.aborted) {
      let stopSessions: (() => void) | null = null;
      try {
        this.setConnection(attempt === 0 ? OFFLINE : { phase: 'reconnecting', message: 'Reconnecting to AgenVerse…' });
        const connection = await this.deps.discover();
        const api = this.deps.createClient(connection);
        const hello = await api.hello();
        if (hello.apiVersion !== SUPPORTED_API_VERSION) {
          throw new ConnectionError('bad-token', `AgenVerse speaks editor API version ${hello.apiVersion}; this extension needs ${SUPPORTED_API_VERSION}.`,
            hello.apiVersion > SUPPORTED_API_VERSION ? 'Update the AgenVerse extension.' : 'Update AgenVerse and restart it.');
        }
        const [snapshot, sessions] = await Promise.all([api.state(), api.sessions().catch(() => [] as ExternalSession[])]);
        this.api = api;
        this.apply(snapshot);
        this.set({ sessions });
        this.setConnection({ phase: 'connected', message: 'Connected to AgenVerse', url: connection.url });
        this.onEvent.emit({ kind: 'connected' });
        attempt = 0;
        stopSessions = this.pollSessions(api);
        await api.stream((next) => this.apply(next), signal);
        if (!signal.aborted) throw new Error('The live connection to AgenVerse ended.');
      } catch (error) {
        if (signal.aborted) break;
        const status = describeFailure(error);
        this.api = null;
        this.setConnection(status);
        this.onEvent.emit({ kind: 'disconnected', status });
        attempt += 1;
        const wait = status.phase === 'setup' ? 10_000 : Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4));
        await this.deps.sleep(wait, signal).catch(() => undefined);
      } finally {
        stopSessions?.();
      }
    }
  }

  private pollSessions(api: OfficeApi): () => void {
    const interval = this.deps.sessionsIntervalMs ?? 6000;
    if (interval <= 0) return () => {};
    const timer = setInterval(() => {
      void api.sessions().then((sessions) => {
        if (JSON.stringify(sessions) !== JSON.stringify(this.current.sessions)) this.set({ sessions });
      }, () => { /* keep the last list; the stream reports real outages */ });
    }, interval);
    return () => clearInterval(timer);
  }

  /** Stores a snapshot and raises events for what is new in it. */
  apply(snapshot: OfficeSnapshot): void {
    const normalized: OfficeSnapshot = {
      cabins: snapshot.cabins ?? [], sessionTasks: snapshot.sessionTasks ?? [], questions: snapshot.questions ?? [],
      approvals: snapshot.approvals ?? [], activity: snapshot.activity ?? [],
    };
    const events: OfficeEvent[] = [];
    const tasks = taskViews(normalized);
    if (this.primed) {
      for (const item of normalized.approvals) if (!this.seenItems.has(item.id)) events.push({ kind: 'approval', item });
      for (const item of normalized.questions) if (!this.seenItems.has(item.id)) events.push({ kind: 'question', item });
      for (const task of tasks) {
        const before = this.seenStatus.get(task.cabinId);
        if (before && before.missionId === task.missionId && ACTIVE_STATUSES.has(before.status) && FINISHED_STATUSES.has(task.status)) events.push({ kind: 'finished', task });
      }
    }
    for (const item of [...normalized.approvals, ...normalized.questions]) this.seenItems.add(item.id);
    for (const task of tasks) this.seenStatus.set(task.cabinId, { missionId: task.missionId, status: task.status });
    this.primed = true;
    this.set({ snapshot: normalized });
    for (const event of events) this.onEvent.emit(event);
  }
}
