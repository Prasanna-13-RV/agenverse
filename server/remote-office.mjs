import { randomBytes, randomUUID } from 'node:crypto';
import { deleteField, serverTimestamp, Timestamp } from 'firebase/firestore';
import { KeepAwake } from './keep-awake.mjs';
import { buildChain, CHAT_KINDS } from '../src/delegation.js';

const LEASE_MS = 45_000;
const HEARTBEAT_MS = 20_000;
const UPDATE_MS = 2_000;
const SHARE_MS = 60 * 60_000;
const CHAT_MESSAGES = 30;
const CHAT_TEXT = 240;

function cabinEntries(snapshot, cabin) {
  return (snapshot.activity || []).filter((entry) => entry.cabinId === cabin.id && entry.missionId === cabin.missionId)
    .sort((a, b) => String(a.t).localeCompare(String(b.t)));
}

function cabinChain(snapshot, cabin) {
  return buildChain(cabinEntries(snapshot, cabin), 16).map((role) => String(role).slice(0, 40));
}

// Recent chat lines for approved phones. Full tool details stay on the laptop.
function cabinChat(snapshot, cabin) {
  return cabinEntries(snapshot, cabin).filter((entry) => CHAT_KINDS.has(entry.kind)).slice(-CHAT_MESSAGES)
    .map((entry) => ({
      n: Number(entry.n) || 0, t: String(entry.t || ''), kind: String(entry.kind),
      role: String(entry.role || '').slice(0, 40), text: String(entry.text || '').slice(0, CHAT_TEXT),
    }));
}

const text = (value, max) => String(value ?? '').slice(0, max);
const SUMMARY_TEXT = 1500;
const FINISHED = new Set(['completed', 'review', 'failed', 'stopped', 'interrupted']);

// The finished task's report (Chief's summary plus a few counts). Approved phones only, like chat.
function remoteReport(item) {
  if (!FINISHED.has(item.status) || (!item.summary && !item.report && !item.error)) return null;
  const report = item.report || {};
  return {
    summary: text(item.summary, SUMMARY_TEXT), error: text(item.error, 300),
    durationMs: Number(report.durationMs) || 0, agentCount: Number(report.agentCount) || 0, fileCount: Number(report.fileCount) || 0,
    tokens: (Number(report.tokens?.input) || 0) + (Number(report.tokens?.output) || 0), approvals: Number(report.approvals) || 0,
  };
}

const remoteAgents = (agents) => (agents || []).slice(0, 30).map((agent) => ({
  id: text(agent.id, 64), role: text(agent.role, 40), isChief: Boolean(agent.isChief), parentId: agent.parentId ?? null,
  depth: Number(agent.depth) || 0, state: text(agent.state, 20),
}));

// `chat` is only for the approved-user state document, never for guest share views.
export function remoteSnapshot(snapshot, { chat = false } = {}) {
  return {
    cabins: snapshot.cabins.map((cabin) => {
      const report = chat ? remoteReport(cabin) : null;
      return {
        id: cabin.id, name: cabin.name, index: cabin.index, color: cabin.color,
        status: cabin.status, questions: cabin.questions, approvals: cabin.approvals, changes: cabin.changes,
        chain: cabinChain(snapshot, cabin),
        ...(chat ? { chat: cabinChat(snapshot, cabin) } : {}),
        ...(report ? { report } : {}),
        agents: cabin.agents.map((agent) => ({
          id: agent.id, role: agent.role, isChief: agent.isChief, parentId: agent.parentId,
          depth: agent.depth, state: agent.state,
        })),
      };
    }),
  };
}

// Approvals and questions waiting for a person, so approved phones can answer them. Editors only.
export function remotePending(snapshot) {
  const approvals = (snapshot.approvals || []).map((item) => ({
    id: text(item.id, 128), type: 'approval', cabinId: text(item.cabinId, 64), cabinName: text(item.cabinName, 80), role: text(item.role, 40),
    kind: text(item.kind, 40), risk: text(item.risk, 20), title: text(item.title, 200), detail: text(item.detail, 600),
  }));
  const questions = (snapshot.questions || []).map((item) => ({
    id: text(item.id, 128), type: 'question', cabinId: text(item.cabinId, 64), cabinName: text(item.cabinName, 80), role: text(item.role, 40),
    question: text(item.question, 600), choices: (item.choices || []).slice(0, 8).map((choice) => text(choice, 120)),
  }));
  return [...approvals, ...questions].slice(0, 20);
}

