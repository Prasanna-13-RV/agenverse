import { randomBytes } from 'node:crypto';

const CLAIM = 'agenverse';

export class FirebaseOfficeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FirebaseOfficeError';
  }
}

export function normalizeWorkEmail(value) {
  if (typeof value !== 'string') throw new FirebaseOfficeError('A Worldline email address is required.');
  const email = value.trim().toLowerCase();
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@worldline\.com$/.test(email) || email.length > 254) {
    throw new FirebaseOfficeError('A valid @worldline.com email address is required.');
  }
  return email;
}

export function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
    throw new FirebaseOfficeError('Passwords must contain between 12 and 128 characters.');
  }
}

export class FirebaseOfficeAuth {
  constructor({ auth, apiKey, adminUid, officeId, fetchFn = fetch }) {
    if (!auth || !apiKey || !adminUid || !/^[a-zA-Z0-9_-]{1,64}$/.test(officeId || '')) throw new Error('Firebase authentication requires an API key, administrator UID, and a valid office ID.');
    this.auth = auth;
    this.apiKey = apiKey;
    this.adminUid = adminUid;
    this.officeId = officeId;
    this.fetchFn = fetchFn;
    this.sessions = new Map();
    this.operation = Promise.resolve();
  }

  serialize(action) {
    const result = this.operation.then(action);
    this.operation = result.catch(() => {});
    return result;
  }

