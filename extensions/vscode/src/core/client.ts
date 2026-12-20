import { parseSse } from './sse.ts';
import type { Connection } from './connection.ts';
import type {
  ChangeDecision, ChangeFileView, ChangedFile, ExternalSession, Hello, MissionLog, MissionSummary, OfficeSnapshot,
} from './types.ts';

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export interface ImageAttachment { name: string; mimeType: string; data: string }

/** What the rest of the extension needs from the server. Tests replace it with a fake. */
export interface OfficeApi {
  hello(): Promise<Hello>;
  state(): Promise<OfficeSnapshot>;
  sessions(): Promise<ExternalSession[]>;
  /** Calls `onSnapshot` for every update until the stream ends or is aborted. */
  stream(onSnapshot: (snapshot: OfficeSnapshot) => void, signal: AbortSignal): Promise<void>;
  startTask(cabinId: string, request: string, images?: ImageAttachment[]): Promise<{ id: string; status: string }>;
  command(cabinId: string, message: string): Promise<{ mode: 'sent' | 'continued'; missionId: string }>;
  promptSession(sessionId: string, message: string): Promise<{ id: string; cabinId: string }>;
  stopMission(missionId: string): Promise<void>;
  dismissMission(missionId: string): Promise<void>;
  setAutoMode(missionId: string, enabled: boolean): Promise<void>;
  answerQuestion(id: string, answer: { answer?: string; choiceIndex?: number }): Promise<void>;
  decideApproval(id: string, decision: 'approve' | 'reject'): Promise<void>;
  decideAllApprovals(decision: 'approve' | 'reject', missionId?: string): Promise<{ decided: number }>;
  changes(missionId: string): Promise<ChangedFile[]>;
  changeFile(missionId: string, path: string): Promise<ChangeFileView>;
  decideChanges(missionId: string, decision: { decision: 'approve' | 'reject'; paths?: string[]; keepRest?: boolean }): Promise<ChangeDecision>;
  missions(): Promise<MissionSummary[]>;
  missionLog(missionId: string): Promise<MissionLog>;
  updateCabin(cabinId: string, patch: Record<string, unknown>): Promise<unknown>;
  /** Escape hatch for the webview, which already speaks the server's paths. */
  raw(method: string, path: string, body?: unknown): Promise<unknown>;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const REQUEST_TIMEOUT_MS = 30_000;
/** The server sends keep-alives every 20 s; this allows for one missed beat and some slack. */
export const STREAM_SILENCE_MS = 60_000;
const enc = encodeURIComponent;

export class AgenVerseClient implements OfficeApi {
  private readonly connection: Pick<Connection, 'url' | 'token'>;
  private readonly fetchImpl: FetchLike;
  private readonly silenceMs: number;

  constructor(connection: Pick<Connection, 'url' | 'token'>, fetchImpl: FetchLike = (input, init) => fetch(input, init), silenceMs = STREAM_SILENCE_MS) {
    this.connection = connection;
    this.fetchImpl = fetchImpl;
    this.silenceMs = silenceMs;
  }

  private headers(hasBody: boolean): Record<string, string> {
    return { Authorization: `Bearer ${this.connection.token}`, Accept: 'application/json', ...(hasBody ? { 'Content-Type': 'application/json' } : {}) };
  }

