import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { replaceFile } from './json-store.mjs';
import { join } from 'node:path';

// Local access for editor extensions (VS Code today, JetBrains IDEs later).
//
// An extension runs on the same machine as the server, so it cannot use the browser sign-in. Instead it reads two files
// from the AgenVerse data folder, which only the current operating-system user can open:
//   ide-token            a random secret, created once; sent as "Authorization: Bearer <secret>"
//   ide-connection.json  where the running server listens (URL, process id, API version, sign-in mode)
// A web page cannot send that header across origins without a CORS preflight the server never approves, so the token
// path needs no Origin check. The Host check still applies (DNS rebinding). Token holders can use the task API only:
// no sign-in, administrator, provider or relay routes.
export const IDE_API_VERSION = 1;
export const TOKEN_FILE = 'ide-token';
export const CONNECTION_FILE = 'ide-connection.json';

const READ_AND_WRITE = /^\/api\/(cabins|missions|cabin-questions|cabin-approvals|external-sessions|task-history|ide)(\/|$)/;
const READ_ONLY = /^\/api\/(skills|cabin-defaults|mcp\/servers|copilot\/models)(\/|$)/;

const same = (a, b) => {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
};

export class IdeAccess {
  static async open({ directory }) {
    await mkdir(directory, { recursive: true });
    let token = '';
    try { token = (await readFile(join(directory, TOKEN_FILE), 'utf8')).trim(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
      token = randomBytes(32).toString('base64url');
      await writeFile(join(directory, TOKEN_FILE), `${token}\n`, { mode: 0o600 });
    }
    return new IdeAccess({ directory, token });
  }

  constructor({ directory, token }) {
    this.directory = directory;
    this.token = token;
  }

  // True only for a request that carries the right secret.
  authorizes(request) {
    const header = request.headers.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
    return same(header.slice(7).trim(), this.token);
  }

  // Which routes a token holder may call.
  allows(pathname, method) {
    if (READ_AND_WRITE.test(pathname)) return true;
    return READ_ONLY.test(pathname) && ['GET', 'HEAD'].includes(method);
  }

  async announce({ url, authMode }) {
    const body = { app: 'agenverse', apiVersion: IDE_API_VERSION, url, authMode, pid: process.pid, startedAt: new Date().toISOString() };
    // Written in one step, so a reader never sees a half-written file.
    const destination = join(this.directory, CONNECTION_FILE);
    const temporary = `${destination}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
    await replaceFile(temporary, destination);
  }

  // Only removes the file this process wrote, so a second server on another port keeps its own.
  async withdraw() {
    try {
      const current = JSON.parse(await readFile(join(this.directory, CONNECTION_FILE), 'utf8'));
      if (current.pid === process.pid) await rm(join(this.directory, CONNECTION_FILE), { force: true });
    } catch { /* nothing to withdraw */ }
  }
}