const folderName = (path) => String(path || '').split(/[\\/]/).filter(Boolean).pop() || '';

// Android Studio / VS Code / Copilot CLI sessions running on the laptop: title, state and the project folder's
// name only. Full paths and logs stay local. `tasks` are AgenVerse follow-ups sent to those sessions.
export function remoteSessions(list, tasks = []) {
  const bySession = new Map((tasks || []).map((task) => [task.sessionId, task]));
  const remoteTask = (task) => task && {
    missionId: text(task.missionId, 64), status: text(task.status, 20), request: text(task.request, 200),
    questions: Number(task.questions) || 0, approvals: Number(task.approvals) || 0, changes: Number(task.changes) || 0,
    agents: remoteAgents(task.agents), report: remoteReport(task),
  };
  const open = (list || []).slice(0, 15).map((item) => {
    const task = bySession.get(item.id);
    const busy = task && (['starting', 'running'].includes(task.status) || task.changes > 0);
    return {
      id: text(item.id, 64), title: text(item.title, 110), client: text(item.client, 60), state: text(item.state, 20),
      folder: text(folderName(item.cwd), 80), canPrompt: item.state === 'idle' && Boolean(item.cwd) && !busy,
      ...(task ? { task: remoteTask(task) } : {}),
    };
  });
  // Follow-ups whose session was closed in the other app stay visible until they finish and are reviewed.
  const listed = new Set(open.map((item) => item.id));
  const orphans = (tasks || []).filter((task) => !listed.has(task.sessionId)).slice(0, Math.max(0, 15 - open.length)).map((task) => ({
    id: text(task.sessionId, 64), title: text(task.title, 110), client: text(task.app, 60), state: 'closed',
    folder: text(task.folder, 80), canPrompt: false, task: remoteTask(task),
  }));
  return [...open, ...orphans];
}

const SESSION_PREFIX = 'ext-';
const COMMAND_ACTIONS = new Set(['lock', 'approve', 'reject', 'answer', 'telegram-link', 'telegram-unlink', 'apply-changes', 'reject-changes']);
const REVIEW_LIMITS = { files: 25, diff: 3000, total: 40_000 };

// Staged changes for phone review (AGENVERSE_REMOTE_REVIEW=1 only): paths, status and trimmed diffs.
export function remoteReview(missionId, changes) {
  let budget = REVIEW_LIMITS.total;
  const files = changes.slice(0, REVIEW_LIMITS.files).map((change) => {
    let diff = typeof change.diff === 'string' ? change.diff : '';
    if (diff.length > REVIEW_LIMITS.diff) diff = `${diff.slice(0, REVIEW_LIMITS.diff)}\n… (diff shortened; see the laptop for all of it)`;
    if (diff.length > budget) diff = '';
    budget -= diff.length;
    return {
      path: text(change.path, 200), status: text(change.status, 20), binary: Boolean(change.binary), diff,
      omitted: !diff && Boolean(change.diff || change.diffOmitted),
    };
  });
  return { missionId: text(missionId, 64), count: changes.length, files, truncated: changes.length > files.length };
}
const OWNER_ACTIONS = new Set(['telegram-link', 'telegram-unlink']);
const CAMERA_FRESH_MS = 60_000;
const MAX_PHOTO = 700_000;

