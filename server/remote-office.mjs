import { randomBytes, randomUUID } from 'node:crypto';
import { deleteField, serverTimestamp, Timestamp } from 'firebase/firestore';
import { KeepAwake } from './keep-awake.mjs';

const LEASE_MS = 45_000;
const HEARTBEAT_MS = 20_000;
const UPDATE_MS = 2_000;
const SHARE_MS = 60 * 60_000;

export function remoteSnapshot(snapshot) {
  return {
    cabins: snapshot.cabins.map((cabin) => ({
      id: cabin.id, name: cabin.name, index: cabin.index, color: cabin.color,
      status: cabin.status, questions: cabin.questions, approvals: cabin.approvals, changes: cabin.changes,
      agents: cabin.agents.map((agent) => ({
        id: agent.id, role: agent.role, isChief: agent.isChief, parentId: agent.parentId,
        depth: agent.depth, state: agent.state,
      })),
    })),
  };
}

export class RemoteOffice {
  constructor({ db, engine, officeId, keepAwake = false, authorize = async () => false, onFailure = () => {} }) {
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
  }

  publish() {
    const write = this.writeQueue.then(async () => {
      if (this.closed) return;
      const snapshot = remoteSnapshot(this.engine.snapshot());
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
        await this.engine.startMission(claimed.cabinId, claimed.prompt, [], 'mobile');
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

  async start() {
    this.unsubscribeEngine = this.engine.onChange(() => this.schedule());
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
    this.heartbeat = setInterval(() => this.schedule(), HEARTBEAT_MS);
  }

  async stop() {
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.shareTimer);
    clearInterval(this.heartbeat);
    clearInterval(this.sessionTimer);
    this.unsubscribeEngine?.();
    this.unsubscribePrompts?.();
    this.unsubscribeSession?.();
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
