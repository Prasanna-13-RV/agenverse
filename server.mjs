import { timingSafeEqual } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CopilotClient } from '@microsoft/copilot-sdk';
import { readJsonFile, writeJsonFile } from './server/json-store.mjs';
import { getAppDataDirectory, SecretStore } from './server/secret-store.mjs';
import { ActivityStore } from './server/activity-store.mjs';
import { LocalAuth } from './server/local-auth.mjs';
import { FirebaseOfficeError } from './server/firebase-auth.mjs';
import { isTransientFirebaseError, KeylessOfficeAuth } from './server/keyless-auth.mjs';
import { FirebaseClientDb } from './server/firebase-client-db.mjs';
import { CabinStore } from './server/cabin-store.mjs';
import { CabinEngine } from './server/cabin-engine.mjs';
import { handleCabinApi } from './server/cabin-routes.mjs';
import { createExternalSessions } from './server/external-sessions.mjs';
import { discoverMcpServers } from './server/mcp-discovery.mjs';
import { RemoteOffice } from './server/remote-office.mjs';
import { CameraBridge } from './server/camera-bridge.mjs';
import { windowsLock, windowsSleep } from './server/keep-awake.mjs';
import { TelegramBot } from './server/telegram-bot.mjs';
import { PushNotifier } from './server/push-notifier.mjs';
import { IDE_API_VERSION, IdeAccess } from './server/ide-access.mjs';
import { normalizeClaudeHook, PROVIDER_ADAPTERS } from './server/provider-adapters.mjs';
import {
  checkClaudeCli,
  checkCopilot,
  checkLibreChat,
  normalizeProviderConfig,
} from './server/provider-service.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const rootPath = resolve(root);
const distPath = resolve(root, 'dist');
const devMode = process.env.AGENVERSE_DEV === '1';
const appRoutePaths = new Set(['/', '/index.html', '/settings.html', '/agents.html', '/skills.html', '/help.html', '/login.html', '/admin.html']);
const host = '127.0.0.1';
// Docker sets AGENVERSE_BIND_HOST=0.0.0.0 inside the container; compose still publishes it only on the host's loopback,
// and requests must keep using http://127.0.0.1:<port> so the Host/Origin checks still apply.
const bindHost = process.env.AGENVERSE_BIND_HOST || host;
const port = Number(process.env.PORT || 4173);
const localAuth = new LocalAuth({ host, port });
const authMode = process.env.AGENVERSE_AUTH_MODE || 'local';
if (!['local', 'firebase'].includes(authMode)) throw new Error('AGENVERSE_AUTH_MODE must be local or firebase.');
let firebaseAuth = null;
if (authMode === 'firebase') {
  const projectId = process.env.AGENVERSE_FIREBASE_PROJECT_ID;
  const apiKey = process.env.AGENVERSE_FIREBASE_WEB_API_KEY;
  const adminUid = process.env.AGENVERSE_FIREBASE_ADMIN_UID;
  const officeId = process.env.AGENVERSE_FIREBASE_OFFICE_ID;
  if (!projectId || !apiKey || !adminUid || !officeId) throw new Error('Firebase project ID, web API key, administrator UID, and office ID are required. Set AGENVERSE_FIREBASE_PROJECT_ID, AGENVERSE_FIREBASE_WEB_API_KEY, AGENVERSE_FIREBASE_ADMIN_UID, and AGENVERSE_FIREBASE_OFFICE_ID in .env or the process environment.');
  firebaseAuth = new KeylessOfficeAuth({ projectId, apiKey, adminUid, officeId });
}
const secretStore = new SecretStore();
const providerChecks = { claude: null, copilot: null, librechat: null };
const activityStore = await ActivityStore.open(process.env.AGENVERSE_ACTIVITY_DIR
  ? { directory: resolve(process.env.AGENVERSE_ACTIVITY_DIR) } : {});

let catalogCache = null;
async function getCatalog(force = false) {
  if (!force && catalogCache && Date.now() - catalogCache.at < 5 * 60_000) return catalogCache.value;
  const value = await checkCopilot();
  providerChecks.copilot = { ...value, state: value.connected ? 'ready' : 'disconnected' };
  catalogCache = value.connected ? { at: Date.now(), value } : null;
  return value;
}

