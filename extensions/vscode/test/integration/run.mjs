// End-to-end test: the real AgenVerse server plus the real VS Code, in an isolated profile.
//   npm run test:integration            (needs VS Code installed and `npm install` done at the AgenVerse root)
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runTests } from '@vscode/test-electron';

const here = fileURLToPath(new URL('.', import.meta.url));
const extensionRoot = resolve(here, '../..');
const repo = resolve(extensionRoot, '../..');
const base = await mkdtemp(join(tmpdir(), 'agenverse-vscode-it-'));
const data = join(base, 'data');
const project = join(base, 'project');
let server;

async function freePort() {
  const probe = createServer();
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}

try {
  if (!existsSync(join(extensionRoot, 'dist', 'extension.js')) || !existsSync(join(extensionRoot, 'media', 'webview', 'webview.js'))) throw new Error('Build first: npm run build');
  await mkdir(project, { recursive: true });
  await mkdir(data, { recursive: true });
  await writeFile(join(project, 'a.txt'), 'a original\n');
  await writeFile(join(project, 'b.txt'), 'b keep\n');

  // A finished task waiting for review: a real staged copy with one modified and one new file.
  const { createStage } = await import(pathToFileURL(join(repo, 'server', 'workspace-stage.mjs')).href);
  const stage = await createStage({ sources: [project], stageRoot: join(data, 'stages') });
  await writeFile(join(stage.root, 'a.txt'), 'a CHANGED\n');
  await writeFile(join(stage.root, 'c.txt'), 'c new\n');
  const now = new Date().toISOString();
  const cabin = { id: 'cabin-it', name: 'Review cabin', index: 0, color: '#5b91c9', provider: 'copilot', chiefModel: null, maxCost: 'high', mcpServers: [], skillIds: [], autoApproveReadOnlyMcp: false, autoMode: false, allowShell: false, chiefMode: 'delegate', workspace: { mode: 'local', path: project, paths: [project] } };
  await writeFile(join(data, 'cabins.json'), JSON.stringify({ version: 1, cabins: [cabin], skills: [], defaultChiefModel: null }));
  const chief = { id: 'm1aaaaaa-chief', role: 'Chief', parentId: null, depth: 0, model: 'sonnet', modelReason: null, task: 'Change the files', state: 'done', activity: null, startedAt: now, endedAt: now, result: 'Done', error: null, toolCount: 3, tokens: { input: 10, output: 5 } };
  const mission = {
    id: 'aaaaaaaa-1111-2222-3333-444444444444', cabinId: cabin.id, cabinName: cabin.name, request: 'Change a.txt and add c.txt', status: 'review', provider: 'copilot', chiefModel: 'sonnet', device: 'desktop',
    workspace: { mode: 'local', folder: project, folders: [project], gitlab: false, stageId: stage.id }, createdAt: now, updatedAt: now, endedAt: now, dismissed: false,
    agents: [chief], log: [], summary: '## Outcome\nChanged a.txt and added c.txt.', error: null, autoApprovals: 0, warnings: [], images: [],
    changes: { state: 'pending', count: 2, applied: [], conflicts: [], decidedAt: null },
  };
  await writeFile(join(data, 'cabin-missions.json'), JSON.stringify({ version: 1, missions: [mission] }));

  const port = await freePort();
  server = spawn(process.execPath, ['dev.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(port), AGENVERSE_AUTH_MODE: 'local', AGENVERSE_REMOTE_OFFICE_ID: '', AGENVERSE_TELEGRAM_BOT_TOKEN: '', AGENVERSE_DATA_DIR: data, AGENVERSE_ACTIVITY_DIR: join(base, 'activity') } });
  let output = '';
  server.stdout.on('data', (chunk) => { output += chunk; });
  server.stderr.on('data', (chunk) => { output += chunk; });
  for (let i = 0; i < 150 && !output.includes('local access code'); i += 1) await new Promise((done) => setTimeout(done, 200));
  if (!output.includes('local access code')) throw new Error(`AgenVerse did not start:\n${output}`);
  for (let i = 0; i < 50 && !existsSync(join(data, 'ide-connection.json')); i += 1) await new Promise((done) => setTimeout(done, 100));
  console.log(`AgenVerse is running on port ${port}; launching VS Code…`);

  const vscodeExecutablePath = process.env.VSCODE_PATH ?? ['C:/Program Files/Microsoft VS Code/Code.exe', `${process.env.LOCALAPPDATA}/Programs/Microsoft VS Code/Code.exe`].find((path) => existsSync(path));
  await runTests({
    ...(vscodeExecutablePath ? { vscodeExecutablePath } : { version: 'stable' }),
    extensionDevelopmentPath: extensionRoot,
    extensionTestsPath: join(here, 'suite.cjs'),
    launchArgs: [project, '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-telemetry', '--user-data-dir', join(base, 'profile'), '--extensions-dir', join(base, 'extensions')],
    extensionTestsEnv: { AGENVERSE_DATA_DIR: data, AGENVERSE_TEST_PROJECT: project },
  });
  console.log('Integration tests passed.');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  server?.kill();
  await new Promise((done) => setTimeout(done, 1000));
  await rm(base, { recursive: true, force: true }).catch(() => {});
}
