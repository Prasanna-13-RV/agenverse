// Copilot sessions that other apps (Android Studio, VS Code, the Copilot CLI) keep open on this laptop.
// Each open session gets its own cabin, named after its project folder.
export const APPS = [
  { key: 'jetbrains', name: 'Android Studio', color: '#7cb36b', match: (client) => /intellij|jetbrains|android/i.test(client) },
  { key: 'vscode', name: 'VS Code', color: '#4a90d9', match: (client) => /vscode/i.test(client) },
  { key: 'cli', name: 'Copilot CLI', color: '#b8b2a6', match: (client) => /cli/i.test(client) },
  { key: 'other', name: 'Copilot app', color: '#b08ad0', match: () => true },
];
export const SESSION_CABIN_BASE = 8; // plots 0-7 are AgenVerse cabins
export const MAX_SESSION_CABINS = 8;
const ACTIVE = new Set(['starting', 'running']);

export const appOf = (client) => APPS.find((app) => app.match(String(client || '')));
export const folderOf = (session) => session.folder || String(session.cwd || '').split(/[\\/]/).filter(Boolean).pop() || 'session';
export const taskBusy = (task) => Boolean(task && (ACTIVE.has(task.status) || task.changes > 0));
// Only idle sessions with a project folder can take a prompt, and only when AgenVerse is not already on it.
export const canPromptSession = (session, task) => (typeof session.canPrompt === 'boolean'
  ? session.canPrompt
  : session.state === 'idle' && Boolean(session.cwd) && !taskBusy(task));

// `tasks` are AgenVerse follow-ups (desktop: state.sessionTasks; phone: carried on each session as `task`).
export function externalCabins(sessions = [], tasks = []) {
  const byId = new Map((tasks || []).map((task) => [task.sessionId, task]));
  const open = (sessions || []).map((session) => ({ session, task: byId.get(session.id) || session.task || null }));
  // A follow-up keeps its cabin after the other app closes the session, until it finishes and is reviewed.
  const listed = new Set(open.map(({ session }) => session.id));
  for (const task of tasks || []) {
    if (!listed.has(task.sessionId) && (taskBusy(task) || task.questions || task.approvals)) {
      open.push({ session: { id: task.sessionId, client: task.app, state: 'closed', title: task.title || task.request || '', folder: task.folder }, task });
    }
  }
  const rank = ({ session, task }) => (taskBusy(task) ? 0 : session.state === 'waiting' ? 1 : session.state === 'working' ? 2 : 3);
  const chosen = open.sort((a, b) => rank(a) - rank(b) || String(b.session.updatedAt || '').localeCompare(String(a.session.updatedAt || '')))
    .slice(0, MAX_SESSION_CABINS)
    // Stable plots: grouped by app, then oldest session first.
    .sort((a, b) => APPS.indexOf(appOf(a.session.client)) - APPS.indexOf(appOf(b.session.client))
      || String(a.session.createdAt || '').localeCompare(String(b.session.createdAt || '')) || a.session.id.localeCompare(b.session.id));
  return chosen.map(({ session, task }, position) => {
    const app = appOf(session.client);
    return {
      id: `ext-${session.id}`, sessionId: session.id, name: folderOf(session), app: app.name, color: app.color,
      index: SESSION_CABIN_BASE + position, session, task,
    };
  });
}

const STATE = { working: 'Working', waiting: 'Waiting for you', idle: 'Idle', closed: 'Closed' };
const TASK = { starting: 'starting', running: 'working', review: 'changes to review', completed: 'done', failed: 'failed', stopped: 'stopped', interrupted: 'interrupted' };

export function externalCabinView(cabin) {
  const { session, task } = cabin;
  const taskActive = Boolean(task && ACTIVE.has(task.status));
  const promptable = canPromptSession(session, task);
  const owner = {
    id: `ext:${session.id}`, name: cabin.app, subtitle: String(session.title || '').slice(0, 28), role: `${cabin.app} Copilot`, isChief: false,
    state: session.state === 'closed' ? 'idle' : session.state,
    activity: session.state === 'waiting' ? `Waiting for you in ${cabin.app}` : session.state === 'working' ? session.lastActivity || 'Working' : null,
    model: null, parentId: null, depth: 0,
  };
  // While AgenVerse continues the session, its agents work alongside the app's own Copilot.
  const helpers = taskActive ? (task.agents || []).slice(0, 12).map((agent) => ({
    id: agent.id, name: agent.role, role: agent.role, isChief: false, state: agent.state, activity: agent.activity || null,
    model: agent.model || null, parentId: null, depth: 0,
  })) : [];
  const attention = session.state === 'waiting' || Boolean(task && (task.questions || task.approvals || task.changes));
  const working = session.state === 'working' || taskActive;
  const lines = [
    String(session.title || '').slice(0, 70) || null,
    task ? `AgenVerse follow-up: ${TASK[task.status] || task.status}` : null,
    session.state === 'working' && session.lastActivity ? String(session.lastActivity).slice(0, 70) : null,
    task?.questions ? `${task.questions} question${task.questions === 1 ? '' : 's'} for you` : null,
    task?.approvals ? `${task.approvals} approval${task.approvals === 1 ? '' : 's'} waiting` : null,
    task?.changes ? `${task.changes} change${task.changes === 1 ? '' : 's'} to review` : null,
    promptable ? 'Idle: send it a prompt from AgenVerse' : null,
  ].filter(Boolean);
  return {
    id: cabin.id, name: cabin.name, color: cabin.color, index: cabin.index, app: cabin.app, session, task, promptable,
    working, waiting: session.state === 'waiting',
    agents: [owner, ...helpers],
    board: { title: `${cabin.app} · ${taskActive ? 'AgenVerse working' : STATE[session.state] || session.state}`, lines, tone: attention ? 'attention' : working ? 'working' : 'idle' },
    badges: { questions: (session.state === 'waiting' ? 1 : 0) + (task?.questions || 0), approvals: task?.approvals || 0, changes: task?.changes || 0 },
  };
}

export const clientLabel = (client) => ({
  'vscode-agent-host': 'VS Code', 'copilot-intellij': 'Android Studio',
  'github/cli': 'Copilot CLI', sdk: 'App using the Copilot SDK',
}[client] || appOf(client).name);