const ideAccess = await IdeAccess.open({ directory: getAppDataDirectory() });
const stageRoot = join(getAppDataDirectory(), 'stages');
const cabinStore = await CabinStore.open();
const cabinEngine = new CabinEngine({ cabinStore, createClient: (options) => new CopilotClient(options), getCatalog, stageRoot });
await cabinEngine.init();
let remoteOffice = null;
// Background alerts on installed phone apps (phones opt in from Settings). AGENVERSE_REMOTE_PUSH=0 turns it off.
let pushNotifier = null;
if (process.env.AGENVERSE_REMOTE_OFFICE_ID && process.env.AGENVERSE_REMOTE_PUSH !== '0') {
  try { pushNotifier = await PushNotifier.create({ engine: cabinEngine, subject: process.env.AGENVERSE_REMOTE_PUBLIC_URL }); }
  catch (error) { console.error('Phone push alerts could not start:', error.message); }
}
const cameraBridge = new CameraBridge({ enabled: process.env.AGENVERSE_REMOTE_CAMERA === '1' });
const laptopLock = process.platform === 'win32' && process.env.AGENVERSE_REMOTE_LOCK !== '0' ? windowsLock : null;
let telegramBot = null;
if (process.env.AGENVERSE_TELEGRAM_BOT_TOKEN) {
  try {
    telegramBot = new TelegramBot({
      token: process.env.AGENVERSE_TELEGRAM_BOT_TOKEN,
      chatId: process.env.AGENVERSE_TELEGRAM_CHAT_ID,
      storePath: join(getAppDataDirectory(), 'telegram.json'),
      onChange: () => remoteOffice?.schedule(),
      office: {
        snapshot: () => cabinEngine.snapshot(),
        onChange: (listener) => cabinEngine.onChange(listener),
        startPrompt: (cabinId, text) => cabinEngine.startMission(cabinId, text, [], 'mobile'),
        decide: (id, decision) => cabinEngine.decideApproval(id, decision),
        answer: (id, answer) => cabinEngine.answerQuestion(id, { answer }),
        lock: () => {
          if (!laptopLock) throw new Error('Locking is turned off on the laptop (AGENVERSE_REMOTE_LOCK=0) or not on Windows.');
          return laptopLock();
        },
        awake: () => {
          if (!remoteOffice) throw new Error('The phone relay is not connected. Sign in on the laptop first.');
          return remoteOffice.setKeepAwake(true);
        },
        off: async () => {
          if (remoteOffice?.keepAwakeOn()) return remoteOffice.setKeepAwake(false);
          if (process.env.AGENVERSE_REMOTE_KEEP_AWAKE !== '1') throw new Error('Remote sleep is turned off on the laptop. Set AGENVERSE_REMOTE_KEEP_AWAKE=1.');
          if (process.platform !== 'win32') throw new Error('Remote sleep is only supported on Windows.');
          // Give Telegram time to deliver the reply before Windows sleeps.
          setTimeout(() => { void windowsSleep().catch((error) => console.error('Telegram Off failed:', error.message)); }, 3_000);
        },
        photo: () => cameraBridge.photo({ viewer: 'Telegram' }),
        status: () => ({ relay: Boolean(remoteOffice), power: remoteOffice?.keepAwake?.status || 'normal' }),
      },
    });
    void telegramBot.launch();
  } catch (error) {
    console.error('Telegram bot could not start:', error.message);
    telegramBot = null;
  }
}
let remoteContext = null;
let relayStarting = null;
let relayTimer = null;
let relayRetryAt = 0;
async function stopRelay() {
  clearInterval(relayTimer);
  const office = remoteOffice;
  remoteOffice = null;
  remoteContext = null;
  await office?.stop();
}
async function startRelay(context) {
  const officeId = process.env.AGENVERSE_REMOTE_OFFICE_ID;
  if (!officeId || remoteOffice) return;
  if (!firebaseAuth || firebaseAuth.officeId !== officeId) throw new Error('Firebase and remote office IDs must match.');
  if (relayStarting) return relayStarting;
  relayStarting = (async () => {
    const office = new RemoteOffice({ db: new FirebaseClientDb(context.db), engine: cabinEngine, officeId,
      keepAwake: process.env.AGENVERSE_REMOTE_KEEP_AWAKE === '1',
      authorize: (uid, email) => firebaseAuth.authorized(context, uid, email),
      isOwner: async (uid, email) => uid === firebaseAuth.adminUid && firebaseAuth.authorized(context, uid, email),
      lock: laptopLock,
      externalSessions,
      camera: cameraBridge,
      telegram: telegramBot,
      review: process.env.AGENVERSE_REMOTE_REVIEW === '1',
      push: pushNotifier,
      onFailure: () => {
        if (remoteOffice === office) {
          clearInterval(relayTimer);
          remoteOffice = null;
          remoteContext = null;
        }
      } });
    await office.start();
    remoteOffice = office;
    remoteContext = context;
    let offline = false;
    relayTimer = setInterval(() => {
      void (async () => {
        if (context.expires <= Date.now() || !(await firebaseAuth.profile(context))?.officeAccess) {
          console.error('Remote office relay stopped because its signed-in user no longer has access.');
          context.profileCache = null;
          await stopRelay();
          return;
        }
        if (offline) console.log('Remote office relay is back online.');
        offline = false;
      })().catch((error) => {
        if (isTransientFirebaseError(error)) {
          // Keep the relay alive; Firestore reconnects on its own when the network returns.
          if (!offline) console.warn('Remote office relay lost its network connection; it will reconnect automatically.');
          offline = true;
          return;
        }
        console.error('Unable to verify relay authorization:', error.message);
        void stopRelay();
      });
    }, 60_000);
    console.log('Remote office relay connected using the signed-in Firebase account.');
  })();
  try { await relayStarting; } finally { relayStarting = null; }
}
const externalSessions = createExternalSessions({ exclude: () => cabinEngine.ownSessionIds() });
const forbiddenDirs = [stageRoot, getAppDataDirectory(), activityStore.directory, rootPath];
cabinEngine.forbiddenDirs = forbiddenDirs; // also applies to folders of sessions continued from other apps

const mimeTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.png', 'image/png'],
  ['.webmanifest', 'application/manifest+json'],
]);

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(value));
}

function sendAuthError(response, error) {
  if (error instanceof FirebaseOfficeError || error.status) {
    sendJson(response, error.status || 400, { error: error.message });
  } else if (['auth/email-already-exists', 'auth/email-already-in-use'].includes(error.code)) {
    sendJson(response, 409, { error: 'This email is already registered. Contact the administrator.' });
  } else if (['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found', 'auth/user-disabled'].includes(error.code)) {
    sendJson(response, 401, { error: 'Invalid email or password, or this account is disabled.' });
  } else {
    console.error('Firebase authentication operation failed:', error.message);
    sendJson(response, 503, { error: 'Authentication is unavailable. Check the server logs.' });
  }
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readJsonBody(request, maxBytes = 65_536) {
  const contentType = request.headers['content-type'] || '';
  if (!contentType.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'Expected application/json.');
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBytes) throw new HttpError(413, 'Request body is too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.');
  }
}

function isSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return parsed.hostname === host && Number(parsed.port || 80) === port && parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

async function handleApi(request, response, pathname) {
  if (!isSameOrigin(request)) {
    sendJson(response, 403, { error: 'Cross-origin requests are not allowed.' });
    return;
  }

  if (pathname === '/api/remote/share' && request.method === 'POST') {
    await readJsonBody(request);
    if (!remoteOffice) throw new HttpError(503, 'Enable the Firebase remote office relay before sharing.');
    sendJson(response, 200, await remoteOffice.createShare(process.env.AGENVERSE_REMOTE_PUBLIC_URL));
    return;
  }
  if (pathname === '/api/remote/share' && request.method === 'DELETE') {
    if (!remoteOffice) throw new HttpError(503, 'Enable the Firebase remote office relay before sharing.');
    await remoteOffice.revokeShare();
    sendJson(response, 200, { revoked: true });
    return;
  }

  if (pathname === '/api/remote/camera/stream' && request.method === 'GET') {
    cameraBridge.attach(response);
    return;
  }
  if (pathname === '/api/remote/camera/reply' && request.method === 'POST') {
    const body = await readJsonBody(request, 1_500_000);
    if (typeof body?.id !== 'string') throw new HttpError(400, 'Missing request ID.');
    sendJson(response, 200, { accepted: cameraBridge.reply(body.id, body) });
    return;
  }
  if (pathname === '/api/remote/camera/end' && request.method === 'POST') {
    await readJsonBody(request);
    sendJson(response, 200, { ended: cameraBridge.endLive(cameraBridge.live?.id) });
    return;
  }

  if (await handleCabinApi({
    request, response, pathname, engine: cabinEngine, cabinStore, getCatalog, discoverServers: discoverMcpServers, externalSessions,
    sendJson, readJsonBody, stageRoot, forbiddenDirs,
  })) return;

  if (pathname === '/api/providers' && request.method === 'GET') {
    const settings = await readJsonFile('settings.json', { libreChatEndpoint: '', libreChatAgentName: '' });
    sendJson(response, 200, {
      settings,
      credentials: { libreChatApiKeyConfigured: await secretStore.has('librechat-api-key') },
      verified: providerChecks,
      liveEvents: PROVIDER_ADAPTERS,
      execution: { copilot: true, claude: false, librechat: false },
    });
    return;
  }

  if (pathname === '/api/providers/settings' && request.method === 'PUT') {
    const body = await readJsonBody(request);
    let settings;
    try {
      settings = normalizeProviderConfig(body);
    } catch (error) {
      throw new HttpError(400, error.message);
    }
    if (typeof body.libreChatApiKey === 'string' && body.libreChatApiKey.length > 0) {
      await secretStore.set('librechat-api-key', body.libreChatApiKey);
    } else if (body.removeLibreChatApiKey === true) {
      await secretStore.delete('librechat-api-key');
    }
    await writeJsonFile('settings.json', settings);
    providerChecks.librechat = null;
    sendJson(response, 200, {
      settings,
      credentials: { libreChatApiKeyConfigured: await secretStore.has('librechat-api-key') },
    });
    return;
  }

  if (pathname === '/api/providers/test/claude' && request.method === 'POST') {
    await readJsonBody(request);
    providerChecks.claude = await checkClaudeCli();
    sendJson(response, 200, providerChecks.claude);
    return;
  }

  if (pathname === '/api/providers/test/copilot' && request.method === 'POST') {
    await readJsonBody(request);
    sendJson(response, 200, await getCatalog(true));
    return;
  }

  if (pathname === '/api/providers/test/librechat' && request.method === 'POST') {
    await readJsonBody(request);
    const settings = await readJsonFile('settings.json', { libreChatEndpoint: '', libreChatAgentName: '' });
    const apiKey = await secretStore.get('librechat-api-key');
    providerChecks.librechat = {
      ...await checkLibreChat({
        endpoint: settings.libreChatEndpoint,
        agentName: settings.libreChatAgentName,
        apiKey,
      }),
      agentName: settings.libreChatAgentName,
    };
    sendJson(response, 200, providerChecks.librechat);
    return;
  }

  if (pathname === '/api/providers/hooks/claude' && request.method === 'POST') {
    const supplied = request.headers['x-agenverse-hook-token'];
    const expected = await activityStore.getClaudeHookToken();
    const suppliedBytes = typeof supplied === 'string' ? Buffer.from(supplied) : Buffer.alloc(0);
    const expectedBytes = Buffer.from(expected);
    if (suppliedBytes.length !== expectedBytes.length || !timingSafeEqual(suppliedBytes, expectedBytes)) {
      throw new HttpError(401, 'Claude hook authentication failed.');
    }
    const payload = await readJsonBody(request);
    const event = normalizeClaudeHook(payload, { workspaceRoot: rootPath });
    if (!event) {
      sendJson(response, 202, { accepted: false, reason: 'Unsupported Claude Code hook event.' });
      return;
    }
    await activityStore.ingest(event);
    sendJson(response, 202, { accepted: true });
    return;
  }

  sendJson(response, 404, { error: 'API route not found.' });
}

