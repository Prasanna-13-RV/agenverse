import { join } from 'node:path';

// How the extension finds the running AgenVerse server. The server writes two files into its data folder, which only
// the current operating-system user can open (see server/ide-access.mjs): the connection file (where it listens) and the
// token (the secret for this editor access).

export const TOKEN_FILE = 'ide-token';
export const CONNECTION_FILE = 'ide-connection.json';
export const SUPPORTED_API_VERSION = 1;

export interface ConnectionSettings {
  /** Overrides the data folder (for example when AgenVerse uses AGENVERSE_DATA_DIR). */
  dataDirectory?: string;
  /** Overrides the server address, for a server running in a container. Must be on this computer. */
  serverUrl?: string;
  /** A token pasted by the user, kept in the editor's secret storage. Overrides the token file. */
  token?: string;
}

export interface DiscoveryIo {
  env: Record<string, string | undefined>;
  homedir: string;
  readFile(path: string): Promise<string>;
  isProcessAlive(pid: number): boolean;
}

export interface Connection { url: string; token: string; dataDirectory: string }

export type ConnectionProblem = 'not-installed' | 'not-running' | 'bad-address' | 'bad-token';

export class ConnectionError extends Error {
  readonly code: ConnectionProblem;
  readonly hint: string;
  constructor(code: ConnectionProblem, message: string, hint: string) {
    super(message);
    this.name = 'ConnectionError';
    this.code = code;
    this.hint = hint;
  }
}

export function dataDirectoryFor(settings: ConnectionSettings, io: Pick<DiscoveryIo, 'env' | 'homedir'>): string {
  return settings.dataDirectory?.trim() || io.env.AGENVERSE_DATA_DIR?.trim() || join(io.env.LOCALAPPDATA || io.homedir, 'AgenVerse');
}

/**
 * The token only ever goes to this computer. A workspace cannot redirect it, and the server's own Host check needs
 * 127.0.0.1, so "localhost" is rewritten to that.
 */
export function normalizeServerUrl(input: string): string {
  let url: URL;
  try { url = new URL(input); } catch { throw new ConnectionError('bad-address', `"${input}" is not a valid address.`, 'Use an address like http://127.0.0.1:4173.'); }
  const host = url.hostname;
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(host) || url.username || url.password) {
    throw new ConnectionError('bad-address', 'The AgenVerse address must be http://127.0.0.1:<port> on this computer.', 'The access token is never sent to another machine. Fix the "agenverse.serverUrl" setting.');
  }
  return `http://127.0.0.1:${url.port || '80'}`;
}

async function readOptional(io: DiscoveryIo, path: string): Promise<string | null> {
  try { return await io.readFile(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function discoverConnection(settings: ConnectionSettings, io: DiscoveryIo): Promise<Connection> {
  const dataDirectory = dataDirectoryFor(settings, io);
  const tokenText = settings.token?.trim() || (await readOptional(io, join(dataDirectory, TOKEN_FILE)))?.trim() || '';
  if (!tokenText) {
    throw new ConnectionError('not-installed', 'AgenVerse has not been started on this computer yet.',
      'Start AgenVerse once (npm start in its folder). The extension then connects by itself.');
  }
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(tokenText)) {
    throw new ConnectionError('bad-token', 'The AgenVerse access token looks damaged.', `Delete ${join(dataDirectory, TOKEN_FILE)} and restart AgenVerse to create a new one.`);
  }
  if (settings.serverUrl?.trim()) {
    return { url: normalizeServerUrl(settings.serverUrl.trim()), token: tokenText, dataDirectory };
  }
  const raw = await readOptional(io, join(dataDirectory, CONNECTION_FILE));
  if (raw === null) {
    throw new ConnectionError('not-running', 'AgenVerse is not running.', 'Start it with npm start in the AgenVerse folder.');
  }
  let file: { url?: unknown; pid?: unknown };
  try { file = JSON.parse(raw) as { url?: unknown; pid?: unknown }; } catch {
    throw new ConnectionError('not-running', 'AgenVerse is not running.', 'Start it with npm start in the AgenVerse folder.');
  }
  if (typeof file.pid === 'number' && !io.isProcessAlive(file.pid)) {
    throw new ConnectionError('not-running', 'AgenVerse is not running.', 'It stopped since it last started. Start it again with npm start.');
  }
  if (typeof file.url !== 'string') {
    throw new ConnectionError('not-running', 'AgenVerse is not running.', 'Start it with npm start in the AgenVerse folder.');
  }
  return { url: normalizeServerUrl(file.url), token: tokenText, dataDirectory };
}
