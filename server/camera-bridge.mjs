import { randomUUID } from 'node:crypto';

const ANSWER_TIMEOUT_MS = 30_000;
const MAX_LIVE_MS = 15 * 60_000;

// Hands phone camera requests to the AgenVerse page open in the laptop browser (the only place that can use the
// camera) and returns its replies. The page listens on a local event stream, so background tabs still react.
export class CameraBridge {
  constructor({ enabled = false } = {}) {
    this.enabled = enabled;
    this.clients = new Set();
    this.pending = new Map();
    this.live = null;
    this.onChange = null;
    this.onLiveEnd = null;
  }

  get connected() { return this.clients.size > 0; }

  state() {
    return { enabled: this.enabled, connected: this.connected, live: this.live ? { id: this.live.id, viewer: this.live.viewer } : null };
  }

  #broadcast(message) {
    const line = `data: ${JSON.stringify(message)}\n\n`;
    for (const client of this.clients) client.write(line);
  }

  attach(response) {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Content-Type-Options': 'nosniff',
    });
    this.clients.add(response);
    if (this.clients.size === 1) this.onChange?.();
    response.write(`data: ${JSON.stringify({ type: 'state', ...this.state() })}\n\n`);
    const heartbeat = setInterval(() => response.write(': keep-alive\n\n'), 20_000);
    response.on('close', () => {
      clearInterval(heartbeat);
      this.clients.delete(response);
      if (!this.connected) {
        if (this.live) this.endLive(this.live.id);
        this.onChange?.();
      }
    });
  }

  #request(message) {
    if (!this.enabled) return Promise.reject(new Error('The camera is turned off on the laptop (AGENVERSE_REMOTE_CAMERA).'));
    if (!this.connected) return Promise.reject(new Error('Open AgenVerse in the laptop browser to use the camera.'));
    const id = randomUUID();
    const full = { ...message, id };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.#broadcast({ type: 'cancel', id });
        reject(new Error('The laptop browser did not respond. Is the camera allowed for AgenVerse?'));
      }, ANSWER_TIMEOUT_MS);
      this.pending.set(id, { message: full, resolve, reject, timer });
      // Only the most recently opened AgenVerse tab handles it, so two tabs never both turn the camera on.
      [...this.clients].at(-1).write(`data: ${JSON.stringify(full)}\n\n`);
    });
  }

  // Called by the laptop page with { id, answer | image | error }.
  reply(id, body) {
    const request = this.pending.get(id);
    if (!request) return false;
    this.pending.delete(id);
    clearTimeout(request.timer);
    if (typeof body?.error === 'string' && body.error) request.reject(new Error(body.error.slice(0, 300)));
    else request.resolve(body);
    return true;
  }

  async startLive({ sessionId, offer, viewer }) {
    if (this.live) this.endLive(this.live.id);
    const reply = await this.#request({ type: 'live', sessionId, offer, viewer });
    if (typeof reply.answer !== 'string' || !reply.answer) throw new Error('The laptop browser sent no answer.');
    this.live = { id: sessionId, viewer, timer: setTimeout(() => this.endLive(sessionId), MAX_LIVE_MS) };
    this.#broadcast({ type: 'state', ...this.state() });
    return reply.answer;
  }

  endLive(sessionId) {
    if (!sessionId || this.live?.id !== sessionId) return false;
    clearTimeout(this.live.timer);
    this.live = null;
    this.#broadcast({ type: 'end', sessionId });
    this.onLiveEnd?.(sessionId);
    this.#broadcast({ type: 'state', ...this.state() });
    return true;
  }

  async photo({ viewer }) {
    const reply = await this.#request({ type: 'photo', viewer });
    if (typeof reply.image !== 'string' || !/^data:image\/jpeg;base64,/.test(reply.image)) throw new Error('The laptop browser sent no photo.');
    return reply.image;
  }

  close() {
    for (const [id, request] of this.pending) { clearTimeout(request.timer); request.reject(new Error('The laptop server stopped.')); this.pending.delete(id); }
    if (this.live) this.endLive(this.live.id);
  }
}
