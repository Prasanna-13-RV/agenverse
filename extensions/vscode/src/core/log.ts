import type { LogEntry } from './types.ts';

const time = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour12: false });

/** One line per step; errors, questions and approvals also show their detail in full. */
export function formatLogLine(entry: LogEntry): string {
  const who = entry.role ? `${entry.role} ` : '';
  const line = `${time(entry.t)}  ${who}[${entry.kind}] ${entry.text}`;
  return entry.detail && ['error', 'question', 'approval'].includes(entry.kind) ? `${line}\n${entry.detail.split('\n').map((text) => `      ${text}`).join('\n')}` : line;
}