function sendEventStream(request, response, sessionId = null) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  response.write(`event: status\ndata: ${JSON.stringify(activityStore.getStatus())}\n\n`);
  for (const event of activityStore.getEvents({ sessionId, limit: 50 }).reverse()) {
    response.write(`id: ${event.id}\nevent: activity.event\ndata: ${JSON.stringify(event)}\n\n`);
  }
  const unsubscribe = activityStore.subscribe((message) => {
    try {
      response.write(`event: ${message.type}\ndata: ${JSON.stringify(message.event || message.approval || activityStore.getStatus())}\n\n`);
    } catch (error) {
      console.error('Unable to deliver AgenVerse live update:', error.message);
    }
  });
  const heartbeat = setInterval(() => {
    if (!response.destroyed) response.write(': keep-alive\n\n');
  }, 20_000);
  response.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
}

function resolveRequest(pathname) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  if (decodedPath.includes('\0') || decodedPath.includes('\\')) return null;

  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.slice(1);
  if (appRoutePaths.has(`/${relativePath}`)) return resolve(distPath, 'index.html');
  if (relativePath === 'app.css') return resolve(rootPath, relativePath);
  // Public, non-secret files the browser asks for before sign-in: the app manifest, icons and the editor extension download.
  if (relativePath === 'manifest.webmanifest' || relativePath === 'downloads/agenverse.vsix' || relativePath.startsWith('icons/')) {
    const file = resolve(distPath, relativePath);
    return file.startsWith(`${distPath}${sep}`) ? file : null;
  }
  if (!relativePath.startsWith('assets/') || !extname(relativePath)) return null;
  const file = resolve(distPath, relativePath);
  return file.startsWith(`${distPath}${sep}`) ? file : null;
}