  async credentials(email, password) {
    const response = await this.fetchFn(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(this.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    if (!response.ok) {
      const body = await response.json();
      const code = body.error?.message;
      if (['INVALID_LOGIN_CREDENTIALS', 'INVALID_PASSWORD', 'EMAIL_NOT_FOUND', 'USER_DISABLED'].includes(code)) {
        throw new FirebaseOfficeError('Invalid email or password.');
      }
      console.error('Firebase sign-in failed:', code || `HTTP ${response.status}`);
      throw new Error('Firebase sign-in is unavailable. Try again later.');
    }
    const result = await response.json();
    const token = await this.auth.verifyIdToken(result.idToken, true);
    if (token.firebase?.sign_in_provider !== 'password') throw new FirebaseOfficeError('Password sign-in is required.');
    return token;
  }

  async profile(uid) {
    const user = await this.auth.getUser(uid);
    if (user.disabled) return null;
    let email;
    try { email = normalizeWorkEmail(user.email); } catch { return null; }
    if (uid === this.adminUid) return { uid, email, role: 'admin', mustChange: false, officeAccess: true };
    const policy = user.customClaims?.[CLAIM];
    if (!policy || policy.role !== 'user' || policy.active !== true || policy.email !== email) return null;
    return { uid, email, role: 'user', mustChange: policy.mustChange === true, officeAccess: policy.offices?.[this.officeId] === true };
  }

  async login(email, password) {
    return this.serialize(() => this.loginInternal(email, password));
  }

  async loginInternal(email, password) {
    const normalized = normalizeWorkEmail(email);
    const token = await this.credentials(normalized, password);
    const profile = await this.profile(token.uid);
    if (!profile || profile.email !== normalized) throw new FirebaseOfficeError('Access not approved. Contact the administrator.');
    const session = randomBytes(32).toString('base64url');
    this.sessions.set(session, { uid: token.uid, expires: Date.now() + 8 * 60 * 60 * 1000 });
    return { session, profile };
  }

  async session(request) {
    const cookie = (request.headers.cookie || '').split(';').map((part) => part.trim())
      .find((part) => part.startsWith('agenverse_session='));
    const key = cookie?.slice('agenverse_session='.length);
    const session = this.sessions.get(key);
    if (!session) return null;
    if (session.expires <= Date.now()) {
      this.sessions.delete(key);
      return null;
    }
    const profile = await this.profile(session.uid);
    if (!profile) this.sessions.delete(key);
    return profile;
  }

  clearSessions(uid) {
    for (const [key, session] of this.sessions) {
      if (session.uid === uid) this.sessions.delete(key);
    }
  }

  logout(request) {
    const cookie = (request.headers.cookie || '').split(';').map((part) => part.trim())
      .find((part) => part.startsWith('agenverse_session='));
    this.sessions.delete(cookie?.slice('agenverse_session='.length));
  }

  cookie(session) {
    return `agenverse_session=${session}; HttpOnly; SameSite=Strict; Path=/`;
  }

  async changePassword(profile, currentPassword, newPassword) {
    return this.serialize(() => this.changePasswordInternal(profile, currentPassword, newPassword));
  }

  async changePasswordInternal(profile, currentPassword, newPassword) {
    if (!profile.mustChange) throw new FirebaseOfficeError('A password change is not required.');
    validatePassword(newPassword);
    if (newPassword === currentPassword) throw new FirebaseOfficeError('Choose a different password from the temporary password.');
    const token = await this.credentials(profile.email, currentPassword);
    if (token.uid !== profile.uid) throw new FirebaseOfficeError('Invalid current password.');
    const user = await this.auth.getUser(profile.uid);
    const policy = user.customClaims?.[CLAIM];
    if (!policy?.active || !policy.mustChange) throw new FirebaseOfficeError('This password change is no longer available.');
    await this.auth.updateUser(profile.uid, { password: newPassword });
    await this.auth.revokeRefreshTokens(profile.uid);
    this.clearSessions(profile.uid);
    await this.auth.setCustomUserClaims(profile.uid, { ...user.customClaims, [CLAIM]: { ...policy, mustChange: false } });
  }

  async listUsers() {
    const users = [];
    let pageToken;
    do {
      const page = await this.auth.listUsers(1000, pageToken);
      for (const user of page.users) {
        const policy = user.customClaims?.[CLAIM];
        if (user.uid === this.adminUid) {
          users.push({ uid: user.uid, email: user.email, role: 'admin', active: !user.disabled, officeAccess: true });
        } else if (policy?.role === 'user') {
          users.push({ uid: user.uid, email: policy.email, role: 'user', active: policy.active === true && !user.disabled && policy.email === user.email?.toLowerCase(), officeAccess: policy.offices?.[this.officeId] === true, mustChange: policy.mustChange === true });
        }
      }
      pageToken = page.pageToken;
    } while (pageToken);
    return users;
  }

  async addUser(email, password) {
    const normalized = normalizeWorkEmail(email);
    validatePassword(password);
    const user = await this.auth.createUser({ email: normalized, password, disabled: true });
    try {
      await this.auth.setCustomUserClaims(user.uid, { [CLAIM]: { role: 'user', email: normalized, active: true, offices: {}, mustChange: true } });
      await this.auth.updateUser(user.uid, { disabled: false });
    } catch (error) {
      console.error('Unable to finish provisioning Firebase user:', error.message);
      try {
        await this.auth.updateUser(user.uid, { disabled: true });
      } catch (cleanupError) {
        console.error('Unable to disable incompletely provisioned user:', cleanupError.message);
        throw new FirebaseOfficeError('Provisioning failed and the account status could not be verified. Check it in Firebase immediately.');
      }
      throw new FirebaseOfficeError('The account could not be fully provisioned. It remains disabled; contact the administrator.');
    }
    return { uid: user.uid, email: normalized };
  }

  async updateUser(uid, action, password) {
    return this.serialize(() => this.updateUserInternal(uid, action, password));
  }

  async updateUserInternal(uid, action, password) {
    if (uid === this.adminUid) throw new FirebaseOfficeError('The bootstrap administrator cannot be changed here.');
    const user = await this.auth.getUser(uid);
    const policy = user.customClaims?.[CLAIM];
    if (policy?.role !== 'user') throw new FirebaseOfficeError('User is not managed by AgenVerse.');
    if (action === 'reset') {
      if (user.disabled || !policy.active) throw new FirebaseOfficeError('The account is suspended.');
      validatePassword(password);
      await this.auth.updateUser(uid, { disabled: true });
      this.clearSessions(uid);
      await this.auth.revokeRefreshTokens(uid);
      await this.auth.updateUser(uid, { password });
      await this.auth.setCustomUserClaims(uid, { ...user.customClaims, [CLAIM]: { ...policy, mustChange: true } });
      await this.auth.updateUser(uid, { disabled: false });
    } else if (action === 'suspend') {
      await this.auth.updateUser(uid, { disabled: true });
      this.clearSessions(uid);
      await this.auth.revokeRefreshTokens(uid);
      await this.auth.setCustomUserClaims(uid, { ...user.customClaims, [CLAIM]: { ...policy, active: false, offices: {} } });
    } else if (action === 'restore') {
      if (!user.disabled) throw new FirebaseOfficeError('The account is not suspended.');
      validatePassword(password);
      await this.auth.updateUser(uid, { password });
      await this.auth.revokeRefreshTokens(uid);
      this.clearSessions(uid);
      await this.auth.setCustomUserClaims(uid, { ...user.customClaims, [CLAIM]: { ...policy, active: true, offices: {}, mustChange: true } });
      await this.auth.updateUser(uid, { disabled: false });
    } else if (action === 'grant-office' || action === 'revoke-office') {
      if (user.disabled || !policy.active) throw new FirebaseOfficeError('The account is suspended.');
      const offices = { ...policy.offices, [this.officeId]: action === 'grant-office' };
      await this.auth.setCustomUserClaims(uid, { ...user.customClaims, [CLAIM]: { ...policy, offices } });
      if (action === 'revoke-office') this.clearSessions(uid);
    } else {
      throw new FirebaseOfficeError('Unsupported user action.');
    }
  }
}
