import * as THREE from 'three';
import { createControls } from './camera.js';
import { createCabinOffice } from './cabin-office.js';
import { api, h, MISSION_LABEL, watchCabins } from './dom.js';
import { createSidePanel } from './ui-side.js';
import { createCabinList, createTaskDock } from './ui-cabins.js';
import { createReview } from './ui-review.js';
import { createNotifier } from './notify.js';
import { createExternalSessions, externalCabins, externalCabinView } from './ui-external.js';

const $ = (selector) => document.querySelector(selector);
const loadMessage = $('#load-message');
const SLEEP_AFTER_MS = 3 * 60 * 1000;

const ctx = {
  state: { cabins: [], questions: [], approvals: [], activity: [] },
  selectedCabinId: null,
  office: null,
  side: null,
  list: null,
  dock: null,
  review: null,
  toast(text, tone = 'info') {
    const toast = $('#toast');
    toast.textContent = text;
    toast.dataset.tone = tone;
    toast.hidden = false;
    clearTimeout(ctx.toastTimer);
    ctx.toastTimer = setTimeout(() => { toast.hidden = true; }, tone === 'error' ? 7000 : 3500);
  },
  showPanel(side, show = true) {
    $(side === 'left' ? '#cabin-panel' : '#side-panel').classList.toggle('collapsed', !show);
    $(side === 'left' ? '#btn-show-left' : '#btn-show-right').classList.toggle('show', !show);
    $('.stage').dataset[side] = !show ? 'closed' : side === 'right' && ctx.wide ? 'wide' : 'open';
  },
  wide: false,
  toggleWide(force) {
    ctx.wide = force ?? !ctx.wide;
    $('#btn-wide').setAttribute('aria-pressed', String(ctx.wide));
    ctx.showPanel('right', !$('#side-panel').classList.contains('collapsed'));
  },
  focusCabin(id) {
    ctx.selectedCabinId = id;
    ctx.office?.focusCabin(id);
    ctx.list?.update();
  },
  focusAgent(id) {
    ctx.office?.focusAgent(id);
    ctx.showPanel('right');
    if (String(id).startsWith('ext:')) {
      ctx.side.showTab('sessions');
      ctx.external.expand(String(id).slice(4));
      return;
    }
    ctx.side.select(id);
  },
  showLive() {
    ctx.showPanel('right');
    ctx.side.showTab('live');
  },
  showLogsFor(missionId, agentId) {
    ctx.showPanel('right');
    ctx.side.showLogs(missionId, agentId);
  },
  openDock(cabinId) { ctx.dock.open(cabinId); },
  openReview(cabin) { ctx.review.open(cabin); },
  async stopMission(cabin) {
    if (!window.confirm(`Stop the running task in ${cabin.name}? Agents are interrupted immediately.`)) return;
    await api(`/api/missions/${encodeURIComponent(cabin.missionId)}/stop`, { method: 'POST', body: {} });
    ctx.toast('Stopping…');
  },
};

function fail(error) {
  console.error('AgenVerse failed to start:', error);
  loadMessage.textContent = `The office could not start: ${error.message}`;
  loadMessage.classList.add('error');
  loadMessage.hidden = false;
}

