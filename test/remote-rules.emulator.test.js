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

    await setDoc(control(owner), { enabled: true, instanceId: 'laptop', sessionId: 'session-1234567890',
      graceMinutes: 2, startedAt: serverTimestamp(), heartbeatAt: serverTimestamp() });
    await updateDoc(control(owner), { heartbeatAt: serverTimestamp() });
    await updateDoc(control(owner), { enabled: false, heartbeatAt: serverTimestamp() });
    await assert.rejects(updateDoc(control(owner), { enabled: true, heartbeatAt: serverTimestamp() }), denied);
    await admin.doc(`${path}/control/session`).update({ enabled: true, heartbeatAt: AdminTimestamp.fromMillis(Date.now() - 180_000) });
    await assert.rejects(updateDoc(control(owner), { heartbeatAt: serverTimestamp() }), denied);
    await admin.doc(`${path}/state/current`).update({ updatedAt: AdminTimestamp.fromMillis(Date.now() - 60_000) });
    const missions = [];
    const relayDb = new FirebaseClientDb(editor);
    const relay = new RemoteOffice({ db: relayDb, officeId: 'REPLACE_WITH_OFFICE_ID',
      engine: { snapshot: () => ({ cabins: [] }), startMission: async (...args) => missions.push(args) },
      authorize: async () => true });
    await relay.publish();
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
