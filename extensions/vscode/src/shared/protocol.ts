import type { OfficeState } from '../core/types.ts';

// Messages between the extension host and the office webview. The webview never talks to the network itself:
// everything goes through the host, which holds the access token.

export type HostToWebview =
  | { type: 'state'; state: OfficeState }
  | { type: 'rpc-result'; id: number; ok: true; data: unknown }
  | { type: 'rpc-result'; id: number; ok: false; error: string }
  | { type: 'confirm-result'; id: number; accepted: boolean }
  /** Bring a cabin (and optionally one agent or a side tab) into view. */
  | { type: 'focus'; cabinId: string; agentId?: string; tab?: 'inbox' | 'live' | 'chat' | 'agent' | 'logs' | 'sessions' }
  /** Open the task box for a cabin, optionally with text already in it. */
  | { type: 'new-task'; cabinId?: string; text?: string };

/** What the webview may ask the editor to do. */
export type WebviewCommand = 'review' | 'report' | 'openWeb' | 'reconnect' | 'newTask';

export type WebviewToHost =
  | { type: 'ready' }
  | { type: 'rpc'; id: number; method: string; path: string; body?: unknown }
  | { type: 'confirm'; id: number; message: string }
  | { type: 'command'; command: WebviewCommand; args?: unknown };

/** The only server paths the webview can reach through the host. */
export const WEBVIEW_API_PATHS = /^\/api\/(cabins|missions|cabin-questions|cabin-approvals|external-sessions|task-history|skills|cabin-defaults|mcp\/servers|copilot\/models)(\/|\?|$)/;
export const WEBVIEW_API_METHODS: ReadonlySet<string> = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

export function isAllowedRpc(method: string, path: string): boolean {
  if (!WEBVIEW_API_METHODS.has(method) || path.includes('..') || path.includes('\\')) return false;
  if (path.startsWith('/api/cabins/stream')) return false; // the host owns the live stream
  return WEBVIEW_API_PATHS.test(path);
}
