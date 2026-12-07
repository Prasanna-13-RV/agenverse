import { api, clear, h, timeAgo } from './dom.js';

const CLIENT = { 'vscode-agent-host': 'VS Code', 'copilot-intellij': 'Android Studio / JetBrains', 'github/cli': 'Copilot CLI', sdk: 'App using the Copilot SDK' };
const STATE = { working: 'Working', waiting: 'Needs you there', idle: 'Idle' };
const KIND_ICON = { user: '👤', message: '💬', tool: '⚙', approval: '🛡', status: '•' };
export const clientLabel = (client) => CLIENT[client] || client;

// One read-only cabin per kind of app. Plots 8-11 of the office are reserved for them.
const GROUPS = [
  { key: 'vscode', name: 'VS Code', color: '#4a90d9', index: 8, match: (client) => /vscode/i.test(client) },
  { key: 'jetbrains', name: 'Android Studio', color: '#7cb36b', index: 9, match: (client) => /intellij|jetbrains|android/i.test(client) },
  { key: 'cli', name: 'Copilot CLI', color: '#b8b2a6', index: 10, match: (client) => /cli/i.test(client) },
  { key: 'other', name: 'Other Copilot apps', color: '#b08ad0', index: 11, match: () => true },
];

export function externalCabins(sessions) {
  const buckets = new Map(GROUPS.map((group) => [group.key, []]));
  for (const session of sessions) buckets.get(GROUPS.find((group) => group.match(session.client || '')).key).push(session);
  return GROUPS.filter((group) => buckets.get(group.key).length).map((group) => ({
    id: `ext-${group.key}`, name: group.name, color: group.color, index: group.index, sessions: buckets.get(group.key),
  }));
}

const folderName = (cwd) => String(cwd || '').split(/[\\/]/).filter(Boolean).pop() || 'session';

// What the 3D office and cabin list need to draw one external cabin. Every value comes from a real session.
export function externalCabinView(group) {
  const count = (state) => group.sessions.filter((session) => session.state === state).length;
  const working = count('working');
  const waiting = count('waiting');
  const lines = [`${group.sessions.length} open session${group.sessions.length === 1 ? '' : 's'}`, working ? `${working} working` : null, waiting ? `${waiting} waiting for you there` : null, 'Read-only view'].filter(Boolean);
  return {
    id: group.id, name: group.name, color: group.color, index: group.index, working, waiting,
    agents: group.sessions.slice(0, 40).map((session) => ({
      id: `ext:${session.id}`, name: folderName(session.cwd), subtitle: session.title.slice(0, 28), role: 'Copilot session', isChief: false, state: session.state,
      activity: session.state === 'waiting' ? 'Waiting for you there' : session.state === 'working' ? session.lastActivity : null, model: null, parentId: null, depth: 0,
    })),
    board: { title: `${group.name} · ${working ? 'Working' : waiting ? 'Waiting' : 'Idle'}`, lines, tone: waiting ? 'attention' : working ? 'working' : 'idle' },
  };
}

// Read-only list of Copilot sessions open in other apps on this computer.
export function createExternalSessions({ onUpdate = () => {} } = {}) {
  const root = h('div', { class: 'external' });
  const note = h('p', { class: 'activity' }, 'Copilot sessions that are open in other apps on this computer. Read-only: answer their questions in the app that owns them.');
  const list = h('div', { class: 'ext-list' });
  root.append(note, list);
  const recentById = new Map();
  let sessions = [];
  let timer = null;
  let failed = null;

  function fill(target, id) {
    const recent = recentById.get(id);
    target.replaceChildren(...(recent
      ? recent.map((entry) => h('li', {}, entry.t ? h('time', { dateTime: entry.t }, new Date(entry.t).toLocaleTimeString([], { hour12: false })) : null, ' ', KIND_ICON[entry.kind] || '•', ' ', entry.text))
      : [h('li', { class: 'empty' }, 'Loading…')]));
  }

  async function loadDetail(id, target) {
    try { recentById.set(id, (await api(`/api/external-sessions/${encodeURIComponent(id)}`)).recent || []); } catch (error) { recentById.set(id, [{ kind: 'status', text: error.message }]); }
    fill(target, id);
  }

  const expanded = new Set();

  function render() {
    clear(list);
    if (failed) { list.append(h('div', { class: 'notice', 'data-tone': 'error' }, failed)); return; }
    if (!sessions.length) { list.append(h('div', { class: 'empty' }, 'No other Copilot sessions are open right now.')); return; }
    for (const session of sessions) {
      const detail = h('ul', { class: 'timeline ext-recent' });
      const card = h('details', {
        class: 'ext-card', dataset: { state: session.state, id: session.id }, open: expanded.has(session.id) ? true : null,
        onToggle: (event) => {
          if (event.currentTarget.open) { expanded.add(session.id); fill(detail, session.id); void loadDetail(session.id, detail); } else expanded.delete(session.id);
        },
      },
      h('summary', {},
        h('span', { class: 'top' }, h('span', { class: 'dot', dataset: { state: session.state } }), h('strong', {}, clientLabel(session.client)),
          h('span', { class: 'chip', dataset: { state: session.state } }, STATE[session.state] || session.state)),
        h('span', { class: 'ext-title' }, session.title),
        h('small', { class: 'activity' }, `${session.cwd ? `${session.cwd} · ` : ''}${timeAgo(session.updatedAt)}${session.lastActivity ? ` · ${session.lastActivity}` : ''}`)),
      detail);
      list.append(card);
      if (expanded.has(session.id)) { fill(detail, session.id); void loadDetail(session.id, detail); }
    }
  }

  async function refresh() {
    try {
      sessions = (await api('/api/external-sessions')).sessions;
      failed = null;
    } catch (error) { failed = error.message; }
    render();
    onUpdate(sessions);
  }

  return {
    el: root,
    refresh,
    expand(id) {
      expanded.add(id);
      render();
      list.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
    },
    start(interval = 6000) { if (timer) return; void refresh(); timer = setInterval(refresh, interval); },
    stop() { clearInterval(timer); timer = null; },
    get sessions() { return sessions; },
  };
}