export class RemoteOffice {
  constructor({
    db, engine, officeId, keepAwake = false, authorize = async () => false, isOwner = async () => false,
    lock = null, externalSessions = null, camera = null, telegram = null, onFailure = () => {}, review = false, push = null,
  }) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(officeId || '')) throw new Error('Remote office ID must contain 1-64 letters, numbers, underscores, or hyphens.');
    this.engine = engine;
    this.authorize = authorize;
    this.onFailure = onFailure;
    this.db = db;
    this.instanceId = randomUUID();
    this.state = db.collection('agenverseRemote').doc(officeId).collection('state').doc('current');
    this.prompts = db.collection('agenverseRemote').doc(officeId).collection('prompts');
    this.session = db.collection('agenverseRemote').doc(officeId).collection('control').doc('session');
    this.shares = db.collection('agenverseRemote').doc(officeId).collection('views');
    this.officeId = officeId;
    this.share = null;
    this.inflight = new Set();
    this.processing = new Set();
    this.writeQueue = Promise.resolve();
    this.closed = false;
    this.timer = null;
    this.lastWrite = 0;
    this.lastSnapshot = null;
    this.dirty = false;
    this.publishing = false;
    this.keepAwake = keepAwake ? new KeepAwake({ instanceId: this.instanceId, onChange: () => this.schedule() }) : null;
    this.isOwner = isOwner;
    this.lock = lock;
    this.externalSessions = externalSessions;
    this.sessionList = [];
    this.commands = db.collection('agenverseRemote').doc(officeId).collection('commands');
    this.camera = camera?.enabled ? camera : null;
    this.cameraLive = db.collection('agenverseRemote').doc(officeId).collection('camera').doc('live');
    this.cameraPhoto = db.collection('agenverseRemote').doc(officeId).collection('camera').doc('photo');
    this.cameraHandled = new Set();
    this.telegram = telegram;
    this.review = Boolean(review);
    this.reviews = new Map();
    this.reviewLoading = new Set();
    this.push = push;
  }

  features() {
    return {
      lock: Boolean(this.lock), camera: Boolean(this.camera), cameraReady: Boolean(this.camera?.connected),
      telegram: this.telegram?.state() || 'off', telegramBot: text(this.telegram?.username, 64),
      review: this.review, pushKey: text(this.push?.publicKey, 120),
    };
  }

  // Keeps the staged diffs of tasks awaiting review, so approved phones can review and apply them.
  attachReviews(local, snapshot) {
    const wanted = new Map();
    for (const cabin of local.cabins) if (cabin.changes > 0 && cabin.missionId) wanted.set(cabin.missionId, cabin.changes);
    for (const task of local.sessionTasks || []) if (task.changes > 0 && task.missionId) wanted.set(task.missionId, task.changes);
    for (const id of this.reviews.keys()) if (!wanted.has(id)) this.reviews.delete(id);
    for (const [id, count] of wanted) {
      const cached = this.reviews.get(id);
      if (!cached || (cached.count !== count && Date.now() - cached.loadedAt > 30_000)) this.loadReview(id);
    }
    const strip = ({ loadedAt: _loaded, ...review }) => review;
    for (const cabin of snapshot.cabins) {
      const review = this.reviews.get(local.cabins.find((entry) => entry.id === cabin.id)?.missionId);
      if (review && cabin.changes > 0) cabin.review = strip(review);
    }
    for (const session of snapshot.sessions || []) {
      const review = session.task && this.reviews.get(session.task.missionId);
      if (review && session.task.changes > 0) session.task.review = strip(review);
    }
  }

  loadReview(missionId) {
    if (this.reviewLoading.has(missionId) || typeof this.engine.getChanges !== 'function') return;
    this.reviewLoading.add(missionId);
    void Promise.resolve().then(() => this.engine.getChanges(missionId))
      .then((changes) => { this.reviews.set(missionId, { ...remoteReview(missionId, changes), loadedAt: Date.now() }); this.schedule(); })
      .catch((error) => console.error('Unable to read staged changes for the phone:', error.message))
      .finally(() => this.reviewLoading.delete(missionId));
  }

  // Keep-awake on/off from the laptop itself (Telegram). Uses the same document as the phone, so both stay in sync.
  async setKeepAwake(on) {
    if (!this.keepAwake) throw new Error('Keep-awake is turned off on the laptop. Set AGENVERSE_REMOTE_KEEP_AWAKE=1.');
    await this.db.runTransaction(async (tx) => {
      const [current, state] = await Promise.all([tx.get(this.session), tx.get(this.state)]);
      if (!this.ownsLease(state)) throw new Error('The phone relay is not connected.');
      const data = current.data();
      if (on) {
        tx.set(this.session, { enabled: true, sleep: false, instanceId: this.instanceId, sessionId: randomUUID(),
          startedAt: serverTimestamp(), updatedAt: serverTimestamp() });
      } else {
        if (data?.enabled !== true || data.instanceId !== this.instanceId) throw new Error('Keep-awake is not on.');
        tx.update(this.session, { enabled: false, sleep: true, updatedAt: serverTimestamp() });
      }
    });
  }

  keepAwakeOn() {
    return ['active', 'starting'].includes(this.keepAwake?.status);
  }

  async refreshSessions() {
    if (!this.externalSessions || this.closed) return;
    try {
      const next = await this.externalSessions.list();
      if (JSON.stringify(remoteSessions(next)) !== JSON.stringify(remoteSessions(this.sessionList))) {
        this.sessionList = next;
        this.schedule();
      }
    } catch (error) {
      console.error('Unable to list laptop sessions:', error.message);
    }
  }

  publish() {
    const write = this.writeQueue.then(async () => {
      if (this.closed) return;
      const local = this.engine.snapshot();
      const snapshot = remoteSnapshot(local, { chat: true });
      snapshot.pending = remotePending(local);
      snapshot.sessions = remoteSessions(this.sessionList, local.sessionTasks);
      if (this.review) this.attachReviews(local, snapshot);
      snapshot.features = this.features();
      snapshot.keepAwake = this.keepAwake
        ? { status: this.keepAwake.status, error: this.keepAwake.error }
        : { status: 'disabled', error: '' };
      const fingerprint = JSON.stringify(snapshot);
      if (fingerprint === this.lastSnapshot && Date.now() - this.lastWrite < HEARTBEAT_MS) return;
      await this.db.runTransaction(async (tx) => {
        const current = await tx.get(this.state);
        const data = current.data();
        const heartbeat = data?.updatedAt?.toMillis();
        if (data?.instanceId && data.instanceId !== this.instanceId && heartbeat && Date.now() - heartbeat < LEASE_MS) {
          throw new Error('Another desktop is connected to this remote office.');
        }
        tx.set(this.state, { ...snapshot, instanceId: this.instanceId, updatedAt: serverTimestamp() });
        if (this.share && Date.now() < this.share.expiresAt) {
          tx.set(this.share.ref, { ...remoteSnapshot(this.engine.snapshot()), expiresAt: Timestamp.fromMillis(this.share.expiresAt), updatedAt: serverTimestamp() });
        }
      });
      this.lastWrite = Date.now();
      this.lastSnapshot = fingerprint;
    });
    this.writeQueue = write.catch(() => {});
    return write;
  }

  createShare(remoteUrl) {
    let url;
    try { url = new URL(remoteUrl); } catch {
      const error = new Error('Set AGENVERSE_REMOTE_PUBLIC_URL to your deployed HTTPS phone website in .env, then restart the laptop server.');
      error.status = 400;
      throw error;
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      const error = new Error('AGENVERSE_REMOTE_PUBLIC_URL must be an HTTPS URL without credentials, a query, or a fragment.');
      error.status = 400;
      throw error;
    }
    const operation = this.writeQueue.then(async () => {
      if (this.closed) throw new Error('Remote office is stopped.');
      const token = randomBytes(32).toString('base64url');
      const ref = this.shares.doc(token);
      const expiresAt = Date.now() + SHARE_MS;
      await this.db.runTransaction(async (tx) => {
        const state = (await tx.get(this.state)).data();
        if (state?.instanceId !== this.instanceId || !state.updatedAt?.toMillis()
          || Date.now() - state.updatedAt.toMillis() >= LEASE_MS) throw new Error('Remote office is not connected.');
        if (this.share) tx.delete(this.share.ref);
        tx.set(ref, { ...remoteSnapshot(this.engine.snapshot()), expiresAt: Timestamp.fromMillis(expiresAt), updatedAt: serverTimestamp() });
      });
      clearTimeout(this.shareTimer);
      this.share = { ref, expiresAt };
      this.shareTimer = setTimeout(() => {
        void this.revokeShare().catch((error) => console.error('Unable to expire office share:', error.message));
      }, SHARE_MS);
      url.hash = `view=${this.officeId}.${token}`;
      return { url: url.toString(), expiresAt };
    });
    this.writeQueue = operation.catch(() => {});
    return operation;
  }

  revokeShare() {
    const operation = this.writeQueue.then(async () => {
      if (!this.share) return;
      await this.share.ref.delete();
      this.share = null;
      clearTimeout(this.shareTimer);
    });
    this.writeQueue = operation.catch(() => {});
    return operation;
  }

  schedule() {
    if (this.closed) return;
    this.dirty = true;
    if (this.timer || this.publishing) return;
    const delay = Math.max(0, UPDATE_MS - (Date.now() - this.lastWrite));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.dirty = false;
      this.publishing = true;
      void this.publish().catch((error) => console.error('Remote office update failed:', error.message)).finally(() => {
        this.publishing = false;
        if (this.dirty) this.schedule();
      });
    }, delay);
  }

  async processPrompt(ref) {
    if (this.inflight.has(ref.id) || this.closed) return;
    this.inflight.add(ref.id);
    try {
      const claimed = await this.db.runTransaction(async (tx) => {
        const [request, state] = await Promise.all([tx.get(ref), tx.get(this.state)]);
        const data = request.data();
        if (!data || data.status !== 'queued') return null;
        const owner = state.data();
        if (owner?.instanceId !== this.instanceId || !owner.updatedAt?.toMillis()
          || Date.now() - owner.updatedAt.toMillis() >= LEASE_MS) return null;
        const expires = data.expiresAt?.toMillis();
        const valid = data.instanceId === this.instanceId
          && Number.isFinite(expires) && expires > Date.now()
          && typeof data.uid === 'string' && data.uid.length > 0
          && typeof data.email === 'string' && data.email.length > 0
          && typeof data.cabinId === 'string' && typeof data.prompt === 'string'
          && data.prompt.trim().length > 0 && data.prompt.length <= 4000;
        const claimed = valid ? { cabinId: data.cabinId, prompt: data.prompt, uid: data.uid, email: data.email } : null;
        tx.update(ref, { status: valid ? 'claimed' : 'rejected', prompt: deleteField() });
        return claimed;
      });
      if (!claimed) return;
      if (this.closed) {
        await ref.update({ status: 'rejected' });
        return;
      }
      let permitted = false;
      try { permitted = await this.authorize(claimed.uid, claimed.email); }
      catch (error) { console.error('Remote prompt authorization failed:', error.message); }
      if (!permitted) {
        await ref.update({ status: 'rejected' });
        return;
      }
      try {
        if (claimed.cabinId.startsWith(SESSION_PREFIX)) {
          // A prompt for an idle Android Studio / VS Code / CLI session open on the laptop.
          const session = await this.externalSessions?.get(claimed.cabinId.slice(SESSION_PREFIX.length));
          if (!session) throw new Error('That session is not open any more.');
          await this.engine.promptExternalSession(session, claimed.prompt, 'mobile');
        } else {
          await this.engine.startMission(claimed.cabinId, claimed.prompt, [], 'mobile');
        }
      } catch (error) {
        console.error('Remote task could not start:', error.message);
        await ref.update({ status: 'rejected' });
        return;
      }
      await ref.update({ status: 'started' });
    } catch (error) {
      console.error('Remote prompt processing failed:', error.message);
      if (error.code === 'permission-denied') {
        try {
          await this.db.runTransaction(async (tx) => {
            const [request, state] = await Promise.all([tx.get(ref), tx.get(this.state)]);
            if (request.data()?.status === 'queued' && state.data()?.instanceId === this.instanceId) {
              tx.update(ref, { status: 'rejected', prompt: deleteField() });
            }
          });
        } catch (failure) {
          console.error('Unable to reject remote prompt:', failure.message);
        }
      }
    } finally {
      this.inflight.delete(ref.id);
    }
  }

  ownsLease(state) {
    const owner = state.data();
    return owner?.instanceId === this.instanceId && owner.updatedAt?.toMillis()
      && Date.now() - owner.updatedAt.toMillis() < LEASE_MS;
  }

  async runCommand({ action, targetId, text: value, uid, email }) {
    if (OWNER_ACTIONS.has(action)) {
      if (!this.telegram) throw new Error('Telegram is not set up on the laptop. Add AGENVERSE_TELEGRAM_BOT_TOKEN to .env and restart.');
      if (!(await this.isOwner(uid, email))) throw new Error('Only the office owner can connect Telegram.');
      if (action === 'telegram-link') this.telegram.allowLink(targetId);
      else await this.telegram.unlink();
      this.schedule();
    } else if (action === 'lock') {
      if (!this.lock) throw new Error('Locking from the phone is turned off on the laptop.');
      await this.lock();
      console.log('Remote lock: the laptop was locked from the phone.');
    } else if (action === 'answer') {
      this.engine.answerQuestion(targetId, { answer: value });
    } else if (action === 'apply-changes' || action === 'reject-changes') {
      return this.decideChanges(action, targetId, value);
    } else {
      this.engine.decideApproval(targetId, action);
    }
  }

  // Applies (all or the selected files) or discards a task's staged changes. Returns a note for the phone.
  async decideChanges(action, missionId, value) {
    if (!this.review) throw new Error('Reviewing changes from the phone is turned off on the laptop. Set AGENVERSE_REMOTE_REVIEW=1.');
    let paths;
    if (action === 'apply-changes' && value) {
      try { paths = JSON.parse(value); } catch { paths = null; }
      if (!Array.isArray(paths) || !paths.length || paths.some((path) => typeof path !== 'string')) throw new Error('Choose at least one file to apply.');
    }
    const result = await this.engine.decideChanges(missionId, { decision: action === 'apply-changes' ? 'approve' : 'reject', ...(paths ? { paths } : {}) });
    this.reviews.delete(missionId);
    this.schedule();
    console.log(`Remote review: staged changes ${action === 'apply-changes' ? 'applied' : 'discarded'} from the phone.`);
    if (action === 'reject-changes') return 'Changes discarded. The project folder was not modified.';
    const held = (result.conflicts?.length || 0) + (result.skipped?.length || 0);
    return held
      ? `Applied ${result.applied.length} file(s). ${held} changed on the laptop since the task started and stay for review there.`
      : `Applied ${result.applied.length} file(s) to the project folder.`;
  }

  // Phone commands: lock the laptop, or approve/reject/answer what an agent is waiting for.
  async processCommand(ref) {
    const key = `command:${ref.id}`;
    if (this.inflight.has(key) || this.closed) return;
    this.inflight.add(key);
    try {
      const claimed = await this.db.runTransaction(async (tx) => {
        const [request, state] = await Promise.all([tx.get(ref), tx.get(this.state)]);
        const data = request.data();
        if (!data || data.status !== 'queued' || !this.ownsLease(state)) return null;
        const expires = data.expiresAt?.toMillis();
        const valid = data.instanceId === this.instanceId && Number.isFinite(expires) && expires > Date.now()
          && typeof data.uid === 'string' && data.uid.length > 0 && typeof data.email === 'string' && data.email.length > 0
          && COMMAND_ACTIONS.has(data.action) && typeof data.targetId === 'string' && data.targetId.length <= 128
          && (data.action === 'lock' || data.targetId.length > 0)
          && (data.action !== 'answer' || (typeof data.text === 'string' && data.text.trim().length > 0 && data.text.length <= 4000));
        const claim = valid ? { action: data.action, targetId: data.targetId, text: data.text, uid: data.uid, email: data.email } : null;
        tx.update(ref, { status: valid ? 'claimed' : 'rejected', text: deleteField() });
        return claim;
      });
      if (!claimed) return;
      let permitted = false;
      try { permitted = !this.closed && await this.authorize(claimed.uid, claimed.email); }
      catch (error) { console.error('Remote command authorization failed:', error.message); }
      if (!permitted) {
        await ref.update({ status: 'rejected', error: 'Not allowed.' });
        return;
      }
      let note;
      try {
        note = await this.runCommand(claimed);
      } catch (error) {
        await ref.update({ status: 'rejected', error: text(error.message || 'Failed.', 300) });
        return;
      }
      await ref.update({ status: 'done', ...(typeof note === 'string' && note ? { error: text(note, 300) } : {}) });
    } catch (error) {
      console.error('Remote command processing failed:', error.message);
    } finally {
      this.inflight.delete(key);
    }
  }

  fresh(data) {
    const at = data?.updatedAt?.toMillis();
    return data?.instanceId === this.instanceId && Number.isFinite(at) && Math.abs(Date.now() - at) < CAMERA_FRESH_MS;
  }

  // Writes the laptop's reply only if the phone has not replaced the request in the meantime.
  async replyCamera(ref, field, id, value) {
    await this.db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data();
      if (current?.[field] !== id || current.status !== 'requested') return;
      tx.update(ref, { ...value, updatedAt: serverTimestamp() });
    });
  }

  async handleLive(data) {
    if (!this.camera || !data) return;
    if (data.status === 'ended') {
      this.camera.endLive(data.sessionId);
      return;
    }
    const id = data.sessionId;
    if (data.status !== 'requested' || typeof id !== 'string' || this.cameraHandled.has(id) || !this.fresh(data)) return;
    this.cameraHandled.add(id);
    try {
      if (!(await this.isOwner(data.uid, data.email))) throw new Error('Only the office owner can use the camera.');
      if (typeof data.offer !== 'string' || !data.offer || data.offer.length > 20_000) throw new Error('Invalid video request.');
      const answer = await this.camera.startLive({ sessionId: id, offer: data.offer, viewer: text(data.email, 120) });
      await this.replyCamera(this.cameraLive, 'sessionId', id, { status: 'answered', answer, error: '' });
      console.log(`Remote camera: live view started for ${data.email}.`);
    } catch (error) {
      this.camera.endLive(id);
      await this.replyCamera(this.cameraLive, 'sessionId', id, { status: 'failed', answer: '', error: text(error.message, 300) })
        .catch((failure) => console.error('Unable to report the camera failure:', failure.message));
    }
  }

  async handlePhoto(data) {
    if (!this.camera || !data) return;
    const id = data.requestId;
    if (data.status !== 'requested' || typeof id !== 'string' || this.cameraHandled.has(id) || !this.fresh(data)) return;
    this.cameraHandled.add(id);
    try {
      if (!(await this.isOwner(data.uid, data.email))) throw new Error('Only the office owner can use the camera.');
      const image = await this.camera.photo({ viewer: text(data.email, 120) });
      if (image.length > MAX_PHOTO) throw new Error('The photo is too large.');
      await this.replyCamera(this.cameraPhoto, 'requestId', id, { status: 'ready', image, error: '' });
      console.log(`Remote camera: photo taken for ${data.email}.`);
    } catch (error) {
      await this.replyCamera(this.cameraPhoto, 'requestId', id, { status: 'failed', image: '', error: text(error.message, 300) })
        .catch((failure) => console.error('Unable to report the camera failure:', failure.message));
    }
  }

  async endLiveDocument(sessionId) {
    try {
      await this.db.runTransaction(async (tx) => {
        const current = (await tx.get(this.cameraLive)).data();
        if (current?.sessionId !== sessionId || !['requested', 'answered'].includes(current.status)) return;
        tx.update(this.cameraLive, { status: 'ended', updatedAt: serverTimestamp() });
      });
    } catch (error) {
      console.error('Unable to end the camera session:', error.message);
    }
  }

  listen(ref, handler, label) {
    return ref.onSnapshot(
      (snapshot) => { void handler(snapshot.data()).catch((error) => console.error(`${label} failed:`, error.message)); },
      (error) => console.error(`${label} listener failed:`, error.message),
    );
  }

  async start() {
    this.unsubscribeEngine = this.engine.onChange(() => this.schedule());
    if (this.externalSessions) this.sessionList = await this.externalSessions.list().catch(() => []);
    this.publishing = true;
    try {
      await this.publish();
    } catch (error) {
      this.unsubscribeEngine();
      throw error;
    } finally {
      this.publishing = false;
    }
    if (this.dirty) this.schedule();
    this.unsubscribePrompts = this.prompts.where('status', '==', 'queued').onSnapshot(
      (snapshot) => {
        for (const change of snapshot.docChanges()) {
          if (change.type !== 'removed') {
            const processing = this.processPrompt(change.doc.ref);
            this.processing.add(processing);
            void processing.finally(() => this.processing.delete(processing));
          }
        }
      },
      (error) => {
        console.error('Remote prompt listener failed; remote office is stopping:', error.message);
        void this.stop().catch((failure) => console.error('Remote office shutdown failed:', failure.message))
          .finally(() => this.onFailure(error));
      },
    );
    if (this.keepAwake) {
      this.unsubscribeSession = this.session.onSnapshot(
        (snapshot) => { void this.keepAwake.update(snapshot.data()); },
        (error) => {
          console.error('Remote session listener failed:', error.message);
          clearInterval(this.sessionTimer);
          clearTimeout(this.shareTimer);
          void this.keepAwake.update(null).then(() => {
            this.keepAwake.setStatus('error', 'Remote session listener failed. Restart the laptop relay.');
          });
        },
      );
      this.sessionTimer = setInterval(() => { void this.keepAwake.refresh(); }, 2_000);
    }
    this.unsubscribeCommands = this.commands.where('status', '==', 'queued').onSnapshot(
      (snapshot) => {
        for (const change of snapshot.docChanges()) {
          if (change.type === 'removed') continue;
          const processing = this.processCommand(change.doc.ref);
          this.processing.add(processing);
          void processing.finally(() => this.processing.delete(processing));
        }
      },
      (error) => console.error('Remote command listener failed:', error.message),
    );
    if (this.camera) {
      this.camera.onChange = () => this.schedule();
      this.camera.onLiveEnd = (sessionId) => { void this.endLiveDocument(sessionId); };
      this.unsubscribeLive = this.listen(this.cameraLive, (data) => this.handleLive(data), 'Remote camera');
      this.unsubscribePhoto = this.listen(this.cameraPhoto, (data) => this.handlePhoto(data), 'Remote photo');
    }
    if (this.externalSessions) this.sessionsTimer = setInterval(() => { void this.refreshSessions(); }, 10_000);
    this.push?.attach(this.db.collection('agenverseRemote').doc(this.officeId).collection('pushSubscriptions'));
    this.heartbeat = setInterval(() => this.schedule(), HEARTBEAT_MS);
  }

  async stop() {
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.shareTimer);
    clearInterval(this.heartbeat);
    clearInterval(this.sessionTimer);
    clearInterval(this.sessionsTimer);
    this.unsubscribeEngine?.();
    this.unsubscribePrompts?.();
    this.unsubscribeSession?.();
    this.unsubscribeCommands?.();
    this.unsubscribeLive?.();
    this.unsubscribePhoto?.();
    this.push?.detach();
    if (this.camera) {
      const live = this.camera.live?.id;
      this.camera.onChange = null;
      this.camera.onLiveEnd = null;
      this.camera.endLive(live);
      if (live) await this.endLiveDocument(live);
    }
    await this.keepAwake?.stop();
    try {
      await this.writeQueue;
      await Promise.all(this.processing);
      if (this.share) {
        await this.share.ref.delete();
        this.share = null;
      }
      await this.db.runTransaction(async (tx) => {
        const state = await tx.get(this.state);
        if (state.data()?.instanceId === this.instanceId) tx.update(this.state, { updatedAt: deleteField() });
      });
    } catch (error) {
      console.error('Remote office shutdown failed:', error.message);
    }
  }
}
