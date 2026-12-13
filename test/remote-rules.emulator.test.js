import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { collection, connectFirestoreEmulator, deleteDoc, doc, getDoc, getDocs, getFirestore, query, serverTimestamp, setDoc, Timestamp, updateDoc, where, writeBatch } from 'firebase/firestore';
import { deleteApp as deleteAdminApp, initializeApp as initializeAdminApp } from 'firebase-admin/app';
import { getFirestore as getAdminFirestore, Timestamp as AdminTimestamp } from 'firebase-admin/firestore';
import { FirebaseClientDb } from '../server/firebase-client-db.mjs';
import { RemoteOffice } from '../server/remote-office.mjs';

test('remote rules isolate requesters and bound phone sessions', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, async () => {
  const projectId = `demo-agenverse-${randomUUID()}`;
  const adminApp = initializeAdminApp({ projectId }, projectId);
  const admin = getAdminFirestore(adminApp);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  const apps = [];
  function client(uid, claims = {}) {
    const app = initializeApp({ projectId, apiKey: 'test-key' }, `${projectId}-${uid || 'guest'}`);
    apps.push(app);
    const db = getFirestore(app);
    connectFirestoreEmulator(db, host, Number(port), uid ? { mockUserToken: { sub: uid, user_id: uid, ...claims } } : {});
    return db;
  }
  const owner = client('REPLACE_WITH_OWNER_UID', { email: 'admin@worldline.com', email_verified: false, firebase: { sign_in_provider: 'password' } });
  const requester = client('REPLACE_WITH_REQUESTER_UID');
  const stranger = client('stranger');
  const guest = client(null);
  const editor = client('editor', { email: 'editor@worldline.com', email_verified: false });
  const impersonator = client('impersonator', { email: 'editor@worldline.com', email_verified: false });
  const pending = client('pending', { email: 'pending@worldline.com', email_verified: false });
  const path = 'agenverseRemote/REPLACE_WITH_OFFICE_ID';
  const request = (db) => doc(db, `${path}/accessRequests/REPLACE_WITH_REQUESTER_UID`);
  const control = (db) => doc(db, `${path}/control/session`);
  const denied = (error) => error.code === 'permission-denied';
  try {
    await assert.rejects(getDoc(doc(owner, `${path}/state/current`)), denied);
    await assert.rejects(setDoc(doc(owner, `${path}/superAdmins/REPLACE_WITH_OWNER_UID`),
      { uid: 'REPLACE_WITH_OWNER_UID', email: 'admin@worldline.com' }), denied);
    const bootstrap = writeBatch(owner);
    bootstrap.set(doc(owner, `${path}/superAdmins/REPLACE_WITH_OWNER_UID`), { uid: 'REPLACE_WITH_OWNER_UID', email: 'admin@worldline.com' });
    bootstrap.set(doc(owner, `${path}/superAdminBootstraps/REPLACE_WITH_OWNER_UID`), { uid: 'REPLACE_WITH_OWNER_UID' });
    await bootstrap.commit();
    await assert.rejects(deleteDoc(doc(owner, `${path}/superAdminBootstraps/REPLACE_WITH_OWNER_UID`)), denied);
    await assert.rejects(setDoc(doc(owner, `${path}/superAdmins/REPLACE_WITH_OWNER_UID`),
      { uid: 'REPLACE_WITH_OWNER_UID', email: 'other@worldline.com' }), denied);
    await admin.doc(`${path}/superAdmins/REPLACE_WITH_OWNER_UID`).delete();
    await assert.rejects(setDoc(doc(owner, `${path}/superAdmins/REPLACE_WITH_OWNER_UID`),
      { uid: 'REPLACE_WITH_OWNER_UID', email: 'admin@worldline.com' }), denied);
    await admin.doc(`${path}/superAdmins/REPLACE_WITH_OWNER_UID`).set({ uid: 'REPLACE_WITH_OWNER_UID', email: 'admin@worldline.com' });
    await assert.rejects(getDocs(collection(owner, `${path}/superAdmins`)), denied);
    await assert.rejects(getDoc(doc(pending, `${path}/state/current`)), denied);
    await setDoc(doc(pending, `${path}/registrationRequests/pending`), {
      uid: 'pending', email: 'pending@worldline.com', status: 'pending', requestedAt: serverTimestamp(),
    });
    await assert.rejects(setDoc(doc(pending, `${path}/members/pending`),
      { email: 'pending@worldline.com', uid: 'pending', approved: true }), denied);
    await assert.rejects(setDoc(doc(owner, `${path}/members/editor`),
      { email: 'editor@worldline.com', uid: 'editor', approved: true }), denied);
    await setDoc(doc(editor, `${path}/registrationRequests/editor`), {
      uid: 'editor', email: 'editor@worldline.com', status: 'pending', requestedAt: serverTimestamp(),
    });
    await setDoc(doc(owner, `${path}/members/editor`), { email: 'editor@worldline.com', uid: 'editor', approved: true });
    await assert.rejects(getDoc(doc(impersonator, `${path}/state/current`)), denied);
    await assert.rejects(getDocs(collection(editor, `${path}/members`)), denied);
    await assert.rejects(getDocs(collection(editor, `${path}/registrationRequests`)), denied);
    await assert.rejects(getDoc(doc(editor, `${path}/members/pending`)), denied);
    await assert.rejects(getDoc(doc(impersonator, `${path}/members/editor`)), denied);
    await assert.rejects(getDoc(doc(editor, `${path}/registrationRequests/pending`)), denied);
    await admin.doc(`${path}/state/current`).set({ instanceId: 'laptop', updatedAt: AdminTimestamp.now() });
    assert.equal((await getDoc(doc(editor, `${path}/state/current`))).data().instanceId, 'laptop');
    await setDoc(doc(collection(editor, `${path}/prompts`)), {
      uid: 'editor', email: 'editor@worldline.com', instanceId: 'laptop', cabinId: 'one', prompt: 'hello',
      status: 'queued', createdAt: serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 20_000),
    });
    await assert.rejects(setDoc(doc(collection(editor, `${path}/prompts`)), {
      uid: 'editor', email: 'pending@worldline.com', instanceId: 'laptop', cabinId: 'one', prompt: 'hello',
      status: 'queued', createdAt: serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 20_000),
    }), denied);
    const token = 'A'.repeat(43);
    await admin.doc(`${path}/views/${token}`).set({ cabins: [], expiresAt: AdminTimestamp.fromMillis(Date.now() + 60_000) });
    assert.equal((await getDoc(doc(guest, `${path}/views/${token}`))).exists(), true);
    await assert.rejects(getDocs(collection(guest, `${path}/views`)), denied);
    await assert.rejects(updateDoc(doc(guest, `${path}/views/${token}`), { cabins: [] }), denied);
    await admin.doc(`${path}/views/${token}`).update({ expiresAt: AdminTimestamp.fromMillis(Date.now() - 1) });
    await assert.rejects(getDoc(doc(stranger, `${path}/views/${token}`)), denied);
    await assert.rejects(getDoc(doc(requester, `${path}/state/current`)), denied);
    await assert.rejects(setDoc(doc(stranger, `${path}/accessRequests/stranger`),
      { uid: 'stranger', status: 'pending', requestedAt: serverTimestamp() }), denied);
    await setDoc(request(requester), { uid: 'REPLACE_WITH_REQUESTER_UID', status: 'pending', requestedAt: serverTimestamp() });
    await assert.rejects(getDoc(request(requester)), denied);
    await assert.rejects(setDoc(request(requester),
      { uid: 'REPLACE_WITH_REQUESTER_UID', status: 'pending', requestedAt: serverTimestamp() }), denied);
    assert.equal((await getDoc(request(owner))).data().status, 'pending');
    assert.equal((await getDocs(query(collection(owner, `${path}/accessRequests`), where('status', '==', 'pending')))).size, 1);
    await assert.rejects(getDocs(collection(requester, `${path}/accessRequests`)), denied);
    await updateDoc(request(owner), { status: 'acknowledged' });

    const startSession = (sessionId) => ({ enabled: true, sleep: false, instanceId: 'laptop', sessionId,
      startedAt: serverTimestamp(), updatedAt: serverTimestamp() });
    await assert.rejects(setDoc(control(requester), startSession('session-1234567890')), denied);
    await setDoc(control(owner), startSession('session-1234567890'));
    await assert.rejects(setDoc(control(owner), { ...startSession('session-1234567890'), graceMinutes: 2 }), denied);
    await assert.rejects(updateDoc(control(owner), { enabled: false, sleep: true, sessionId: 'session-different-12', updatedAt: serverTimestamp() }), denied);
    await updateDoc(control(owner), { enabled: false, sleep: true, updatedAt: serverTimestamp() });
    await assert.rejects(updateDoc(control(owner), { enabled: false, sleep: true, updatedAt: serverTimestamp() }), denied);
    await assert.rejects(updateDoc(control(owner), { enabled: true, updatedAt: serverTimestamp() }), denied);
    await setDoc(control(owner), startSession('session-abcdefghijkl'));
    await admin.doc(`${path}/state/current`).update({ updatedAt: AdminTimestamp.fromMillis(Date.now() - 60_000) });
    const missions = [];
    const relayDb = new FirebaseClientDb(editor);
    const relay = new RemoteOffice({ db: relayDb, officeId: 'REPLACE_WITH_OFFICE_ID',
      engine: { snapshot: () => ({ cabins: [], approvals: [{ id: 'approval-1', cabinId: 'one', role: 'Coder', kind: 'shell', risk: 'high', title: 'Run npm test', detail: 'npm test' }] }),
        startMission: async (...args) => missions.push(args), decideApproval: (id, decision) => missions.push(['decide', id, decision]) },
      lock: async () => missions.push(['lock']),
      authorize: async () => true });
    await relay.publish();
    const published = (await getDoc(doc(editor, `${path}/state/current`))).data();
    assert.equal(published.pending[0].id, 'approval-1');
    assert.deepEqual(published.features, { lock: true, camera: false, cameraReady: false, telegram: 'off', telegramBot: '' });
    const commandBody = (extra = {}) => ({ uid: 'editor', email: 'editor@worldline.com', action: 'approve', targetId: 'approval-1',
      instanceId: relay.instanceId, status: 'queued', createdAt: serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 20_000), ...extra });
    await assert.rejects(setDoc(doc(collection(editor, `${path}/commands`)), commandBody({ action: 'shutdown' })), denied);
    await assert.rejects(setDoc(doc(collection(editor, `${path}/commands`)), commandBody({ uid: 'pending' })), denied);
    await assert.rejects(setDoc(doc(collection(editor, `${path}/commands`)), commandBody({ instanceId: 'old-laptop' })), denied);
    await assert.rejects(setDoc(doc(collection(stranger, `${path}/commands`)), commandBody()), denied);
    const command = doc(collection(editor, `${path}/commands`));
    await setDoc(command, commandBody());
    await assert.rejects(updateDoc(command, { status: 'done' }), denied);
    await relay.processCommand(relayDb.collection('agenverseRemote').doc('REPLACE_WITH_OFFICE_ID').collection('commands').doc(command.id));
    assert.equal((await getDoc(command)).data().status, 'done');
    assert.deepEqual(missions.at(-1), ['decide', 'approval-1', 'approve']);
    const lockCommand = doc(collection(editor, `${path}/commands`));
    await setDoc(lockCommand, commandBody({ action: 'lock', targetId: '' }));
    await relay.processCommand(relayDb.collection('agenverseRemote').doc('REPLACE_WITH_OFFICE_ID').collection('commands').doc(lockCommand.id));
    assert.equal((await getDoc(lockCommand)).data().status, 'done');
    assert.deepEqual(missions.at(-1), ['lock']);
    missions.length = 0;
    const live = { uid: 'REPLACE_WITH_OWNER_UID', email: 'admin@worldline.com', instanceId: relay.instanceId, sessionId: 'live-session-123456',
      offer: 'v=0', answer: '', status: 'requested', error: '', updatedAt: serverTimestamp() };
    await assert.rejects(setDoc(doc(editor, `${path}/camera/live`), { ...live, uid: 'editor', email: 'editor@worldline.com' }), denied);
    await assert.rejects(setDoc(doc(owner, `${path}/camera/live`), { ...live, offer: 'x'.repeat(20_001) }), denied);
    await setDoc(doc(owner, `${path}/camera/live`), live);
    await assert.rejects(getDoc(doc(editor, `${path}/camera/live`)), denied);
    await updateDoc(doc(owner, `${path}/camera/live`), { status: 'answered', answer: 'v=0', updatedAt: serverTimestamp() });
    const photo = { uid: 'REPLACE_WITH_OWNER_UID', email: 'admin@worldline.com', instanceId: relay.instanceId, requestId: 'photo-request-123456',
      image: '', status: 'requested', error: '', updatedAt: serverTimestamp() };
    await assert.rejects(setDoc(doc(editor, `${path}/camera/photo`), photo), denied);
    await setDoc(doc(owner, `${path}/camera/photo`), photo);
    await updateDoc(doc(owner, `${path}/camera/photo`), { status: 'ready', image: 'data:image/jpeg;base64,AAAA', updatedAt: serverTimestamp() });
    await updateDoc(doc(owner, `${path}/camera/photo`), { image: '', updatedAt: serverTimestamp() });
    const prompt = doc(collection(editor, `${path}/prompts`));
    await setDoc(prompt, { uid: 'editor', email: 'editor@worldline.com', instanceId: relay.instanceId,
      cabinId: 'one', prompt: 'hello', status: 'queued', createdAt: serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 20_000) });
    await relay.processPrompt(relayDb.collection('agenverseRemote').doc('REPLACE_WITH_OFFICE_ID').collection('prompts').doc(prompt.id));
    assert.equal(missions.length, 1);
    assert.equal((await getDoc(prompt)).data().status, 'started');
    await setDoc(doc(owner, `${path}/members/pending`), { email: 'pending@worldline.com', uid: 'pending', approved: true });
    const revokedPrompt = doc(collection(pending, `${path}/prompts`));
    await setDoc(revokedPrompt, { uid: 'pending', email: 'pending@worldline.com', instanceId: relay.instanceId,
      cabinId: 'one', prompt: 'do not run', status: 'queued', createdAt: serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 20_000) });
    await setDoc(doc(owner, `${path}/members/pending`), { email: 'pending@worldline.com', uid: 'pending', approved: false });
    await relay.processPrompt(relayDb.collection('agenverseRemote').doc('REPLACE_WITH_OFFICE_ID').collection('prompts').doc(revokedPrompt.id));
    assert.equal(missions.length, 1);
    assert.equal((await getDoc(doc(editor, revokedPrompt.path))).data().status, 'rejected');
    const share = await relay.createShare('https://office.example.test');
    const shareToken = new URL(share.url).hash.split('.')[1];
    assert.equal((await getDoc(doc(guest, `${path}/views/${shareToken}`))).exists(), true);
    await relay.stop();
    await setDoc(doc(owner, `${path}/members/editor`), { email: 'editor@worldline.com', uid: 'editor', approved: false });
    await assert.rejects(getDoc(doc(editor, `${path}/state/current`)), denied);
  } finally {
    await Promise.all(apps.map(deleteApp));
    await deleteAdminApp(adminApp);
  }
});
