import type { Agent, Cabin, OfficeSnapshot, OfficeState, SessionTask, TaskView } from './types.ts';
import { ACTIVE_STATUSES } from './types.ts';

export const SESSION_COLOR = '#7cb36b';

export function taskFromCabin(cabin: Cabin): TaskView {
  return {
    cabinId: cabin.id, name: cabin.name, missionId: cabin.missionId, status: cabin.status, request: cabin.request, summary: cabin.summary,
    report: cabin.report, error: cabin.error, changes: cabin.changes, questions: cabin.questions, approvals: cabin.approvals, agents: cabin.agents, color: cabin.color,
  };
}

export function taskFromSession(task: SessionTask): TaskView {
  return {
    cabinId: task.cabinId, name: task.name, missionId: task.missionId, status: task.status, request: task.request, summary: task.summary,
    report: task.report, error: task.error, changes: task.changes, questions: task.questions, approvals: task.approvals, agents: task.agents,
    app: task.app, color: SESSION_COLOR,
  };
}

/** Every cabin and every follow-up to another app's session, as one list of tasks. */
export function taskViews(snapshot: OfficeSnapshot | null): TaskView[] {
  if (!snapshot) return [];
  return [...snapshot.cabins.map(taskFromCabin), ...snapshot.sessionTasks.map(taskFromSession)];
}

export function findTask(snapshot: OfficeSnapshot | null, cabinId: string): TaskView | undefined {
  return taskViews(snapshot).find((task) => task.cabinId === cabinId);
}

export const isRunning = (task: Pick<TaskView, 'status'>): boolean => ACTIVE_STATUSES.has(task.status);
/** A cabin that cannot take a new task: still working, or waiting for its changes to be reviewed. */
export const isBusy = (task: Pick<TaskView, 'status' | 'changes'>): boolean => isRunning(task) || task.status === 'review' || task.changes > 0;

export interface Summary { working: number; needsYou: number; toReview: number }

export function summarize(state: Pick<OfficeState, 'snapshot'>): Summary {
  const snapshot = state.snapshot;
  if (!snapshot) return { working: 0, needsYou: 0, toReview: 0 };
  const tasks = taskViews(snapshot);
  return {
    working: tasks.filter(isRunning).length,
    needsYou: snapshot.approvals.length + snapshot.questions.length,
    toReview: tasks.filter((task) => task.changes > 0).length,
  };
}

/** Depth-first order, so helpers appear under the agent that created them. */
export function agentOrder(agents: readonly Agent[]): Array<{ agent: Agent; depth: number }> {
  const children = new Map<string | null, Agent[]>();
  for (const agent of agents) {
    const key = agent.parentId && agents.some((entry) => entry.id === agent.parentId) ? agent.parentId : null;
    children.set(key, [...(children.get(key) ?? []), agent]);
  }
  const ordered: Array<{ agent: Agent; depth: number }> = [];
  const visit = (parent: string | null, depth: number) => {
    for (const agent of children.get(parent) ?? []) {
      ordered.push({ agent, depth });
      visit(agent.id, depth + 1);
    }
  };
  visit(null, 0);
  return ordered;
}

const normalizePath = (value: string): string => value.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

export function cabinFolders(cabin: Pick<Cabin, 'workspace'>): string[] {
  const { paths, path } = cabin.workspace;
  return (paths?.length ? paths : path ? [path] : []).map(normalizePath);
}

/** True when the cabin works on the folder (or on a folder that contains it). */
export function cabinCovers(cabin: Pick<Cabin, 'workspace'>, folder: string): boolean {
  const target = normalizePath(folder);
  return cabinFolders(cabin).some((entry) => target === entry || target.startsWith(`${entry}/`));
}

export interface CabinChoice { folders?: readonly string[]; preferred?: string }

/** The cabin a new task should go to when the user did not choose: preferred, then one on the open folder, then any idle one. */
export function chooseCabin(snapshot: OfficeSnapshot | null, choice: CabinChoice = {}): Cabin | undefined {
  const free = (snapshot?.cabins ?? []).filter((cabin) => cabin.provider === 'copilot' && !isBusy(cabin));
  const preferred = choice.preferred?.trim().toLowerCase();
  return free.find((cabin) => preferred && (cabin.id.toLowerCase() === preferred || cabin.name.toLowerCase() === preferred))
    ?? free.find((cabin) => (choice.folders ?? []).some((folder) => cabinCovers(cabin, folder)))
    ?? free[0];
}