let vite = null;
const openStreams = new Set();
const server = createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    console.error('AgenVerse request failed:', error.message);
    if (!response.headersSent) sendJson(response, 500, { error: 'The request could not be completed.' });
    else response.destroy();
  });
});

async function handleRequest(request, response) {
  const url = new URL(request.url || '/', `http://${host}`);
  const pathname = url.pathname;
  if (!localAuth.validHost(request) || (request.headers.origin && !localAuth.sameOrigin(request))) {
    sendJson(response, 403, { error: 'Invalid local host or origin.' });
    return;
  }
  if (pathname === '/api/auth/config' && request.method === 'GET') {
    sendJson(response, 200, { mode: authMode });
    return;
  }
  if (pathname === '/api/auth/login' && request.method === 'POST') {
    if (!localAuth.sameOrigin(request)) {
      sendJson(response, 403, { error: 'A same-origin browser request is required.' });
      return;
    }
    try {
      const body = await readJsonBody(request);
      if (firebaseAuth) {
        const { session, profile } = await firebaseAuth.login(body?.email, body?.password);
        const context = firebaseAuth.sessions.get(session);
        try {
          if (profile.officeAccess) await startRelay(context);
        } catch (error) {
          await firebaseAuth.logout({ headers: { cookie: `agenverse_session=${session}` } });
          console.error('Remote office relay failed to start:', error.message);
          throw new FirebaseOfficeError('Unable to start the remote office relay. Check the Firestore rules, office ID, and laptop log.');
        }
        response.setHeader('Set-Cookie', firebaseAuth.cookie(session));
        sendJson(response, 200, { authenticated: true, profile });
      } else {
        const session = localAuth.createSession(body?.code);
        if (!session) {
          sendJson(response, 401, { error: 'Incorrect access code.' });
          return;
        }
        response.setHeader('Set-Cookie', localAuth.cookie(session));
        sendJson(response, 200, { authenticated: true });
      }
    } catch (error) {
      sendAuthError(response, error);
    }
    return;
  }
  if (pathname === '/api/auth/register' && request.method === 'POST') {
    if (!firebaseAuth || !localAuth.sameOrigin(request)) { sendJson(response, 403, { error: 'Registration is unavailable.' }); return; }
    try {
      const body = await readJsonBody(request);
      await firebaseAuth.register(body?.email, body?.password);
      sendJson(response, 201, { registered: true });
    } catch (error) { sendAuthError(response, error); }
    return;
  }
  const hook = pathname === '/api/providers/hooks/claude' && request.method === 'POST';
  const publicFile = ['GET', 'HEAD'].includes(request.method)
    ? pathname === '/login.html' || pathname === '/app.css' || pathname === '/favicon.ico'
      || pathname === '/manifest.webmanifest' || pathname === '/downloads/agenverse.vsix' || pathname.startsWith('/icons/')
      || pathname.startsWith('/assets/')
      || (devMode && (pathname.startsWith('/src/') || pathname.startsWith('/@') || pathname.startsWith('/node_modules/')))
    : false;
  // Editor extensions (VS Code, ...) authenticate with the token in the data folder instead of a browser session.
  const ideRequest = ideAccess.authorizes(request);
  if (request.headers.authorization && !ideRequest) { sendJson(response, 401, { error: 'The editor access token was not accepted. Restart the extension so it reads the current token.' }); return; }
  if (ideRequest && !ideAccess.allows(pathname, request.method)) { sendJson(response, 403, { error: 'Editor access covers tasks, cabins and reviews only.' }); return; }
  const context = ideRequest ? null : firebaseAuth?.contextFor(request);
  if (context && context === remoteContext && context.expires <= Date.now()) await stopRelay();
  const profile = firebaseAuth && !hook && !publicFile && !ideRequest ? await firebaseAuth.session(request) : null;
  const authenticated = ideRequest || (firebaseAuth ? Boolean(profile) : localAuth.hasSession(request));
  if (profile?.officeAccess && context && !remoteOffice && !relayStarting && Date.now() >= relayRetryAt) {
    // Bring the phone relay back after a listener failure without requiring a fresh desktop sign-in.
    relayRetryAt = Date.now() + 30_000;
    void startRelay(context).catch((error) => console.error('Remote office relay failed to restart:', error.message));
  }
  if (!hook && !publicFile && !authenticated) {
    if (request.method === 'GET' && appRoutePaths.has(pathname)) {
      response.writeHead(303, { Location: '/login.html', 'Cache-Control': 'no-store' }).end();
    } else sendJson(response, 401, { error: 'Sign in to the local AgenVerse session.' });
    return;
  }
  if (!hook && !ideRequest && !['GET', 'HEAD'].includes(request.method) && !localAuth.sameOrigin(request)) {
    sendJson(response, 403, { error: 'A same-origin browser request is required.' });
    return;
  }
  if (firebaseAuth && profile) {
    if (pathname === '/api/auth/session' && request.method === 'GET') {
      sendJson(response, 200, { profile });
      return;
    }
    if (pathname === '/api/auth/logout' && request.method === 'POST') {
      if (firebaseAuth.contextFor(request) === remoteContext) await stopRelay();
      await firebaseAuth.logout(request);
      for (const stream of openStreams) stream.end();
      response.setHeader('Set-Cookie', 'agenverse_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      sendJson(response, 200, { authenticated: false });
      return;
    }
    if (pathname === '/api/auth/change-password' && request.method === 'POST') {
      sendAuthError(response, new FirebaseOfficeError('Use Firebase password reset to change your password.'));
      return;
    }
    if (profile.mustChange || (!profile.officeAccess && profile.role !== 'admin')) {
      sendJson(response, 403, { error: profile.mustChange ? 'Change your temporary password first.' : 'This office has not been authorized for your account. Contact the administrator.' });
      return;
    }
    if (pathname.startsWith('/api/admin/')) {
      if (profile.role !== 'admin') {
        sendJson(response, 403, { error: 'Administrator access is required.' });
        return;
      }
      try {
        if (pathname === '/api/admin/users' && request.method === 'GET') {
          sendJson(response, 200, { users: await firebaseAuth.listUsers(request) });
        } else if (pathname === '/api/admin/users' && request.method === 'POST') {
          const body = await readJsonBody(request);
          await firebaseAuth.updateUser(request, body?.email, true);
          sendJson(response, 201, { approved: true });
        } else if (pathname === '/api/admin/users/action' && request.method === 'POST') {
          const body = await readJsonBody(request);
          if (!['grant-office', 'revoke-office'].includes(body?.action)) throw new FirebaseOfficeError('Unsupported user action.');
          await firebaseAuth.updateUser(request, body?.uid, body.action === 'grant-office');
          for (const stream of openStreams) stream.end();
          sendJson(response, 200, { updated: true });
        } else {
          sendJson(response, 404, { error: 'Unknown administrator action.' });
        }
      } catch (error) {
        sendAuthError(response, error);
      }
      return;
    }
    if (pathname === '/admin.html' && profile.role !== 'admin') {
      sendJson(response, 403, { error: 'Administrator access is required.' });
      return;
    }
  }
  if (pathname === '/events' || pathname === '/api/cabins/stream') {
    openStreams.add(response);
    const timer = firebaseAuth && !ideRequest ? setTimeout(() => response.end(), 60_000) : null;
    response.on('close', () => { openStreams.delete(response); clearTimeout(timer); });
  }
  if (pathname === '/api/ide/hello' && request.method === 'GET') {
    sendJson(response, 200, { app: 'agenverse', apiVersion: IDE_API_VERSION, authMode, relay: Boolean(remoteOffice), sessionCommands: cabinStore.getSessionCommands() });
    return;
  }
  if (pathname === '/api/remote/camera/stream') {
    // Closed on logout like other streams, but not recycled every minute so a live view is not cut off.
    openStreams.add(response);
    response.on('close', () => openStreams.delete(response));
  }
  if (request.method === 'GET' && ['/status.json', '/api/status.json'].includes(pathname)) {
    sendJson(response, 200, activityStore.getStatus());
    return;
  }
  if (request.method === 'GET' && pathname === '/events') {
    if (url.searchParams.get('stream') === '1' || request.headers.accept?.includes('text/event-stream')) {
      sendEventStream(request, response, url.searchParams.get('sessionId'));
    } else {
      const limit = Number(url.searchParams.get('limit') || 50);
      sendJson(response, 200, activityStore.getEvents({
        sessionId: url.searchParams.get('sessionId'),
        limit: Number.isInteger(limit) ? limit : 50,
      }));
    }
    return;
  }
  if (request.method === 'GET' && pathname === '/agents') {
    sendJson(response, 200, cabinEngine.snapshot().cabins.flatMap((cabin) => cabin.agents.map((agent) => ({ ...agent, cabinId: cabin.id, cabin: cabin.name }))));
    return;
  }
  if (request.method === 'GET' && pathname === '/tasks') {
    sendJson(response, 200, cabinEngine.listMissions());
    return;
  }
  if (request.method === 'GET' && pathname === '/sessions') {
    sendJson(response, 200, activityStore.getSessions());
    return;
  }
  if (pathname.startsWith('/api/')) {
    handleApi(request, response, pathname).catch((error) => {
      if (error.status) {
        sendJson(response, error.status, { error: error.message });
        return;
      }
      console.error('AgenVerse API request failed:', error.message);
      sendJson(response, 500, { error: 'The request could not be completed.' });
    });
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end('Method not allowed');
    return;
  }

  if (devMode && vite) {
    if (appRoutePaths.has(pathname)) request.url = `/index.html${url.search}`;
    vite.middlewares(request, response, (error) => {
      if (!error) return;
      console.error('Vite development middleware failed:', error.message);
      if (!response.headersSent) sendJson(response, 500, { error: 'The development app could not be served.' });
    });
    return;
  }

  const file = resolveRequest(pathname);
  if (!file) {
    response.writeHead(400).end('Invalid path');
    return;
  }

  let stats;
  try {
    stats = statSync(file);
  } catch {
    response.writeHead(404).end('Not found');
    return;
  }
  if (!stats.isFile()) {
    response.writeHead(404).end('Not found');
    return;
  }

  response.writeHead(200, {
    'Content-Length': stats.size,
    'Content-Type': mimeTypes.get(extname(file).toLowerCase()) || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache',
  });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  createReadStream(file).pipe(response);
}

if (devMode) {
  const { createServer: createViteServer } = await import('vite');
  vite = await createViteServer({
    configFile: resolve(rootPath, 'vite.config.js'),
    server: { middlewareMode: true, hmr: { server } },
    appType: 'spa',
  });
}

server.listen(port, bindHost, () => {
  console.log(`AgenVerse Office running at http://${host}:${port}`);
  void ideAccess.announce({ url: `http://${host}:${port}`, authMode }).catch((error) => console.error('Editor connection file could not be written:', error.message));
  if (authMode === 'local') console.log(`AgenVerse local access code (keep private): ${localAuth.loginCode}`);
  else console.log('Firebase authentication is enabled for this local server.');
});

server.on('error', (error) => {
  console.error('Unable to start AgenVerse Office server:', error.message);
  process.exitCode = 1;
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    void (async () => {
      await stopRelay();
      await ideAccess.withdraw();
      await telegramBot?.notify('🔌 AgenVerse stopped on the laptop.');
      await Promise.all([cabinEngine.shutdown(), vite?.close(), telegramBot?.stop()]);
    })().finally(() => process.exit(0));
  });
}