try {
  const container = $('#scene');
  const scene = new THREE.Scene();
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(container.clientWidth, container.clientHeight);
  container.appendChild(renderer.domElement);
  const camera = new THREE.OrthographicCamera(-44, 44, 25, -25, 0.1, 600);
  const controls = createControls(camera, renderer);
  ctx.office = await createCabinOffice({
    scene, renderer, camera, controls, container,
    onSelect: ({ type, id }) => (type === 'agent' ? ctx.focusAgent(id) : ctx.focusCabin(id)),
  });
  ctx.office.attachKeyboard(window);
  const notifier = createNotifier({ onClick: (agentId) => { if (agentId?.startsWith('ext-')) { ctx.showPanel('right'); ctx.side.showTab('sessions'); } else ctx.focusAgent(agentId); } });
  const externalWaiting = new Set();
  ctx.external = createExternalSessions({
    onUpdate: (sessions) => {
      for (const session of sessions) {
        if (session.state !== 'waiting') { externalWaiting.delete(session.id); continue; }
        if (!externalWaiting.has(session.id)) { externalWaiting.add(session.id); if (ctx.externalPrimed) notifier.external(session); }
      }
      ctx.externalPrimed = true;
      if (ctx.list) { pushToScene(); ctx.list.update(); }
      const count = sessions.filter((session) => session.state === 'working' || session.state === 'waiting').length;
      const badge = $('#tab-sessions-count');
      badge.hidden = count === 0;
      badge.textContent = String(count);
    },
  });
  ctx.external.start();
  ctx.side = createSidePanel(ctx);
  ctx.list = createCabinList(ctx);
  ctx.dock = createTaskDock(ctx);
  ctx.review = createReview(ctx);
  new ResizeObserver(() => ctx.office.resize()).observe(container);

  // Keep the 3D office in step with real state; only touch what changed.
  const sent = new Map();
  const pinNodes = new Map();
  const pinsLayer = $('#pins');
  let cabinKey = '';

  function boardFor(cabin) {
    const working = cabin.agents.filter((agent) => agent.state === 'working').length;
    const lines = [
      cabin.request ? cabin.request.slice(0, 70) : 'Ready for work',
      `${cabin.agents.length} agent${cabin.agents.length === 1 ? '' : 's'}${working ? ` · ${working} working` : ''}`,
      cabin.questions ? `${cabin.questions} question${cabin.questions === 1 ? '' : 's'} for you` : null,
      cabin.approvals ? `${cabin.approvals} approval${cabin.approvals === 1 ? '' : 's'} waiting` : null,
      cabin.changes ? `${cabin.changes} change${cabin.changes === 1 ? '' : 's'} to review` : null,
    ].filter(Boolean);
    const tone = cabin.questions || cabin.approvals || cabin.changes ? 'attention' : ['starting', 'running'].includes(cabin.status) ? 'working' : 'idle';
    return { title: `${cabin.name} · ${MISSION_LABEL[cabin.status] || cabin.status}`, lines, tone };
  }

  function pushToScene() {
    const cabins = ctx.state.cabins;
    const external = externalCabins(ctx.external.sessions).map(externalCabinView);
    const realKey = JSON.stringify(cabins.map((cabin) => [cabin.id, cabin.name, cabin.color, cabin.index]));
    const nextKey = JSON.stringify([realKey, external.map((cabin) => [cabin.id, cabin.name, cabin.color, cabin.index])]);
    if (nextKey !== cabinKey) {
      const realChanged = !cabinKey || JSON.parse(cabinKey)[0] !== realKey;
      cabinKey = nextKey;
      ctx.office.setCabins([...cabins, ...external].map(({ id, name, color, index }) => ({ id, name, color, index })));
      if (realChanged) ctx.office.fitAll();
      sent.clear();
    }
    for (const cabin of external) {
      const parts = { agents: JSON.stringify(cabin.agents), board: JSON.stringify(cabin.board), badges: JSON.stringify([cabin.waiting]) };
      const before = sent.get(cabin.id) || {};
      if (parts.agents !== before.agents) ctx.office.setAgents(cabin.id, cabin.agents);
      if (parts.board !== before.board) ctx.office.setCabinBoard(cabin.id, cabin.board);
      if (parts.badges !== before.badges) ctx.office.setCabinBadges(cabin.id, { questions: cabin.waiting });
      sent.set(cabin.id, parts);
    }
    for (const cabin of cabins) {
      const agents = cabin.agents.map((agent) => ({
        id: agent.id, name: agent.role, role: agent.role, isChief: agent.isChief, state: agent.state,
        activity: agent.activity, model: agent.model, parentId: agent.parentId, depth: agent.depth,
      }));
      const board = boardFor(cabin);
      const parts = { agents: JSON.stringify(agents), board: JSON.stringify(board), badges: JSON.stringify([cabin.questions, cabin.approvals, cabin.changes]) };
      const before = sent.get(cabin.id) || {};
      if (parts.agents !== before.agents) ctx.office.setAgents(cabin.id, agents);
      if (parts.board !== before.board) ctx.office.setCabinBoard(cabin.id, board);
      if (parts.badges !== before.badges) ctx.office.setCabinBadges(cabin.id, { questions: cabin.questions, approvals: cabin.approvals, changes: cabin.changes });
      sent.set(cabin.id, parts);
    }
    if (ctx.selectedCabinId && !cabins.some((cabin) => cabin.id === ctx.selectedCabinId) && !external.some((cabin) => cabin.id === ctx.selectedCabinId)) ctx.selectedCabinId = null;
  }

  function renderStatus() {
    const cabins = ctx.state.cabins;
    const working = cabins.filter((cabin) => ['starting', 'running'].includes(cabin.status)).length;
    const needs = ctx.state.questions.length + ctx.state.approvals.length;
    const review = cabins.filter((cabin) => cabin.changes > 0).length;
    const chip = (state, text) => h('span', { class: 'chip', dataset: { state } }, h('span', { class: 'dot' }), text);
    $('#top-status').replaceChildren(...[
      chip(working ? 'working' : 'idle', working ? `${working} cabin${working === 1 ? '' : 's'} working` : 'All quiet'),
      needs ? chip('waiting', `${needs} need${needs === 1 ? 's' : ''} you`) : null,
      review ? chip('review', `${review} to review`) : null,
    ].filter(Boolean));
  }

  function updatePins() {
    const wanted = new Map();
    for (const item of ctx.state.questions) wanted.set(item.agentId, { q: (wanted.get(item.agentId)?.q || 0) + 1, a: wanted.get(item.agentId)?.a || 0 });
    for (const item of ctx.state.approvals) wanted.set(item.agentId, { q: wanted.get(item.agentId)?.q || 0, a: (wanted.get(item.agentId)?.a || 0) + 1 });
    for (const [id, node] of pinNodes) if (!wanted.has(id)) { node.remove(); pinNodes.delete(id); }
    for (const [id, counts] of wanted) {
      let node = pinNodes.get(id);
      if (!node) {
        node = h('button', { class: 'pin', type: 'button', onClick: () => { ctx.focusAgent(id); ctx.side.showTab('inbox'); } });
        pinsLayer.append(node);
        pinNodes.set(id, node);
      }
      const label = [counts.q ? `? ${counts.q}` : null, counts.a ? `Approve ${counts.a}` : null].filter(Boolean).join(' · ');
      if (node.textContent !== label) node.textContent = label;
      node.setAttribute('aria-label', `An agent needs you: ${label}. Click to answer.`);
    }
  }

  function onState(next) {
    const previousStatus = new Map(ctx.state.cabins.map((cabin) => [cabin.id, cabin.status]));
    ctx.state = next;
    notifier.update(next, (item) => next.cabins.find((cabin) => cabin.id === item.cabinId)?.name || 'Cabin');
    for (const cabin of next.cabins) {
      const before = previousStatus.get(cabin.id);
      if (before && before !== cabin.status && ['starting', 'running'].includes(before) && ['review', 'completed', 'failed'].includes(cabin.status)) notifier.finished(cabin, cabin.status);
    }
    loadMessage.hidden = true;
    pushToScene();
    ctx.list.update();
    ctx.side.update();
    ctx.dock.update();
    renderStatus();
    updatePins();
    const active = next.cabins.some((cabin) => ['starting', 'running', 'review'].includes(cabin.status));
    const newest = next.activity[0] ? Date.parse(next.activity[0].t) : 0;
    ctx.office.setSleeping(!active && Date.now() - newest > SLEEP_AFTER_MS && !next.questions.length && !next.approvals.length);
  }
  watchCabins(onState, (status) => {
    if (status === 'offline') ctx.toast('Lost contact with the AgenVerse server. Retrying…', 'error');
  });

  $('#btn-new-task').addEventListener('click', () => ctx.dock.open());
  $('#btn-inbox').addEventListener('click', () => { ctx.showPanel('right'); ctx.side.showTab('inbox'); });
  $('#btn-fit').addEventListener('click', () => ctx.office.fitAll());
  $('#btn-hide-left').addEventListener('click', () => ctx.showPanel('left', false));
  $('#btn-show-left').addEventListener('click', () => ctx.showPanel('left'));
  $('#btn-hide-right').addEventListener('click', () => ctx.showPanel('right', false));
  $('#btn-show-right').addEventListener('click', () => ctx.showPanel('right'));
  $('#btn-wide').addEventListener('click', () => ctx.toggleWide());
  const notifyButton = $('#btn-notify');
  const paintNotify = () => {
    const state = notifier.state;
    notifyButton.dataset.state = state;
    notifyButton.setAttribute('aria-pressed', String(state === 'on'));
    notifyButton.title = state === 'on' ? 'Desktop notifications are on. Click to turn off.'
      : state === 'blocked' ? 'Notifications are blocked for this site in your browser settings.'
        : state === 'unsupported' ? 'This browser does not support desktop notifications.' : 'Get a desktop notification when an agent needs you.';
    notifyButton.querySelector('.label').textContent = state === 'on' ? 'Alerts on' : 'Alerts off';
  };
  notifyButton.addEventListener('click', async () => {
    const result = await notifier.toggle();
    paintNotify();
    if (result === 'blocked') ctx.toast('Notifications are blocked. Allow them for this site in your browser settings, then try again.', 'error');
    else if (result === 'unsupported') ctx.toast('This browser does not support desktop notifications.', 'error');
    else if (result === 'on') ctx.toast('You will get a desktop notification when an agent needs you and this tab is in the background.');
  });
  paintNotify();
  $('#btn-add-cabin').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const cabin = await api('/api/cabins', { method: 'POST', body: {} });
      ctx.toast(`${cabin.name} added. Open Settings to choose its model, MCP servers and project folder.`);
    } catch (error) {
      ctx.toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });
  window.addEventListener('keydown', (event) => {
    const target = event.target;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target?.isContentEditable) {
      if (event.key === 'Escape' && ctx.dock.isOpen) ctx.dock.close();
      return;
    }
    if (ctx.review.isOpen) return;
    const key = event.key.toLowerCase();
    if (key === 'c') { event.preventDefault(); ctx.dock.open(); }
    else if (key === 'i') { event.preventDefault(); ctx.showPanel('right', $('#side-panel').classList.contains('collapsed')); }
    else if (key === 'l') { event.preventDefault(); ctx.showPanel('left', $('#cabin-panel').classList.contains('collapsed')); }
    else if (key === 'escape' && ctx.dock.isOpen) ctx.dock.close();
  });

  let previous = performance.now();
  renderer.setAnimationLoop((now) => {
    const delta = Math.min((now - previous) / 1000, 0.1);
    previous = now;
    ctx.office.update(delta, now / 1000);
    renderer.render(scene, camera);
    for (const [id, node] of pinNodes) {
      const position = ctx.office.getAgentScreenPosition(id);
      node.style.display = position?.visible ? '' : 'none';
      if (position?.visible) { node.style.left = `${position.x}px`; node.style.top = `${position.y - 8}px`; }
    }
  });
  window.agenverse = ctx;
} catch (error) {
  fail(error);
}
