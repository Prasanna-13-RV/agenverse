import { randomBytes, randomUUID } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword, getAuth, reload,
  signInWithEmailAndPassword, signOut,
} from 'firebase/auth';
import {
  collection, doc, getDocFromServer, getDocsFromServer, getFirestore, query, runTransaction,
  serverTimestamp, setDoc, setLogLevel, where,
} from 'firebase/firestore';
import { FirebaseOfficeError, normalizeWorkEmail, validatePassword } from './firebase-auth.mjs';

const SESSION_MS = 8 * 60 * 60_000;
const PROFILE_CACHE_MS = 30_000;
// Firestore retries dropped connections itself; its per-retry gRPC warnings are noise in the laptop log.
setLogLevel('error');

const TRANSIENT_CODES = new Set([
  'auth/network-request-failed', 'auth/internal-error', 'auth/too-many-requests', 'auth/timeout',
  'unavailable', 'deadline-exceeded', 'aborted', 'cancelled', 'resource-exhausted', 'internal', 'unknown',
]);

/** True when an error is a temporary connectivity problem rather than a definite loss of access. */
export function isTransientFirebaseError(error) {
  if (!error || error instanceof FirebaseOfficeError) return false;
  if (TRANSIENT_CODES.has(error.code)) return true;
  return /network|offline|ECONNRESET|ENETUNREACH|ETIMEDOUT|EAI_AGAIN|UNAVAILABLE/i.test(error.message || '');
}

function memberEmail(value) {
  const email = normalizeWorkEmail(value);
  if (!/^[a-z0-9._%+-]+@worldline\.com$/.test(email)) {
    throw new FirebaseOfficeError('This email address cannot be used for office access.');
  }
  return email;
}

export class KeylessOfficeAuth {
  constructor({ projectId, apiKey, adminUid, officeId }) {
    if (!projectId || !apiKey || !adminUid || !/^[a-zA-Z0-9_-]{1,64}$/.test(officeId || '')) {
      throw new Error('Firebase project ID, web API key, administrator UID, and office ID are required.');
    }
    this.projectId = projectId;
    this.apiKey = apiKey;
    this.adminUid = adminUid;
    this.officeId = officeId;
    this.sessions = new Map();
  }

  context() {
    const app = initializeApp({ projectId: this.projectId, apiKey: this.apiKey }, `agenverse-${randomUUID()}`);
    return { app, auth: getAuth(app), db: getFirestore(app) };
  }

  member(db, uid) {
    return doc(db, 'agenverseRemote', this.officeId, 'members', uid);
  }

  request(db, uid) {
    return doc(db, 'agenverseRemote', this.officeId, 'registrationRequests', uid);
  }

  superAdmin(db, uid) {
    return doc(db, 'agenverseRemote', this.officeId, 'superAdmins', uid);
  }

  superAdminBootstrap(db, uid) {
    return doc(db, 'agenverseRemote', this.officeId, 'superAdminBootstraps', uid);
  }

  async close(context) {
    try { await signOut(context.auth); }
    finally { await deleteApp(context.app); }
  }

  async register(email, password) {
    const normalized = memberEmail(email);
    validatePassword(password);
    const context = this.context();
    try {
      await createUserWithEmailAndPassword(context.auth, normalized, password);
    } finally { await this.close(context); }
  }

  async bootstrapSuperAdmin(email, password) {
    const normalized = memberEmail(email);
    const context = this.context();
    try {
      const { user } = await signInWithEmailAndPassword(context.auth, normalized, password);
      if (user.uid !== this.adminUid || memberEmail(user.email) !== normalized) {
        throw new FirebaseOfficeError('This account does not match the configured super-admin UID.');
      }
      await user.getIdToken(true);
      const adminRef = this.superAdmin(context.db, user.uid);
      const bootstrapRef = this.superAdminBootstrap(context.db, user.uid);
      return await runTransaction(context.db, async (tx) => {
        const [admin, bootstrap] = await Promise.all([tx.get(adminRef), tx.get(bootstrapRef)]);
        if (admin.exists() && (admin.data().uid !== user.uid || admin.data().email !== normalized)) {
          throw new FirebaseOfficeError('The existing super-admin record does not match this account. Check it in Firebase Console.');
        }
        if (bootstrap.exists() && bootstrap.data().uid !== user.uid) {
          throw new FirebaseOfficeError('The super-admin bootstrap record is invalid. Check it in Firebase Console.');
        }
        if (!admin.exists() && bootstrap.exists()) {
          throw new FirebaseOfficeError('Super-admin access was removed. Restore it through Firebase Console.');
        }
        if (!admin.exists()) tx.set(adminRef, { uid: user.uid, email: normalized });
        if (!bootstrap.exists()) tx.set(bootstrapRef, { uid: user.uid });
        return { created: !admin.exists() };
      });
    } finally { await this.close(context); }
  }

