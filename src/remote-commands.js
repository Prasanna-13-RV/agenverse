import { collection, doc, onSnapshot, runTransaction, serverTimestamp, Timestamp } from 'firebase/firestore';

const LEASE_MS = 45_000;

export function stateRef(db, officeId) {
  return doc(db, 'agenverseRemote', officeId, 'state', 'current');
}

// Reads the live laptop instance inside a transaction; anything written for it is ignored after a laptop restart.
export async function onlineInstance(tx, db, officeId) {
  const data = (await tx.get(stateRef(db, officeId))).data();
  if (!data?.instanceId || !data.updatedAt || Date.now() - data.updatedAt.toMillis() >= LEASE_MS) {
    throw new Error('The laptop is offline.');
  }
  return data.instanceId;
}

// Waits for a document to reach one of the final states, then stops listening.
export function waitFor(ref, check, timeout, timeoutMessage) {
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    const finish = (action) => { clearTimeout(timer); unsubscribe(); action(); };
    const timer = setTimeout(() => finish(() => reject(new Error(timeoutMessage))), timeout);
    unsubscribe = onSnapshot(ref, (snapshot) => {
      const outcome = check(snapshot.data());
      if (outcome?.done) finish(() => resolve(outcome.value));
      else if (outcome?.error) finish(() => reject(new Error(outcome.error)));
    }, (failure) => finish(() => reject(failure)));
  });
}

// Sends lock/approve/reject/answer to the laptop and resolves once the laptop has carried it out.
export async function sendCommand({ db, officeId, user, action, targetId = '', text }) {
  const ref = doc(collection(db, 'agenverseRemote', officeId, 'commands'));
  await runTransaction(db, async (tx) => {
    const instanceId = await onlineInstance(tx, db, officeId);
    tx.set(ref, {
      uid: user.uid, email: user.email, action, targetId, ...(text ? { text } : {}), instanceId,
      status: 'queued', createdAt: serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 20_000),
    });
  });
  return waitFor(ref, (data) => {
    if (data?.status === 'done') return { done: true, value: data.error || '' }; // a note, e.g. files that conflicted
    if (data?.status === 'rejected') return { error: data.error || 'The laptop did not accept the request (it may have expired).' };
    return null;
  }, 30_000, 'The laptop did not confirm in time. Check it before retrying.');
}
