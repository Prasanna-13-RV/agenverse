import test from 'node:test';
import assert from 'node:assert/strict';
import { FirebaseOfficeAuth, normalizeWorkEmail } from '../server/firebase-auth.mjs';
import { spawnSync } from 'node:child_process';

function fixture() {
  const users = new Map([
    ['admin', { uid: 'admin', email: 'admin@worldline.com', password: 'admin-password-123', customClaims: {} }],
    ['intruder', { uid: 'intruder', email: 'other@worldline.com', password: 'intruder-password-123', customClaims: {} }],
  ]);
  let next = 0;
  const auth = {
    async getUser(uid) {
      if (!users.has(uid)) throw new Error('User not found');
      return structuredClone(users.get(uid));
    },
    async createUser(data) {
      if ([...users.values()].some((user) => user.email === data.email)) throw new Error('User already exists');
      const user = { uid: `user-${++next}`, ...data, customClaims: {} };
      users.set(user.uid, user);
      return structuredClone(user);
    },
    async updateUser(uid, data) { Object.assign(users.get(uid), data); },
    async setCustomUserClaims(uid, claims) { users.get(uid).customClaims = structuredClone(claims); },
    async revokeRefreshTokens() {},
    async verifyIdToken(idToken) { return { uid: idToken, firebase: { sign_in_provider: 'password' } }; },
    async listUsers() { return { users: [...users.values()].map((user) => structuredClone(user)) }; },
  };
  const fetchFn = async (url, options) => {
    const body = JSON.parse(options.body);
    const user = [...users.values()].find((item) => item.email === body.email && item.password === body.password && !item.disabled);
    return user
      ? { ok: true, async json() { return { idToken: user.uid }; } }
      : { ok: false, status: 400, async json() { return { error: { message: 'INVALID_LOGIN_CREDENTIALS' } }; } };
  };
  return { auth, users, service: new FirebaseOfficeAuth({ auth, apiKey: 'test-key', adminUid: 'admin', officeId: 'desk', fetchFn }) };
}

function request(session) {
  return { headers: { cookie: `agenverse_session=${session}` } };
}

test('Firebase mode fails closed when configuration is missing', () => {
  const result = spawnSync(process.execPath, ['server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, AGENVERSE_AUTH_MODE: 'firebase', AGENVERSE_FIREBASE_PROJECT_ID: '', AGENVERSE_FIREBASE_WEB_API_KEY: '', AGENVERSE_FIREBASE_ADMIN_UID: '', AGENVERSE_FIREBASE_OFFICE_ID: '' },
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Firebase project ID, web API key, administrator UID, and office ID are required/);
});

test('only approved Worldline users may sign in', async () => {
  const { service } = fixture();
  assert.equal(normalizeWorkEmail(' User@Worldline.com '), 'user@worldline.com');
  assert.throws(() => normalizeWorkEmail('user@worldline.com.example.org'), /worldline/i);
  assert.throws(() => normalizeWorkEmail('user@example.com'), /worldline/i);
  await assert.rejects(service.login('other@worldline.com', 'intruder-password-123'), /Contact the administrator/);
  const admin = await service.login('admin@worldline.com', 'admin-password-123');
  assert.equal(admin.profile.role, 'admin');
});

test('provisioned users must change their password and need explicit office access', async () => {
  const { service, auth } = fixture();
  const user = await service.addUser('new@worldline.com', 'temporary-password');
  const login = await service.login(user.email, 'temporary-password');
  assert.equal(login.profile.mustChange, true);
  assert.equal(login.profile.officeAccess, false);
  await assert.rejects(service.changePassword(login.profile, 'temporary-password', 'temporary-password'), /different password/);
  await service.changePassword(login.profile, 'temporary-password', 'new-password-1234');
  assert.equal(await service.session(request(login.session)), null);
  const changed = await service.login(user.email, 'new-password-1234');
  assert.equal(changed.profile.mustChange, false);
  assert.equal(changed.profile.officeAccess, false);
  await service.updateUser(user.uid, 'grant-office');
  assert.equal((await service.session(request(changed.session))).officeAccess, true);
  const otherOffice = new FirebaseOfficeAuth({ auth, apiKey: 'test-key', adminUid: 'admin', officeId: 'other' });
  assert.equal((await otherOffice.profile(user.uid)).officeAccess, false);
});

test('reset and suspension invalidate sessions and enforce a new password', async () => {
  const { service } = fixture();
  const user = await service.addUser('new@worldline.com', 'temporary-password');
  const initial = await service.login(user.email, 'temporary-password');
  await service.changePassword(initial.profile, 'temporary-password', 'new-password-1234');
  const active = await service.login(user.email, 'new-password-1234');
  await service.updateUser(user.uid, 'reset', 'another-temporary');
  assert.equal(await service.session(request(active.session)), null);
  await assert.rejects(service.login(user.email, 'new-password-1234'), /Invalid email or password/);
  const reset = await service.login(user.email, 'another-temporary');
  assert.equal(reset.profile.mustChange, true);
  await service.updateUser(user.uid, 'suspend');
  assert.equal(await service.session(request(reset.session)), null);
  await assert.rejects(service.login(user.email, 'another-temporary'), /Invalid email or password/);
  await service.updateUser(user.uid, 'restore', 'restored-temporary');
  const restored = await service.login(user.email, 'restored-temporary');
  assert.equal(restored.profile.mustChange, true);
  assert.equal(restored.profile.officeAccess, false);
  await assert.rejects(service.updateUser('admin', 'suspend'), /administrator cannot be changed/);
});

test('a failed password reset leaves the account disabled', async () => {
  const { service, auth, users } = fixture();
  const user = await service.addUser('new@worldline.com', 'temporary-password');
  const login = await service.login(user.email, 'temporary-password');
  const update = auth.updateUser;
  auth.updateUser = async (uid, values) => {
    if (values.password) throw new Error('Simulated Firebase failure');
    return update(uid, values);
  };
  await assert.rejects(service.updateUser(user.uid, 'reset', 'replacement-password'), /Simulated Firebase failure/);
  assert.equal(users.get(user.uid).disabled, true);
  assert.equal(await service.session(request(login.session)), null);
});

test('changing a Firebase email does not transfer an approved identity', async () => {
  const { service, users } = fixture();
  const user = await service.addUser('approved@worldline.com', 'temporary-password');
  const login = await service.login(user.email, 'temporary-password');
  users.get(user.uid).email = 'different@worldline.com';
  assert.equal(await service.session(request(login.session)), null);
  await assert.rejects(service.login('different@worldline.com', 'temporary-password'), /Contact the administrator/);
});
