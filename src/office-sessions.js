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

export function externalCabinView(group) {
  const working = group.sessions.filter((session) => session.state === 'working').length;
  const waiting = group.sessions.filter((session) => session.state === 'waiting').length;
  const lines = [`${group.sessions.length} open session${group.sessions.length === 1 ? '' : 's'}`, working ? `${working} working` : null, waiting ? `${waiting} waiting for you there` : null, 'Read-only view'].filter(Boolean);
  return {
    id: group.id, name: group.name, color: group.color, index: group.index, working, waiting,
    agents: group.sessions.slice(0, 40).map((session) => ({
      id: `ext:${session.id}`, name: String(session.cwd || '').split(/[\\/]/).filter(Boolean).pop() || 'session',
      subtitle: session.title.slice(0, 28), role: 'Copilot session', isChief: false, state: session.state,
      activity: session.state === 'waiting' ? 'Waiting for you there' : session.state === 'working' ? session.lastActivity : null,
      model: null, parentId: null, depth: 0,
    })),
    board: { title: `${group.name} · ${working ? 'Working' : waiting ? 'Waiting' : 'Idle'}`, lines, tone: waiting ? 'attention' : working ? 'working' : 'idle' },
  };
}

export const clientLabel = (client) => ({
  'vscode-agent-host': 'VS Code', 'copilot-intellij': 'Android Studio / JetBrains',
  'github/cli': 'Copilot CLI', sdk: 'App using the Copilot SDK',
}[client] || client);
