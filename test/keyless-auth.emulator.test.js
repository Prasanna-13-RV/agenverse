import assert from 'node:assert/strict';
import test from 'node:test';
import { connectAuthEmulator } from 'firebase/auth';
import { connectFirestoreEmulator } from 'firebase/firestore';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { KeylessOfficeAuth } from '../server/keyless-auth.mjs';

test('keyless account approval binds unverified emails to Firebase UIDs without sending mail', {
  skip: !process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const projectId = 'demo-agenverse-test';
  const adminUid = 'REPLACE_WITH_OWNER_UID';
  const officeId = 'REPLACE_WITH_OFFICE_ID';
  const app = initializeApp({ projectId }, projectId);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const service = new KeylessOfficeAuth({ projectId, apiKey: 'test-key', adminUid, officeId });
  const createContext = service.context.bind(service);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  service.context = () => {
    const context = createContext();
    connectAuthEmulator(context.auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
    connectFirestoreEmulator(context.db, host, Number(port));
    return context;
  };
  const request = (session) => ({ headers: { cookie: `agenverse_session=${session}` } });
  const clearAccounts = async () => {
    const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${projectId}/accounts`, { method: 'DELETE' });
    if (!response.ok) throw new Error(`Unable to clear test accounts: HTTP ${response.status}`);
  };
  try {
    await clearAccounts();
    await auth.createUser({ uid: adminUid, email: 'admin@worldline.com', password: 'admin-password-123', emailVerified: false });
    await assert.rejects(service.login('admin@worldline.com', 'admin-password-123'), /super-admin record/);
    await service.register('user@worldline.com', 'user-password-123');
    await assert.rejects(service.bootstrapSuperAdmin('user@worldline.com', 'user-password-123'), /configured super-admin UID/);
    assert.equal((await db.doc(`agenverseRemote/${officeId}/superAdmins/${adminUid}`).get()).exists, false);
    await db.doc(`agenverseRemote/${officeId}/superAdmins/${adminUid}`).set({ uid: adminUid, email: 'admin@worldline.com' });
    assert.equal((await service.bootstrapSuperAdmin('admin@worldline.com', 'admin-password-123')).created, false);
    assert.equal((await db.doc(`agenverseRemote/${officeId}/superAdminBootstraps/${adminUid}`).get()).exists, true);
    await db.doc(`agenverseRemote/${officeId}/superAdmins/${adminUid}`).delete();
    await assert.rejects(service.bootstrapSuperAdmin('admin@worldline.com', 'admin-password-123'), /access was removed/);
    await db.doc(`agenverseRemote/${officeId}/superAdminBootstraps/${adminUid}`).delete();
    assert.equal((await service.bootstrapSuperAdmin('admin@worldline.com', 'admin-password-123')).created, true);
    assert.equal((await service.bootstrapSuperAdmin('admin@worldline.com', 'admin-password-123')).created, false);
    await db.doc(`agenverseRemote/${officeId}/superAdmins/${adminUid}`).delete();
    await assert.rejects(service.bootstrapSuperAdmin('admin@worldline.com', 'admin-password-123'), /access was removed/);
    await db.doc(`agenverseRemote/${officeId}/superAdmins/${adminUid}`).set({ uid: adminUid, email: 'admin@worldline.com' });
    const admin = await service.login('admin@worldline.com', 'admin-password-123');
    assert.equal(admin.profile.role, 'admin');

    const user = await service.login('user@worldline.com', 'user-password-123');
    assert.equal(user.profile.officeAccess, false);
    assert.equal((await auth.getUser(user.profile.uid)).emailVerified, false);
    const emails = await (await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${projectId}/oobCodes`)).json();
    assert.equal((emails.oobCodes || []).length, 0);

    await assert.rejects(service.listUsers(request(user.session)), (error) => error.code === 'permission-denied');
    const users = await service.listUsers(request(admin.session));
    assert.equal(users.find((entry) => entry.email === 'user@worldline.com').uid, user.profile.uid);
    await service.updateUser(request(admin.session), 'user@worldline.com', true);
    assert.equal((await service.session(request(user.session))).officeAccess, true);
    assert.equal(await service.authorized(service.contextFor(request(admin.session)), user.profile.uid, 'user@worldline.com'), true);
    assert.equal(await service.authorized(service.contextFor(request(admin.session)), 'wrong-uid', 'user@worldline.com'), false);
    await service.updateUser(request(admin.session), 'user@worldline.com', false);
    assert.equal((await service.session(request(user.session))).officeAccess, false);
    assert.equal(await service.authorized(service.contextFor(request(admin.session)), user.profile.uid, 'user@worldline.com'), false);
    await assert.rejects(service.login('admin@worldline.com', 'incorrect-password'),
      (error) => ['auth/invalid-credential', 'auth/wrong-password'].includes(error.code));
  } finally {
    for (const session of [...service.sessions.keys()]) await service.logout(request(session));
    await clearAccounts();
    await deleteApp(app);
  }
});
