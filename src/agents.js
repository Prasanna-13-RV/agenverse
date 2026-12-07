import { api, clear, formatTokens, h, MISSION_LABEL, shortModel, STATE_LABEL, timeAgo, watchCabins } from './dom.js';
import { createExternalSessions } from './ui-external.js';

const $ = (selector) => document.querySelector(selector);
let state = { cabins: [] };

function renderAgents() {
  const cabinFilter = $('#filter-cabin');
  const previous = cabinFilter.value;
  cabinFilter.replaceChildren(h('option', { value: '' }, 'All cabins'), ...state.cabins.map((cabin) => h('option', { value: cabin.id }, cabin.name)));
  cabinFilter.value = state.cabins.some((cabin) => cabin.id === previous) ? previous : '';
  const stateFilter = $('#filter-state').value;
  const rows = [];
  for (const cabin of state.cabins) {
    if (cabinFilter.value && cabin.id !== cabinFilter.value) continue;
    if (!cabin.missionId) continue;
    for (const agent of cabin.agents) {
      if (stateFilter && agent.state !== stateFilter) continue;
      rows.push(h('tr', {},
        h('td', { style: { paddingLeft: `${10 + agent.depth * 18}px` } }, h('strong', {}, agent.role), agent.isChief ? h('span', { class: 'chip', style: { marginLeft: '8px' } }, 'Chief') : null),
        h('td', {}, h('span', { class: 'chip', style: { borderColor: cabin.color } }, cabin.name)),
        h('td', {}, h('div', {}, shortModel(agent.model)), agent.modelReason ? h('small', { class: 'muted' }, agent.modelReason) : null),
        h('td', {}, h('span', { class: 'chip', dataset: { state: agent.state } }, h('span', { class: 'dot' }), STATE_LABEL[agent.state] || agent.state)),
        h('td', { class: 'muted' }, agent.activity || (agent.state === 'done' ? (agent.result || '').slice(0, 140) : agent.error || '—')),
        h('td', { class: 'muted' }, formatTokens(agent.tokens))));
    }
  }
  const body = $('#agent-rows');
  clear(body);
  if (rows.length) body.append(...rows);
  else body.append(h('tr', {}, h('td', { colspan: 6, class: 'empty' }, 'No agents yet. Give a cabin a task from the office and its Chief will create agents here.')));
}

async function renderHistory() {
  const body = $('#history-rows');
  try {
    const missions = await api('/api/missions');
    clear(body);
    if (!missions.length) { body.append(h('tr', {}, h('td', { colspan: 5, class: 'empty' }, 'No tasks have run yet.'))); return; }
    body.append(...missions.slice(0, 50).map((mission) => h('tr', {},
      h('td', { class: 'muted' }, timeAgo(mission.createdAt)),
      h('td', {}, mission.cabinName),
      h('td', {}, mission.request),
      h('td', {}, h('span', { class: 'chip', dataset: { state: mission.status } }, h('span', { class: 'dot' }), MISSION_LABEL[mission.status] || mission.status), mission.changes === 'applied' || mission.changes === 'partial' ? h('small', { class: 'muted' }, ` · changes ${mission.changes}`) : null),
      h('td', { class: 'muted' }, `${mission.agentCount} · Chief ${shortModel(mission.chiefModel)}`))));
  } catch (error) {
    clear(body).append(h('tr', {}, h('td', { colspan: 5, class: 'empty' }, error.message)));
  }
}

let historyTimer = null;
watchCabins((next) => {
  state = next;
  renderAgents();
  clearTimeout(historyTimer);
  historyTimer = setTimeout(renderHistory, 800);
}, (status) => {
  $('#live-chip').textContent = status === 'live' ? 'Live' : status === 'polling' ? 'Refreshing every few seconds' : status === 'offline' ? 'Offline' : 'Reconnecting…';
});
$('#filter-cabin').addEventListener('change', renderAgents);
$('#filter-state').addEventListener('change', renderAgents);
const external = createExternalSessions();
$('#external-sessions').append(external.el);
external.start();
