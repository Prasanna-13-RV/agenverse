// Domain types mirroring what the AgenVerse server sends. Nothing here depends on VS Code.

export type AgentState = 'idle' | 'starting' | 'working' | 'waiting' | 'done' | 'failed' | 'stopped';
export type MissionStatus = 'idle' | 'starting' | 'running' | 'review' | 'completed' | 'failed' | 'stopped' | 'interrupted';

export interface TokenUsage { input: number; output: number }

export interface Agent {
  id: string;
  name: string;
  role: string;
  isChief: boolean;
  parentId: string | null;
  depth: number;
  state: AgentState;
  activity: string | null;
  model: string | null;
  modelReason?: string | null;
  task?: string | null;
  toolCount?: number;
  tokens?: TokenUsage;
  startedAt?: string | null;
  endedAt?: string | null;
  result?: string | null;
  error?: string | null;
  resumable?: boolean;
}

export interface TaskReport {
  status: MissionStatus;
  durationMs: number | null;
  agentCount: number;
  agents: Array<{ role: string; model: string | null; state: AgentState; result: string | null }>;
  tokens: TokenUsage;
  tools: number;
  approvals: number;
  handoffs?: number;
  autoApprovals: number;
  questions: number;
  fileCount: number;
  files: Array<{ path: string; status: ChangeStatus }>;
  warnings: string[];
  endedAt: string;
}

export interface Workspace { mode: 'none' | 'local' | 'gitlab'; path: string | null; paths?: string[]; gitlab?: boolean }

export interface Cabin {
  id: string;
  name: string;
  index: number;
  color: string;
  provider: 'copilot' | 'claude' | 'librechat';
  chiefModel: string | null;
  maxCost: string;
  mcpServers: string[];
  workspace: Workspace;
  autoMode: boolean;
  missionId: string | null;
  status: MissionStatus;
  request: string | null;
  summary: string | null;
  report: TaskReport | null;
  error: string | null;
  changes: number;
  warnings: string[];
  questions: number;
  approvals: number;
  agents: Agent[];
}

export interface Approval {
  id: string;
  missionId: string;
  cabinId: string;
  cabinName?: string | null;
  agentId: string;
  role: string;
  kind: string;
  risk: 'read' | 'writes' | 'command' | 'network' | string;
  title: string;
  detail: string;
  createdAt: string;
}

export interface Question {
  id: string;
  missionId: string;
  cabinId: string;
  cabinName?: string | null;
  agentId: string;
  role: string;
  question: string;
  choices: string[];
  task: string | null;
  createdAt: string;
}

export interface ActivityEntry {
  n: number;
  t: string;
  agentId: string | null;
  role: string | null;
  kind: string;
  text: string;
  hasDetail: boolean;
  missionId: string;
  cabinId: string;
}

/** An AgenVerse follow-up to a Copilot session that another app (Android Studio, VS Code, the CLI) has open. */
export interface SessionTask {
  external: true;
  cabinId: string;
  sessionId: string;
  app: string;
  folder: string;
  title: string;
  name: string;
  missionId: string;
  status: MissionStatus;
  request: string;
  summary: string | null;
  report: TaskReport | null;
  error: string | null;
  warnings: string[];
  changes: number;
  questions: number;
  approvals: number;
  autoMode: boolean;
  agents: Agent[];
}

export interface OfficeSnapshot {
  cabins: Cabin[];
  sessionTasks: SessionTask[];
  questions: Question[];
  approvals: Approval[];
  activity: ActivityEntry[];
}

export interface ExternalSession {
  id: string;
  title: string;
  cwd: string;
  client: string;
  createdAt: string | null;
  updatedAt: string | null;
  state: 'idle' | 'working' | 'waiting';
  pid: number;
  lastActivity: string | null;
}

export type ChangeStatus = 'added' | 'modified' | 'deleted';

export interface ChangedFile {
  path: string;
  status: ChangeStatus;
  binary: boolean;
  size: number;
  diff: string | null;
  diffOmitted?: boolean;
  folder?: string;
}

/** Before and after text of one changed file, for a side-by-side editor. */
export interface ChangeFileView {
  path: string;
  status: ChangeStatus;
  binary: boolean;
  tooLarge: boolean;
  original: string | null;
  staged: string | null;
}

export interface ChangeDecision {
  state: 'pending' | 'applied' | 'partial' | 'rejected';
  remaining: number;
  applied?: string[];
  reverted?: string[];
  conflicts?: Array<{ path: string; reason: string }>;
  skipped?: Array<{ path: string; reason: string }>;
}

export interface MissionSummary {
  id: string;
  cabinId: string;
  cabinName: string;
  request: string;
  status: MissionStatus;
  createdAt: string;
  endedAt: string | null;
  agentCount: number;
  chiefModel: string;
  changes: string;
  pendingChanges: number;
  summary: string | null;
  report: TaskReport | null;
  error: string | null;
  app: string | null;
}

export interface LogEntry {
  n: number;
  t: string;
  agentId: string | null;
  role: string | null;
  kind: string;
  text: string;
  detail?: string;
}

export interface MissionLog {
  id: string;
  cabinName: string;
  status: MissionStatus;
  request: string;
  agents: Array<{ id: string; role: string; model: string | null; depth: number }>;
  log: LogEntry[];
}

export interface Hello {
  app: 'agenverse';
  apiVersion: number;
  authMode: 'local' | 'firebase';
  relay: boolean;
  sessionCommands: boolean;
}

export type ConnectionPhase = 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'setup';

export interface ConnectionStatus {
  phase: ConnectionPhase;
  /** Plain-language explanation, shown when the editor is not connected. */
  message: string;
  /** What the user can do about it. */
  hint?: string;
  url?: string;
}

export interface OfficeState {
  connection: ConnectionStatus;
  snapshot: OfficeSnapshot | null;
  sessions: ExternalSession[];
}

export const EMPTY_SNAPSHOT: OfficeSnapshot = { cabins: [], sessionTasks: [], questions: [], approvals: [], activity: [] };

export const FINISHED_STATUSES: ReadonlySet<MissionStatus> = new Set(['completed', 'review', 'failed', 'stopped', 'interrupted']);
export const ACTIVE_STATUSES: ReadonlySet<MissionStatus> = new Set(['starting', 'running']);

/** A cabin or a session follow-up: anything that has a task, its agents and changes to review. */
export interface TaskView {
  /** Cabin id, or the `ext-<session>` id of a session follow-up. */
  cabinId: string;
  name: string;
  missionId: string | null;
  status: MissionStatus;
  request: string | null;
  summary: string | null;
  report: TaskReport | null;
  error: string | null;
  changes: number;
  questions: number;
  approvals: number;
  agents: Agent[];
  /** Set for follow-ups to another app's session. */
  app?: string;
  color: string;
}
