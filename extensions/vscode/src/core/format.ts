import { reportOutcome } from '../../../../src/report-text.js';
import type { Agent, AgentState, MissionStatus } from './types.ts';

export { reportOutcome };

export const STATUS_LABEL: Record<MissionStatus, string> = {
  idle: 'Idle', starting: 'Starting', running: 'Working', review: 'Changes to review', completed: 'Completed', failed: 'Failed', stopped: 'Stopped', interrupted: 'Interrupted',
};

export const STATE_LABEL: Record<AgentState, string> = {
  idle: 'Idle', starting: 'Starting', working: 'Working', waiting: 'Needs you', done: 'Done', failed: 'Failed', stopped: 'Stopped',
};

export function truncate(text: string | null | undefined, max: number): string {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, Math.max(0, max - 1))}…` : flat;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function shortModel(model: string | null | undefined): string {
  return model ? String(model).replace(/^claude-/, '').replace(/^gpt-/, 'GPT ') : '—';
}

export function formatDuration(ms: number | null | undefined): string {
  if (!ms || ms < 0) return '';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const seconds = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (Number.isNaN(seconds)) return '';
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

/** The agent doing the most visible work, for one-line status text. */
export function busiestAgent(agents: readonly Agent[]): Agent | undefined {
  return agents.find((agent) => agent.state === 'waiting') ?? [...agents].reverse().find((agent) => agent.state === 'working' && agent.activity);
}
