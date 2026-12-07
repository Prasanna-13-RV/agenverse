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
import { CabinStore } from './server/cabin-store.mjs';
import { CabinEngine } from './server/cabin-engine.mjs';
import { handleCabinApi } from './server/cabin-routes.mjs';
import { createExternalSessions } from './server/external-sessions.mjs';
import { discoverMcpServers } from './server/mcp-discovery.mjs';
import { normalizeClaudeHook, PROVIDER_ADAPTERS } from './server/provider-adapters.mjs';
import {
  checkClaudeCli,
  checkCopilot,
  checkLibreChat,
  normalizeProviderConfig,
} from './server/provider-service.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const rootPath = resolve(root);
const threePath = resolve(root, 'node_modules', 'three');
const host = '127.0.0.1';
const port = Number(process.env.PORT || 4173);
const localAuth = new LocalAuth({ host, port });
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

const stageRoot = join(getAppDataDirectory(), 'stages');
const cabinStore = await CabinStore.open();
const cabinEngine = new CabinEngine({ cabinStore, createClient: (options) => new CopilotClient(options), getCatalog, stageRoot });
await cabinEngine.init();
const externalSessions = createExternalSessions({ exclude: () => cabinEngine.ownSessionIds() });
const forbiddenDirs = [stageRoot, getAppDataDirectory(), activityStore.directory, rootPath];

const mimeTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
]);

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(value));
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
  if (decodedPath.startsWith('/vendor/three/')) {
    const relativePath = decodedPath.slice('/vendor/three/'.length);
    if (!relativePath.endsWith('.js') || !(relativePath.startsWith('build/') || relativePath.startsWith('examples/jsm/'))) return null;
    const file = resolve(threePath, relativePath);
    return file.startsWith(`${threePath}${sep}`) ? file : null;
  }

  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.slice(1);
  const pages = new Set(['index.html', 'settings.html', 'agents.html', 'skills.html', 'help.html', 'login.html', 'app.css']);
  if (!pages.has(relativePath) && !(relativePath.startsWith('src/') && extname(relativePath) === '.js')) return null;
  const file = resolve(rootPath, relativePath);
  return file === rootPath || file.startsWith(`${rootPath}${sep}`) ? file : null;
}

const server = createServer((request, response) => {
  const url = new URL(request.url || '/', `http://${host}`);
  const pathname = url.pathname;
  if (!localAuth.validHost(request) || (request.headers.origin && !localAuth.sameOrigin(request))) {
    sendJson(response, 403, { error: 'Invalid local host or origin.' });
    return;
  }
  if (pathname === '/api/auth/login' && request.method === 'POST') {
    if (!localAuth.sameOrigin(request)) {
      sendJson(response, 403, { error: 'A same-origin browser request is required.' });
      return;
    }
    readJsonBody(request).then((body) => {
      const session = localAuth.createSession(body?.code);
      if (!session) {
        sendJson(response, 401, { error: 'Incorrect access code.' });
        return;
      }
      response.setHeader('Set-Cookie', localAuth.cookie(session));
      sendJson(response, 200, { authenticated: true });
    }).catch((error) => sendJson(response, error.status || 400, { error: error.message }));
    return;
  }
  const hook = pathname === '/api/providers/hooks/claude' && request.method === 'POST';
  const publicFile = request.method === 'GET' || request.method === 'HEAD'
    ? pathname === '/login.html' || pathname === '/src/login.js' || pathname === '/app.css' || pathname === '/favicon.ico'
    : false;
  if (!hook && !publicFile && !localAuth.hasSession(request)) {
    if (request.method === 'GET' && ['/', '/index.html', '/settings.html', '/agents.html', '/skills.html', '/help.html'].includes(pathname)) {
      response.writeHead(303, { Location: '/login.html', 'Cache-Control': 'no-store' }).end();
    } else sendJson(response, 401, { error: 'Sign in to the local AgenVerse session.' });
    return;
  }
  if (!hook && !['GET', 'HEAD'].includes(request.method) && !localAuth.sameOrigin(request)) {
    sendJson(response, 403, { error: 'A same-origin browser request is required.' });
    return;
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
});

server.listen(port, host, () => {
  console.log(`AgenVerse Office running at http://${host}:${port}`);
  console.log(`AgenVerse local access code (keep private): ${localAuth.loginCode}`);
});

server.on('error', (error) => {
  console.error('Unable to start AgenVerse Office server:', error.message);
  process.exitCode = 1;
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    void cabinEngine.shutdown().finally(() => process.exit(0));
  });
}
