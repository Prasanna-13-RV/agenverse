import { randomBytes, timingSafeEqual } from 'node:crypto';

function equalSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export class LocalAuth {
  constructor({ host, port }) {
    this.host = host;
    this.port = port;
    this.loginCode = randomBytes(24).toString('base64url');
    this.sessions = new Set();
  }

  validHost(request) {
    return request.headers.host === `${this.host}:${this.port}`;
  }

  sameOrigin(request) {
    return request.headers.origin === `http://${this.host}:${this.port}`;
  }

  hasSession(request) {
    const cookie = (request.headers.cookie || '').split(';').map((part) => part.trim())
      .find((part) => part.startsWith('agenverse_session='));
    const token = cookie?.slice('agenverse_session='.length);
    return typeof token === 'string' && this.sessions.has(token);
  }

  createSession(code) {
    if (!equalSecret(code, this.loginCode)) return null;
    const token = randomBytes(32).toString('base64url');
    this.sessions.add(token);
    return token;
  }

  cookie(token) {
    return `agenverse_session=${token}; HttpOnly; SameSite=Strict; Path=/`;
  }
}
