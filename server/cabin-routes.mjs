import { execFile } from 'node:child_process';
import { validateWorkspaceFolders } from './workspace-stage.mjs';
import { deviceTypeFromHeaders } from './device-type.mjs';

const IMAGE_BODY_LIMIT = 30 * 1024 * 1024; // up to 4 images of 5 MB, base64-encoded
const PICK_SCRIPT = [
  'Add-Type -AssemblyName System.Windows.Forms',
  '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }',
  '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
  "$dialog.Description = 'Choose the project folder for this cabin'",
  '$dialog.ShowNewFolderButton = $false',
  "if ($dialog.ShowDialog($owner) -eq 'OK') { [Console]::Out.Write($dialog.SelectedPath) }",
].join('; ');

function pickFolder() {
  if (process.platform !== 'win32') {
    const error = new Error('The folder picker is only available on Windows. Type the folder path instead.');
    error.status = 501;
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', PICK_SCRIPT], { timeout: 120_000, windowsHide: false, encoding: 'utf8' }, (error, stdout) => {
      if (error) {
        const failure = new Error('The folder picker could not be opened. Type the folder path instead.');
        failure.status = 500;
        reject(failure);
        return;
      }
      resolve(stdout.trim() || null);
    });
  });
}

// Returns true when the request was handled.
export async function handleCabinApi({ request, response, pathname, engine, cabinStore, getCatalog, discoverServers, externalSessions, sendJson, readJsonBody, stageRoot, forbiddenDirs }) {
  const method = request.method;
  const route = (pattern) => pathname.match(pattern);
  if (pathname === '/api/external-sessions' && method === 'GET') {
    sendJson(response, 200, { sessions: externalSessions ? await externalSessions.list() : [] });
    return true;
  }
  const external = route(/^\/api\/external-sessions\/([A-Za-z0-9-]+)$/);
  if (external && method === 'GET') {
    const found = externalSessions ? await externalSessions.get(external[1]) : null;
    if (!found) { sendJson(response, 404, { error: 'That session is not open any more.' }); return true; }
    sendJson(response, 200, found);
    return true;
  }
  // Continue an idle Android Studio / VS Code / CLI session from AgenVerse (forked, on a reviewed copy of its folder).
  const externalPrompt = route(/^\/api\/external-sessions\/([A-Za-z0-9-]+)\/prompt$/);
  if (externalPrompt && method === 'POST') {
    const body = await readJsonBody(request);
    const found = externalSessions ? await externalSessions.get(externalPrompt[1]) : null;
    if (!found) { sendJson(response, 404, { error: 'That session is not open any more.' }); return true; }
    sendJson(response, 202, await engine.promptExternalSession(found, body?.message, deviceTypeFromHeaders(request.headers)));
    return true;
  }
  const auto = route(/^\/api\/missions\/([a-f0-9-]+)\/auto$/);
  if (auto && method === 'POST') {
    const body = await readJsonBody(request);
    sendJson(response, 200, engine.setAutoMode(auto[1], body?.enabled));
    return true;
  }

  if (pathname === '/api/cabins/state' && method === 'GET') {
    sendJson(response, 200, engine.snapshot());
    return true;
  }
  if (pathname === '/api/cabins/stream' && method === 'GET') {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Content-Type-Options': 'nosniff',
    });
    const send = () => response.write(`data: ${JSON.stringify(engine.snapshot())}\n\n`);
    send();
    const unsubscribe = engine.onChange(send);
    const heartbeat = setInterval(() => response.write(': keep-alive\n\n'), 20_000);
    response.on('close', () => { clearInterval(heartbeat); unsubscribe(); });
    return true;
  }
  if (pathname === '/api/mcp/servers' && method === 'GET') {
    sendJson(response, 200, await discoverServers());
    return true;
  }
  if (pathname === '/api/copilot/models' && method === 'GET') {
    const catalog = await getCatalog(request.url.includes('refresh=1'));
    sendJson(response, 200, { connected: catalog.connected, message: catalog.message, models: catalog.models || [] });
    return true;
  }
  if (pathname === '/api/cabin-defaults' && method === 'GET') {
    sendJson(response, 200, { chiefModel: cabinStore.getDefaultChiefModel(), sessionCommands: cabinStore.getSessionCommands() });
    return true;
  }
  if (pathname === '/api/session-settings' && method === 'PUT') {
    const body = await readJsonBody(request);
    sendJson(response, 200, { sessionCommands: await cabinStore.setSessionCommands(body?.sessionCommands) });
    return true;
  }
  if (pathname === '/api/cabin-defaults' && method === 'PUT') {
    const body = await readJsonBody(request);
    if (body?.chiefModel !== null && typeof body?.chiefModel !== 'string') {
      sendJson(response, 400, { error: 'Choose a default Chief model or Sonnet.' });
      return true;
    }
    if (body.chiefModel !== null) {
      const catalog = await getCatalog();
      if (!catalog?.connected || !catalog.models?.some((model) => model.id === body.chiefModel)) {
        sendJson(response, 400, { error: 'Choose a model available to your Copilot account.' });
        return true;
      }
    }
    sendJson(response, 200, { chiefModel: await cabinStore.setDefaultChiefModel(body.chiefModel) });
    return true;
  }
  if (pathname === '/api/skills' && method === 'GET') {
    sendJson(response, 200, cabinStore.listSkills());
    return true;
  }
  if (pathname === '/api/skills' && method === 'POST') {
    sendJson(response, 201, await cabinStore.saveSkill(null, await readJsonBody(request, 150_000)));
    return true;
  }
  const skill = route(/^\/api\/skills\/(skill-[a-f0-9-]+)$/);
  if (skill && method === 'PUT') {
    sendJson(response, 200, await cabinStore.saveSkill(skill[1], await readJsonBody(request, 150_000)));
    return true;
  }
  if (skill && method === 'DELETE') {
    await cabinStore.removeSkill(skill[1]);
    sendJson(response, 200, { removed: skill[1] });
    return true;
  }
  if (pathname === '/api/cabins' && method === 'POST') {
    await readJsonBody(request);
    const created = await cabinStore.add();
    engine.refresh();
    sendJson(response, 201, created);
    return true;
  }
  const cabin = route(/^\/api\/cabins\/([A-Za-z0-9-]+)$/);
  if (cabin && method === 'PATCH') {
    const patch = await readJsonBody(request);
    const updated = await cabinStore.update(cabin[1], patch, async (next) => {
      if (next.workspace.mode === 'local') {
        next.workspace.paths = await validateWorkspaceFolders(next.workspace.paths || [next.workspace.path], { forbidden: forbiddenDirs });
        next.workspace.path = next.workspace.paths[0];
      }
      return next;
    });
    engine.refresh();
    sendJson(response, 200, updated);
    return true;
  }
  if (cabin && method === 'DELETE') {
    if (engine.isClearingCabin(cabin[1])) {
      sendJson(response, 409, { error: 'Wait until cabin memory has been cleared.' });
      return true;
    }
    const snapshot = engine.snapshot().cabins.find((entry) => entry.id === cabin[1]);
    if (snapshot && ['starting', 'running', 'review'].includes(snapshot.status)) {
      sendJson(response, 409, { error: 'Stop the mission and resolve its changes before removing this cabin.' });
      return true;
    }
    await cabinStore.remove(cabin[1]);
    engine.refresh();
    sendJson(response, 200, { removed: cabin[1] });
    return true;
  }
  const pick = route(/^\/api\/cabins\/([A-Za-z0-9-]+)\/workspace\/pick$/);
  if (pick && method === 'POST') {
    await readJsonBody(request);
    if (!cabinStore.get(pick[1])) { sendJson(response, 404, { error: 'Cabin not found.' }); return true; }
    const chosen = await pickFolder();
    if (!chosen) { sendJson(response, 200, { path: null }); return true; }
    sendJson(response, 200, { path: (await validateWorkspaceFolders([chosen], { forbidden: forbiddenDirs }))[0] });
    return true;
  }
  const memory = route(/^\/api\/cabins\/([A-Za-z0-9-]+)\/memory$/);
  if (memory && method === 'DELETE') {
    sendJson(response, 200, await engine.clearCabinMemory(memory[1]));
    return true;
  }
  const start = route(/^\/api\/cabins\/([A-Za-z0-9-]+)\/missions$/);
  if (start && method === 'POST') {
    const body = await readJsonBody(request, IMAGE_BODY_LIMIT);
    sendJson(response, 202, await engine.startMission(start[1], body?.request, body?.images, deviceTypeFromHeaders(request.headers)));
    return true;
  }
  const command = route(/^\/api\/cabins\/([A-Za-z0-9-]+)\/command$/);
  if (command && method === 'POST') {
    const body = await readJsonBody(request, IMAGE_BODY_LIMIT);
    sendJson(response, 202, await engine.commandCabin(command[1], body?.message, body?.images));
    return true;
  }
  if (pathname === '/api/missions' && method === 'GET') {
    sendJson(response, 200, engine.listMissions());
    return true;
  }
  if (pathname === '/api/task-history' && method === 'GET') {
    sendJson(response, 200, engine.listTaskHistory());
    return true;
  }
  const message = route(/^\/api\/missions\/([a-f0-9-]+)\/agents\/([A-Za-z0-9-]+)\/message$/);
  if (message && method === 'POST') {
    const body = await readJsonBody(request, IMAGE_BODY_LIMIT);
    sendJson(response, 202, await engine.sendMessage(message[1], message[2], body?.message, body?.images));
    return true;
  }
  const cont = route(/^\/api\/missions\/([a-f0-9-]+)\/agents\/([A-Za-z0-9-]+)\/continue$/);
  if (cont && method === 'POST') {
    const body = await readJsonBody(request, IMAGE_BODY_LIMIT);
    sendJson(response, 202, await engine.continueMission(cont[1], cont[2], body?.message, body?.images));
    return true;
  }
  const removeAgent = route(/^\/api\/missions\/([a-f0-9-]+)\/agents\/([A-Za-z0-9-]+)$/);
  if (removeAgent && method === 'DELETE') {
    sendJson(response, 200, await engine.removeAgent(removeAgent[1], removeAgent[2]));
    return true;
  }
  const changeFile = route(/^\/api\/missions\/([a-f0-9-]+)\/changes\/file$/);
  if (changeFile && method === 'GET') {
    sendJson(response, 200, await engine.getChangeFile(changeFile[1], new URL(request.url, 'http://local').searchParams.get('path')));
    return true;
  }
  const mission = route(/^\/api\/missions\/([a-f0-9-]+)(?:\/(stop|dismiss|changes|log))?$/);
  if (mission) {
    const [, id, action] = mission;
    if (!action && method === 'GET') { sendJson(response, 200, engine.getMission(id)); return true; }
    if (action === 'log' && method === 'GET') { sendJson(response, 200, engine.getLog(id)); return true; }
    if (action === 'stop' && method === 'POST') { await readJsonBody(request); sendJson(response, 202, await engine.stopMission(id)); return true; }
    if (action === 'dismiss' && method === 'POST') { await readJsonBody(request); sendJson(response, 200, engine.dismissMission(id)); return true; }
    if (action === 'changes' && method === 'GET') { sendJson(response, 200, await engine.getChanges(id)); return true; }
    if (action === 'changes' && method === 'POST') { sendJson(response, 200, await engine.decideChanges(id, await readJsonBody(request))); return true; }
  }
  const question = route(/^\/api\/cabin-questions\/([a-f0-9-]+)$/);
  if (question && method === 'POST') {
    sendJson(response, 200, engine.answerQuestion(question[1], await readJsonBody(request)));
    return true;
  }
  const approval = route(/^\/api\/cabin-approvals\/([A-Za-z0-9_-]+)$/);
  if (pathname === '/api/cabin-approvals' && method === 'POST') {
    const body = await readJsonBody(request);
    sendJson(response, 200, engine.decideAllApprovals(body?.decision, typeof body?.missionId === 'string' ? body.missionId : null));
    return true;
  }
  if (approval && method === 'POST') {
    const body = await readJsonBody(request);
    sendJson(response, 200, engine.decideApproval(approval[1], body?.decision));
    return true;
  }
  return false;
}