  async profile(context, createRequest = false) {
    const user = context.auth.currentUser;
    if (!user) return null;
    await reload(user);
    const email = memberEmail(user.email);
    await user.getIdToken(true);
    if (user.uid === this.adminUid) {
      const admin = (await getDocFromServer(this.superAdmin(context.db, user.uid))).data();
      if (admin?.uid !== user.uid || admin.email !== email) {
        throw new FirebaseOfficeError('The super-admin record is missing or does not match this account. Check Firestore setup.');
      }
      return { uid: user.uid, email, role: 'admin', officeAccess: true, mustChange: false };
    }
    const member = (await getDocFromServer(this.member(context.db, user.uid))).data();
    const approved = member?.approved === true && member.email === email && member.uid === user.uid;
    if (!approved && createRequest) {
      const ref = this.request(context.db, user.uid);
      if (!(await getDocFromServer(ref)).exists()) {
        await setDoc(ref, { uid: user.uid, email, status: 'pending', requestedAt: serverTimestamp() });
      }
    }
    return { uid: user.uid, email, role: 'user', officeAccess: approved, mustChange: false };
  }

  async login(email, password) {
    const normalized = memberEmail(email);
    const context = this.context();
    try {
      await signInWithEmailAndPassword(context.auth, normalized, password);
      const profile = this.cacheProfile(context, await this.profile(context, true));
      const session = randomBytes(32).toString('base64url');
      context.expires = Date.now() + SESSION_MS;
      this.sessions.set(session, context);
      return { session, profile };
    } catch (error) {
      await this.close(context);
      throw error;
    }
  }

  contextFor(request) {
    const cookie = (request.headers.cookie || '').split(';').map((part) => part.trim())
      .find((part) => part.startsWith('agenverse_session='));
    return this.sessions.get(cookie?.slice('agenverse_session='.length));
  }

  async session(request) {
    const context = this.contextFor(request);
    if (!context) return null;
    if (context.expires <= Date.now()) { await this.logout(request); return null; }
    const cached = context.profileCache;
    if (cached && Date.now() - cached.at < PROFILE_CACHE_MS) return cached.profile;
    try {
      return this.cacheProfile(context, await this.profile(context));
    } catch (error) {
      if (cached && isTransientFirebaseError(error)) return cached.profile;
      throw error;
    }
  }

  cacheProfile(context, profile) {
    // Only approved profiles are cached so new approvals still appear immediately on the waiting screen.
    context.profileCache = profile?.officeAccess ? { at: Date.now(), profile } : null;
    return profile;
  }

  async logout(request) {
    const cookie = (request.headers.cookie || '').split(';').map((part) => part.trim())
      .find((part) => part.startsWith('agenverse_session='));
    const key = cookie?.slice('agenverse_session='.length);
    const context = this.sessions.get(key);
    this.sessions.delete(key);
    if (context) await this.close(context);
  }

  cookie(session) { return `agenverse_session=${session}; HttpOnly; SameSite=Strict; Path=/`; }

  async authorized(context, uid, email) {
    if (!context || context.expires <= Date.now()) return false;
    const profile = await this.profile(context);
    if (!profile?.officeAccess) return false;
    const normalized = memberEmail(email);
    // Rules recheck the requester's membership atomically when a non-admin relay claims a prompt.
    if (profile.role !== 'admin' && uid !== profile.uid) return true;
    if (uid === this.adminUid) {
      const admin = (await getDocFromServer(this.superAdmin(context.db, uid))).data();
      return admin?.uid === uid && admin.email === normalized;
    }
    const member = (await getDocFromServer(this.member(context.db, uid))).data();
    return member?.approved === true && member.email === normalized && member.uid === uid;
  }

  async listUsers(request) {
    const context = this.contextFor(request);
    if (!context) throw new FirebaseOfficeError('Sign in again.');
    const base = collection(context.db, 'agenverseRemote', this.officeId, 'members');
    const requests = collection(context.db, 'agenverseRemote', this.officeId, 'registrationRequests');
    const [members, pending] = await Promise.all([getDocsFromServer(base), getDocsFromServer(requests)]);
    const users = new Map();
    for (const entry of pending.docs) users.set(entry.data().email, { email: entry.data().email, uid: entry.id, approved: false, requested: true });
    for (const entry of members.docs) {
      if (entry.data().uid !== entry.id || typeof entry.data().email !== 'string') continue;
      const email = entry.data().email;
      const request = users.get(email);
      const uid = request?.uid || entry.data().uid;
      users.set(email, { email, uid, approved: entry.data().approved === true && entry.data().uid === uid, requested: Boolean(request) });
    }
    return [...users.values()].sort((a, b) => a.email.localeCompare(b.email));
  }

  async updateUser(request, email, approved) {
    const context = this.contextFor(request);
    if (!context) throw new FirebaseOfficeError('Sign in again.');
    const normalized = memberEmail(email);
    let uid;
    const requests = collection(context.db, 'agenverseRemote', this.officeId, 'registrationRequests');
    const matches = await getDocsFromServer(query(requests, where('email', '==', normalized)));
    if (matches.size !== 1) throw new FirebaseOfficeError('The user must sign in to request access before approval; resolve duplicate requests first.');
    const entry = matches.docs[0];
    if (entry.data().uid !== entry.id) throw new FirebaseOfficeError('The registration request is invalid.');
    uid = entry.id;
    await setDoc(this.member(context.db, uid), { email: normalized, uid, approved: approved === true });
    for (const session of this.sessions.values()) {
      if (session.profileCache?.profile.uid === uid) session.profileCache = null;
    }
  }
}
