import { api, clear, h, shortModel } from './dom.js';

const KINDS = [
  ['agent', 'Agents'], ['message', 'Messages'], ['thinking', 'Thinking'], ['tool', 'Tool calls'], ['result', 'Results'],
  ['mcp', 'MCP'], ['question', 'Questions'], ['approval', 'Approvals'], ['owner', 'You'], ['error', 'Errors'], ['usage', 'Tokens'], ['mission', 'Mission'], ['review', 'Review'],
];
const ICON = { agent: '＋', message: '💬', thinking: '…', tool: '⚙', result: '✓', mcp: '🔌', question: '?', approval: '🛡', owner: '👤', error: '!', usage: '#', mission: '▶', review: '📄' };

export function createLogs(ctx) {
  const root = h('div', { id: 'view-logs', class: 'logs' });
  const picker = h('select', { 'aria-label': 'Mission', id: 'log-mission' });
  const agentFilter = h('select', { 'aria-label': 'Filter by agent' });
  const follow = h('input', { type: 'checkbox', checked: true, id: 'log-follow' });
  const kindBox = h('div', { class: 'kind-filter', role: 'group', 'aria-label': 'Filter by kind' });
  const list = h('ol', { class: 'log-list' });
  const summary = h('p', { class: 'activity' });
  const hidden = new Set(['usage', 'thinking']);
  const open = new Set();
  let current = null;
  let data = null;
  let timer = null;
  let missions = [];

  for (const [kind, label] of KINDS) {
    const box = h('input', { type: 'checkbox', checked: hidden.has(kind) ? null : true, onChange: () => { if (box.checked) hidden.delete(kind); else hidden.add(kind); render(); } });
    kindBox.append(h('label', { class: 'chip kind' }, box, label));
  }
  root.append(
    h('div', { class: 'log-tools' }, picker, agentFilter, h('label', { class: 'check', style: { margin: 0 } }, follow, h('span', {}, 'Follow'))),
    kindBox, summary, list);
  picker.addEventListener('change', () => select(picker.value));
  agentFilter.addEventListener('change', render);

  async function loadMissions() {
    try { missions = await api('/api/missions'); } catch { missions = []; }
    const previous = picker.value;
    picker.replaceChildren(...missions.map((mission) => h('option', { value: mission.id }, `${mission.cabinName} · ${mission.status} · ${mission.request.slice(0, 40)}`)));
    if (missions.some((mission) => mission.id === previous)) picker.value = previous;
  }

  async function fetchLog() {
    if (!current) return;
    try { data = await api(`/api/missions/${encodeURIComponent(current)}/log`); } catch (error) { summary.textContent = error.message; return; }
    const selected = agentFilter.value;
    agentFilter.replaceChildren(h('option', { value: '' }, 'All agents'), ...data.agents.map((agent) => h('option', { value: agent.id }, `${agent.role} (${shortModel(agent.model)})`)));
    agentFilter.value = data.agents.some((agent) => agent.id === selected) ? selected : '';
    render();
  }

  function render() {
    if (!data) { clear(list); return; }
    const wanted = data.log.filter((entry) => !hidden.has(entry.kind) && (!agentFilter.value || entry.agentId === agentFilter.value));
    summary.textContent = `${wanted.length} of ${data.log.length} entries · ${data.status}`;
    const atBottom = ctx.logScroller ? ctx.logScroller.scrollHeight - ctx.logScroller.scrollTop - ctx.logScroller.clientHeight < 40 : true;
    clear(list);
    if (!wanted.length) list.append(h('li', { class: 'empty' }, 'Nothing to show for these filters yet.'));
    for (const entry of wanted) {
      const time = new Date(entry.t).toLocaleTimeString([], { hour12: false });
      const head = h('span', { class: 'log-head' },
        h('time', { dateTime: entry.t }, time), h('span', { class: 'log-icon', 'aria-hidden': 'true' }, ICON[entry.kind] || '•'),
        entry.role ? h('b', {}, entry.role) : null, h('span', { class: 'log-text' }, entry.text));
      list.append(h('li', { class: 'log-entry', dataset: { kind: entry.kind } },
        entry.detail
          ? h('details', { open: open.has(entry.n) ? true : null, onToggle: (event) => { if (event.currentTarget.open) open.add(entry.n); else open.delete(entry.n); } },
            h('summary', {}, head), h('pre', { class: 'detail' }, entry.detail))
          : head));
    }
    if (follow.checked && atBottom !== false && ctx.logScroller) ctx.logScroller.scrollTop = ctx.logScroller.scrollHeight;
  }

  async function select(id) {
    current = id || null;
    open.clear();
    data = null;
    if (picker.value !== id && id) picker.value = id;
    await fetchLog();
  }

  return {
    el: root,
    async show(missionId, agentId) {
      await loadMissions();
      const fallback = ctx.state.cabins.find((cabin) => cabin.id === ctx.selectedCabinId)?.missionId || ctx.state.cabins.find((cabin) => cabin.missionId)?.missionId || missions[0]?.id;
      await select(missionId || current || fallback);
      if (agentId && data?.agents.some((agent) => agent.id === agentId)) { agentFilter.value = agentId; render(); }
      if (!missions.length) summary.textContent = 'No tasks have run yet.';
    },
    // Called on each live update while the tab is visible; fetches at most once every 1.2 s.
    update() {
      if (!current || timer) return;
      timer = setTimeout(async () => { timer = null; if (!root.hidden) await fetchLog(); }, 1200);
    },
  };
}