  async raw(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.connection.url}${path}`, {
        method,
        headers: this.headers(body !== undefined),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      const reason = (error as Error)?.name === 'TimeoutError' ? 'timed out' : 'could not be reached';
      throw new ApiError(0, `AgenVerse ${reason}. Is it still running?`);
    }
    let payload: unknown = null;
    try { payload = await response.json(); } catch { /* an empty or non-JSON body */ }
    if (!response.ok) {
      const message = (payload as { error?: string } | null)?.error;
      throw new ApiError(response.status, message || `AgenVerse answered with an error (${response.status}).`);
    }
    return payload;
  }

  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await this.raw(method, path, body)) as T;
  }

  hello(): Promise<Hello> { return this.json('GET', '/api/ide/hello'); }
  state(): Promise<OfficeSnapshot> { return this.json('GET', '/api/cabins/state'); }
  async sessions(): Promise<ExternalSession[]> { return (await this.json<{ sessions: ExternalSession[] }>('GET', '/api/external-sessions')).sessions; }

  /**
   * Calls `onSnapshot` for every update until the stream ends or is aborted. The server sends a keep-alive comment every
   * 20 seconds, so a connection silent for longer than STREAM_SILENCE_MS is treated as dead (for example after the laptop
   * slept behind a half-open socket) and the caller reconnects.
   */
  async stream(onSnapshot: (snapshot: OfficeSnapshot) => void, signal: AbortSignal): Promise<void> {
    const response = await this.fetchImpl(`${this.connection.url}/api/cabins/stream`, { headers: { ...this.headers(false), Accept: 'text/event-stream' }, signal });
    if (!response.ok || !response.body) throw new ApiError(response.status, `The live connection was refused (${response.status}).`);
    const silence = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => silence.abort(), this.silenceMs); };
    const onAbort = () => silence.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    arm();
    // Every chunk, including keep-alive comments, restarts the silence timer.
    const watched = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) { arm(); controller.enqueue(chunk); },
      flush() { clearTimeout(timer); },
    }));
    const reader = watched.getReader();
    const feed = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await reader.read();
          if (next.done) controller.close(); else controller.enqueue(next.value);
        } catch (error) { controller.error(error); }
      },
      cancel: () => reader.cancel(),
    });
    silence.signal.addEventListener('abort', () => { void reader.cancel(new Error('silent')); }, { once: true });
    try {
      for await (const message of parseSse(feed)) {
        try { onSnapshot(JSON.parse(message.data) as OfficeSnapshot); } catch (error) { console.error('AgenVerse sent an update the extension could not read:', error); }
      }
      if (!signal.aborted && silence.signal.aborted) throw new Error('The live connection went silent: no data from AgenVerse for a while.');
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }

  startTask(cabinId: string, request: string, images: ImageAttachment[] = []) {
    return this.json<{ id: string; status: string }>('POST', `/api/cabins/${enc(cabinId)}/missions`, { request, images });
  }

  command(cabinId: string, message: string) {
    return this.json<{ mode: 'sent' | 'continued'; missionId: string }>('POST', `/api/cabins/${enc(cabinId)}/command`, { message });
  }

  promptSession(sessionId: string, message: string) {
    return this.json<{ id: string; cabinId: string }>('POST', `/api/external-sessions/${enc(sessionId)}/prompt`, { message });
  }

  async stopMission(missionId: string): Promise<void> { await this.json('POST', `/api/missions/${enc(missionId)}/stop`, {}); }
  async dismissMission(missionId: string): Promise<void> { await this.json('POST', `/api/missions/${enc(missionId)}/dismiss`, {}); }
  async setAutoMode(missionId: string, enabled: boolean): Promise<void> { await this.json('POST', `/api/missions/${enc(missionId)}/auto`, { enabled }); }
  async answerQuestion(id: string, answer: { answer?: string; choiceIndex?: number }): Promise<void> { await this.json('POST', `/api/cabin-questions/${enc(id)}`, answer); }
  async decideApproval(id: string, decision: 'approve' | 'reject'): Promise<void> { await this.json('POST', `/api/cabin-approvals/${enc(id)}`, { decision }); }

  decideAllApprovals(decision: 'approve' | 'reject', missionId?: string) {
    return this.json<{ decided: number }>('POST', '/api/cabin-approvals', { decision, ...(missionId ? { missionId } : {}) });
  }

  changes(missionId: string): Promise<ChangedFile[]> { return this.json('GET', `/api/missions/${enc(missionId)}/changes`); }
  changeFile(missionId: string, path: string): Promise<ChangeFileView> { return this.json('GET', `/api/missions/${enc(missionId)}/changes/file?path=${enc(path)}`); }

  decideChanges(missionId: string, decision: { decision: 'approve' | 'reject'; paths?: string[]; keepRest?: boolean }): Promise<ChangeDecision> {
    return this.json('POST', `/api/missions/${enc(missionId)}/changes`, decision);
  }

  missions(): Promise<MissionSummary[]> { return this.json('GET', '/api/missions'); }
  missionLog(missionId: string): Promise<MissionLog> { return this.json('GET', `/api/missions/${enc(missionId)}/log`); }
  updateCabin(cabinId: string, patch: Record<string, unknown>): Promise<unknown> { return this.json('PATCH', `/api/cabins/${enc(cabinId)}`, patch); }
}
