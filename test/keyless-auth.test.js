import assert from 'node:assert/strict';
import test from 'node:test';
import { FirebaseOfficeError } from '../server/firebase-auth.mjs';
import { isTransientFirebaseError, KeylessOfficeAuth } from '../server/keyless-auth.mjs';

function setup(profiles) {
  const auth = new KeylessOfficeAuth({ projectId: 'demo', apiKey: 'key', adminUid: 'admin', officeId: 'office' });
  const context = { expires: Date.now() + 60_000 };
  auth.sessions.set('s1', context);
  let calls = 0;
  auth.profile = async () => {
    const next = profiles[Math.min(calls++, profiles.length - 1)];
    if (next instanceof Error) throw next;
    return next;
  };
  const request = { headers: { cookie: 'agenverse_session=s1' } };
  return { auth, context, request, calls: () => calls };
}

test('network failures are transient but access errors are not', () => {
  assert.equal(isTransientFirebaseError(Object.assign(new Error('x'), { code: 'auth/network-request-failed' })), true);
  assert.equal(isTransientFirebaseError(new Error('14 UNAVAILABLE: connect ENETUNREACH 1.2.3.4:443')), true);
  assert.equal(isTransientFirebaseError(Object.assign(new Error('denied'), { code: 'permission-denied' })), false);
  assert.equal(isTransientFirebaseError(new FirebaseOfficeError('network record mismatch')), false);
});

test('approved sessions are cached and survive a temporary network outage', async () => {
  const approved = { uid: 'u', officeAccess: true };
  const offline = Object.assign(new Error('offline'), { code: 'unavailable' });
  const { auth, context, request, calls } = setup([approved, offline]);
  assert.deepEqual(await auth.session(request), approved);
  assert.deepEqual(await auth.session(request), approved);
  assert.equal(calls(), 1);
  context.profileCache.at -= 60_000;
  assert.deepEqual(await auth.session(request), approved);
  assert.equal(calls(), 2);
});

test('unapproved sessions are rechecked and definite failures are not masked', async () => {
  const pending = { uid: 'u', officeAccess: false };
  const { auth, request, calls } = setup([pending, { uid: 'u', officeAccess: true }]);
  assert.equal((await auth.session(request)).officeAccess, false);
  assert.equal((await auth.session(request)).officeAccess, true);
  assert.equal(calls(), 2);

  const denied = setup([{ uid: 'u', officeAccess: true }, Object.assign(new Error('denied'), { code: 'permission-denied' })]);
  await denied.auth.session(denied.request);
  denied.context.profileCache.at -= 60_000;
  await assert.rejects(denied.auth.session(denied.request), /denied/);
});
