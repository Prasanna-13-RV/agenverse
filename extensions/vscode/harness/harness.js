// Development harness: runs the real webview bundle in a plain browser, with a fake VS Code host and the colour
// variables of the Dark+ and Light+ themes. Open harness/index.html?theme=dark (or light). `npm run harness` takes screenshots.
(() => {
  const params = new URLSearchParams(location.search);
  const dark = params.get('theme') !== 'light';
  const themes = {
    dark: { 'editor-background': '#1e1e1e', foreground: '#cccccc', 'editor-foreground': '#d4d4d4', 'sideBar-background': '#252526', 'editorWidget-background': '#252526', descriptionForeground: '#9d9d9d', 'button-background': '#0e639c', 'button-foreground': '#ffffff', 'button-hoverBackground': '#1177bb', 'button-secondaryBackground': '#3a3d41', 'button-secondaryForeground': '#ffffff', 'button-secondaryHoverBackground': '#45494e', 'input-background': '#3c3c3c', 'input-foreground': '#cccccc', 'input-border': '#00000000', 'input-placeholderForeground': '#a6a6a6', focusBorder: '#007fd4', 'panel-border': '#80808059', 'textLink-foreground': '#3794ff', 'badge-background': '#4d4d4d', 'badge-foreground': '#ffffff', 'list-hoverBackground': '#2a2d2e', 'textCodeBlock-background': '#00000050', errorForeground: '#f48771', 'charts-green': '#89d185', 'charts-yellow': '#cca700', 'charts-red': '#f14c4c', 'charts-purple': '#b180d7', 'testing-iconPassed': '#73c991' },
    light: { 'editor-background': '#ffffff', foreground: '#616161', 'editor-foreground': '#000000', 'sideBar-background': '#f3f3f3', 'editorWidget-background': '#f3f3f3', descriptionForeground: '#717171', 'button-background': '#007acc', 'button-foreground': '#ffffff', 'button-hoverBackground': '#0062a3', 'button-secondaryBackground': '#5f6a79', 'button-secondaryForeground': '#ffffff', 'button-secondaryHoverBackground': '#4c5561', 'input-background': '#ffffff', 'input-foreground': '#616161', 'input-border': '#cecece', 'input-placeholderForeground': '#767676', focusBorder: '#0090f1', 'panel-border': '#80808059', 'textLink-foreground': '#006ab1', 'badge-background': '#c4c4c4', 'badge-foreground': '#333333', 'list-hoverBackground': '#e8e8e8', 'textCodeBlock-background': '#dcdcdc66', errorForeground: '#a1260d', 'charts-green': '#388a34', 'charts-yellow': '#bf8803', 'charts-red': '#e51400', 'charts-purple': '#652d90', 'testing-iconPassed': '#007100' },
  };
  const style = document.createElement('style');
  style.textContent = `:root{${Object.entries(themes[dark ? 'dark' : 'light']).map(([name, value]) => `--vscode-${name}:${value};`).join('')}--vscode-font-family:"Segoe UI",system-ui,sans-serif;--vscode-font-size:13px;}`;
  document.head.append(style);

  const now = Date.now();
  const iso = (ms) => new Date(now - ms).toISOString();
  const agent = (id, role, depth, parentId, state, activity, model = 'claude-sonnet-4.5', extra = {}) => ({ id, name: role, role, isChief: depth === 0, parentId, depth, state, activity, model, modelReason: 'Fits the task', task: `Work as ${role}`, toolCount: 7, tokens: { input: 12000, output: 1800 }, startedAt: iso(240000), endedAt: null, result: null, error: null, resumable: true, ...extra });
  const report = { status: 'completed', durationMs: 612000, agentCount: 3, agents: [], tokens: { input: 52000, output: 7400 }, tools: 31, approvals: 2, handoffs: 1, autoApprovals: 3, questions: 0, fileCount: 3, files: [], warnings: [], endedAt: iso(60000) };
  const summary = '## Outcome\nRefunds can now be requested, validated and listed; 3 files are ready for your review.\n\n## What was done\n- **Refund API developer** added `POST /refunds` with amount validation.\n- **Refund Database developer** added the `refunds` table migration.\n- **Refund UI developer** built the refund form.\n\n## Changes\n- `RefundController.kt`, `V12__refunds.sql`, `RefundForm.tsx`\n\n## How it was checked\n- A separate reviewer agent read the diff. Tests were not run.\n\n## Needs your attention\n- Run `./gradlew test` before applying.';
  const cabin = (id, name, color, index, extra) => ({ id, name, index, color, provider: 'copilot', chiefModel: null, maxCost: 'medium', mcpServers: [], workspace: { mode: 'local', path: 'C:\\work\\payments', paths: ['C:\\work\\payments'] }, autoMode: false, missionId: null, status: 'idle', request: null, summary: null, report: null, error: null, changes: 0, warnings: [], questions: 0, approvals: 0, agents: [agent(`${id}-chief`, 'Chief', 0, null, 'idle', null)], ...extra });
  const payments = cabin('cabin-a', 'Payments', '#5b91c9', 0, {
    missionId: 'm-run', status: 'running', request: 'Build the refund feature: API, database and UI', questions: 1, approvals: 1,
    agents: [
      agent('c0', 'Chief', 0, null, 'working', 'Waiting for the Refund feature lead'),
      agent('c1', 'Refund feature lead', 1, 'c0', 'working', 'Creating agent: Refund UI developer', 'claude-sonnet-4.5'),
      agent('c2', 'Refund API developer', 2, 'c1', 'waiting', 'Waiting for your answer', 'claude-haiku-4.5'),
      agent('c3', 'Refund Database developer', 2, 'c1', 'working', 'Using create · V12__refunds.sql', 'claude-haiku-4.5'),
      agent('c4', 'Refund UI developer', 2, 'c1', 'working', 'Using edit · RefundForm.tsx', 'claude-haiku-4.5'),
      agent('c5', 'Jira ticket analyst', 1, 'c0', 'done', null, 'claude-haiku-4.5', { result: 'PAY-88 asks for partial refunds up to the paid amount.', endedAt: iso(120000) }),
    ],
  });
  const mobile = cabin('cabin-b', 'Mobile', '#6e9b86', 1, {
    missionId: 'm-review', status: 'review', request: 'Add refunds screen to the Android app', changes: 3, summary, report,
    agents: [agent('d0', 'Chief', 0, null, 'done', null, 'claude-sonnet-4.5', { result: 'Done' }), agent('d1', 'Android UI developer', 1, 'd0', 'done', null, 'claude-sonnet-4.5', { result: 'Built RefundsScreen' })],
  });
  const platform = cabin('cabin-c', 'Platform', '#d58973', 2, {});
  const snapshot = {
    cabins: [payments, mobile, platform], sessionTasks: [],
    approvals: [{ id: 'ap1', missionId: 'm-run', cabinId: 'cabin-a', cabinName: 'Payments', agentId: 'c2', role: 'Refund API developer', kind: 'shell', risk: 'command', title: 'Run a command', detail: './gradlew :payments:test --tests RefundServiceTest', createdAt: iso(20000) }],
    questions: [{ id: 'q1', missionId: 'm-run', cabinId: 'cabin-a', cabinName: 'Payments', agentId: 'c2', role: 'Refund API developer', question: 'Should refunds be partial or full only?', choices: ['Partial up to the paid amount', 'Full only'], task: 'Build the refund API', createdAt: iso(40000) }],
    activity: [
      { n: 9, t: iso(2000), agentId: 'c4', role: 'Refund UI developer', kind: 'tool', text: 'Using edit · RefundForm.tsx', hasDetail: true, missionId: 'm-run', cabinId: 'cabin-a' },
      { n: 8, t: iso(9000), agentId: 'c3', role: 'Refund Database developer', kind: 'tool', text: 'Using create · V12__refunds.sql', hasDetail: false, missionId: 'm-run', cabinId: 'cabin-a' },
      { n: 7, t: iso(30000), agentId: 'c1', role: 'Refund feature lead', kind: 'agent', text: 'Created Refund UI developer using claude-haiku-4.5: Independent slice', hasDetail: true, missionId: 'm-run', cabinId: 'cabin-a' },
      { n: 6, t: iso(60000), agentId: 'c5', role: 'Jira ticket analyst', kind: 'coordination', text: 'Jira ticket analyst handed work to the Chief: Implement PAY-88', hasDetail: true, missionId: 'm-run', cabinId: 'cabin-a' },
    ],
  };
  const sessions = [
    { id: 's1', title: 'Fix unit tests', cwd: 'C:\\Users\\me\\axis', client: 'copilot-intellij', createdAt: iso(5e6), updatedAt: iso(300000), state: 'idle', pid: 1, lastActivity: 'Finished a turn' },
    { id: 's2', title: 'Refactor login', cwd: 'C:\\work\\web-portal', client: 'vscode-agent-host', createdAt: iso(4e6), updatedAt: iso(20000), state: 'working', pid: 2, lastActivity: 'Running powershell' },
  ];
  const state = params.get('mode') === 'offline'
    ? { connection: { phase: 'offline', message: 'AgenVerse is not running.', hint: 'Start it with npm start in the AgenVerse folder.' }, snapshot: null, sessions: [] }
    : { connection: { phase: 'connected', message: 'Connected to AgenVerse', url: 'http://127.0.0.1:4173' }, snapshot, sessions };
  const missions = [
    { id: 'm-run', cabinId: 'cabin-a', cabinName: 'Payments', request: payments.request, status: 'running', createdAt: iso(300000), endedAt: null, agentCount: 6, chiefModel: 'claude-sonnet-4.5', changes: 'none', pendingChanges: 0, summary: null, report: null, error: null, app: null },
    { id: 'm-review', cabinId: 'cabin-b', cabinName: 'Mobile', request: mobile.request, status: 'review', createdAt: iso(900000), endedAt: iso(60000), agentCount: 2, chiefModel: 'claude-sonnet-4.5', changes: 'pending', pendingChanges: 3, summary, report, error: null, app: null },
  ];
  const log = (id) => ({ id, cabinName: 'Payments', status: 'running', request: payments.request, agents: payments.agents.map((a) => ({ id: a.id, role: a.role, model: a.model, depth: a.depth })), log: [
    { n: 1, t: iso(300000), agentId: null, role: null, kind: 'mission', text: 'Mission started in Payments.', detail: payments.request },
    { n: 2, t: iso(280000), agentId: 'c0', role: 'Chief', kind: 'agent', text: 'Created Jira ticket analyst using claude-haiku-4.5: Simple lookup', detail: 'Task given:\nRead PAY-88' },
    { n: 3, t: iso(120000), agentId: 'c5', role: 'Jira ticket analyst', kind: 'coordination', text: 'Jira ticket analyst handed work to the Chief: Implement PAY-88', detail: 'Why it is outside Jira ticket analyst: I only read tickets' },
    { n: 4, t: iso(100000), agentId: 'c0', role: 'Chief', kind: 'agent', text: 'Created Refund feature lead using claude-sonnet-4.5: Large feature' },
    { n: 5, t: iso(30000), agentId: 'c1', role: 'Refund feature lead', kind: 'agent', text: 'Created Refund UI developer using claude-haiku-4.5: Independent slice' },
    { n: 6, t: iso(9000), agentId: 'c3', role: 'Refund Database developer', kind: 'tool', text: 'Using create · V12__refunds.sql' },
    { n: 7, t: iso(2000), agentId: 'c4', role: 'Refund UI developer', kind: 'tool', text: 'Using edit · RefundForm.tsx' },
  ] });
  const respond = (method, path) => {
    if (path.startsWith('/api/missions') && path.endsWith('/log')) return log(path.split('/')[3]);
    if (path === '/api/missions') return missions;
    if (path.startsWith('/api/external-sessions/')) return { recent: [{ t: iso(60000), kind: 'user', text: 'User: fix the failing tests' }, { t: iso(30000), kind: 'tool', text: 'Running powershell' }] };
    return {};
  };
  window.acquireVsCodeApi = () => ({
    getState: () => undefined, setState() {},
    postMessage(message) {
      const reply = (data) => setTimeout(() => window.postMessage(data, '*'), 5);
      if (message.type === 'ready') { reply({ type: 'state', state }); if (params.get('focus')) reply({ type: 'focus', cabinId: params.get('focus'), tab: params.get('tab') || undefined }); }
      else if (message.type === 'rpc') reply({ type: 'rpc-result', id: message.id, ok: true, data: respond(message.method, message.path) });
      else if (message.type === 'confirm') reply({ type: 'confirm-result', id: message.id, accepted: true });
      else console.log('command', message);
    },
  });
})();
