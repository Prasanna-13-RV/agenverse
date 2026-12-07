import { api, autoSizeTextarea, clear, createImageTray, formatTokens, h, MISSION_LABEL, shortModel, STATE_LABEL, timeAgo } from './dom.js';
import { createLogs } from './ui-logs.js';

function cabinOf(state, cabinId) {
  return state.cabins.find((cabin) => cabin.id === cabinId);
}

function agentOf(state, agentId) {
  for (const cabin of state.cabins) {
    const agent = cabin.agents.find((entry) => entry.id === agentId);
    if (agent) return { agent, cabin };
  }
  return null;
}

// Keeps existing elements (and anything typed into them) while adding/removing items by id.
function reconcile(container, items, create, empty) {
  const existing = new Map([...container.querySelectorAll(':scope > [data-id]')].map((node) => [node.dataset.id, node]));
  const wanted = new Set(items.map((item) => item.id));
  for (const [id, node] of existing) if (!wanted.has(id)) node.remove();
  for (const item of items) if (!existing.has(item.id)) container.append(create(item));
  const placeholder = container.querySelector(':scope > .empty');
  if (!items.length && !placeholder) container.append(empty());
  if (items.length && placeholder) placeholder.remove();
}

export function createSidePanel(ctx) {
  const body = document.querySelector('#side-body');
  ctx.logScroller = body;
  const logs = createLogs(ctx);
  const views = {
    inbox: h('div', { id: 'view-inbox' }),
    live: h('div', { id: 'view-live' }),
    agent: h('div', { id: 'view-agent' }),
    logs: logs.el,
    sessions: ctx.external.el,
  };
  body.append(...Object.values(views));
  let tab = 'inbox';
  let selectedAgentId = null;
  let draft = { text: '', agentId: null };

  function showTab(name) {
    tab = name;
    for (const button of document.querySelectorAll('.tab')) button.setAttribute('aria-selected', String(button.dataset.tab === name));
    for (const [key, view] of Object.entries(views)) view.hidden = key !== name;
    if (name === 'live') renderLive();
    if (name === 'agent') renderAgent();
    if (name === 'logs') void logs.show();
  }
  for (const button of document.querySelectorAll('.tab')) button.addEventListener('click', () => showTab(button.dataset.tab));

  function questionCard(question) {
    const result = h('p', { class: 'activity', role: 'alert' });
    const send = async (payload, buttons) => {
      buttons.forEach((button) => { button.disabled = true; });
      try {
        await api(`/api/cabin-questions/${encodeURIComponent(question.id)}`, { method: 'POST', body: payload });
        ctx.toast('Answer sent.');
      } catch (error) {
        result.textContent = error.message;
        buttons.forEach((button) => { button.disabled = false; });
      }
    };
    const input = h('input', { type: 'text', maxlength: 4000, placeholder: 'Type your answer', 'aria-label': 'Your answer' });
    const sendButton = h('button', { class: 'btn btn-primary btn-small', type: 'submit' }, 'Send');
    const choices = question.choices.map((choice, index) => h('button', { class: 'btn btn-small choice', type: 'button', onClick: () => send({ choiceIndex: index }, [...choices, sendButton]) }, choice));
    const form = h('form', { onSubmit: (event) => { event.preventDefault(); if (input.value.trim()) void send({ answer: input.value }, [...choices, sendButton]); } },
      choices.length ? h('div', { class: 'row' }, choices) : null,
      h('div', { class: 'row' }, input, sendButton), result);
    const cabin = cabinOf(ctx.state, question.cabinId);
    return h('article', { class: 'inbox-item', dataset: { id: question.id, kind: 'question' } },
      h('div', { class: 'who' }, h('strong', {}, `${question.role} asks`), h('span', { class: 'chip' }, cabin?.name || 'Cabin')),
      h('p', { class: 'text' }, question.question),
      question.task ? h('small', { class: 'activity' }, `Working on: ${question.task}`) : null,
      form,
      h('div', { class: 'row' }, h('button', { class: 'btn btn-small', type: 'button', onClick: () => ctx.focusAgent(question.agentId) }, 'Show agent in office')));
  }

  function approvalCard(approval) {
    const result = h('p', { class: 'activity', role: 'alert' });
    const decide = async (decision, buttons) => {
      buttons.forEach((button) => { button.disabled = true; });
      try {
        await api(`/api/cabin-approvals/${encodeURIComponent(approval.id)}`, { method: 'POST', body: { decision } });
      } catch (error) {
        result.textContent = error.message;
        buttons.forEach((button) => { button.disabled = false; });
      }
    };
    const approve = h('button', { class: 'btn btn-primary btn-small', type: 'button', onClick: () => decide('approve', [approve, reject]) }, 'Approve once');
    const reject = h('button', { class: 'btn btn-danger btn-small', type: 'button', onClick: () => decide('reject', [approve, reject]) }, 'Reject');
    const cabin = cabinOf(ctx.state, approval.cabinId);
    return h('article', { class: 'inbox-item', dataset: { id: approval.id, kind: 'approval' } },
      h('div', { class: 'who' }, h('strong', {}, `${approval.role} needs approval`), h('span', { class: 'chip' }, cabin?.name || 'Cabin')),
      h('p', { class: 'text' }, approval.title, ' ', h('span', { class: 'risk', dataset: { risk: approval.risk } }, approval.risk)),
      approval.detail ? h('pre', { class: 'detail' }, approval.detail) : null,
      h('div', { class: 'row' }, approve, reject, h('button', { class: 'btn btn-small', type: 'button', onClick: () => ctx.focusAgent(approval.agentId) }, 'Show agent')),
      result);
  }

  const approveBar = h('div', { class: 'approve-bar', hidden: true });
  views.inbox.prepend(approveBar);

  function renderApproveBar(approvals) {
    approveBar.hidden = approvals.length === 0;
    if (!approvals.length) return;
    const counts = approvals.reduce((all, item) => ({ ...all, [item.risk]: (all[item.risk] || 0) + 1 }), {});
    const breakdown = Object.entries(counts).map(([risk, number]) => `${number} ${risk}`).join(', ');
    const decideAll = async (decision) => {
      const list = approvals.map((item) => `• ${item.role}: ${item.title}`).slice(0, 12).join('\n');
      const text = decision === 'approve'
        ? `Approve all ${approvals.length} pending requests once?\n\n${list}${approvals.length > 12 ? '\n…' : ''}\n\nThis includes anything that writes data or runs commands.`
        : `Reject all ${approvals.length} pending requests?`;
      if (!window.confirm(text)) return;
      try {
        const result = await api('/api/cabin-approvals', { method: 'POST', body: { decision } });
        ctx.toast(`${decision === 'approve' ? 'Approved' : 'Rejected'} ${result.decided} request${result.decided === 1 ? '' : 's'}.`);
      } catch (error) { ctx.toast(error.message, 'error'); }
    };
    const turnOnAuto = async () => {
      const missions = [...new Set(approvals.map((item) => item.missionId))];
      if (!window.confirm('Turn on auto mode for the running task(s)?\n\nMCP calls on enabled servers will be approved automatically from now on, including ones that write. Destructive-looking tools (delete, merge, approve, release…), commands and web access still ask.')) return;
      try {
        for (const id of missions) await api(`/api/missions/${encodeURIComponent(id)}/auto`, { method: 'POST', body: { enabled: true } });
        ctx.toast('Auto mode is on.');
      } catch (error) { ctx.toast(error.message, 'error'); }
    };
    approveBar.replaceChildren(
      h('span', {}, h('strong', {}, `${approvals.length} approval${approvals.length === 1 ? '' : 's'} waiting`), h('small', { class: 'activity' }, ` ${breakdown}`)),
      h('span', { class: 'row' },
        h('button', { class: 'btn btn-primary btn-small', type: 'button', onClick: () => decideAll('approve') }, 'Approve all'),
        h('button', { class: 'btn btn-danger btn-small', type: 'button', onClick: () => decideAll('reject') }, 'Reject all'),
        h('button', { class: 'btn btn-small', type: 'button', title: 'Approve MCP calls automatically from now on', onClick: turnOnAuto }, 'Auto mode')));
  }

  function renderInbox() {
    const items = [...ctx.state.questions.map((entry) => ({ ...entry, type: 'q' })), ...ctx.state.approvals.map((entry) => ({ ...entry, type: 'a' }))]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const view = views.inbox;
    renderApproveBar(ctx.state.approvals);
    for (const node of view.querySelectorAll(':scope > [data-id]')) {
      if (!items.some((item) => item.id === node.dataset.id)) node.remove();
    }
    reconcile(view, items, (item) => (item.type === 'q' ? questionCard(item) : approvalCard(item)),
      () => h('div', { class: 'empty' }, 'Nothing needs you right now. Questions and approval requests from any agent will appear here.'));
    const count = items.length;
    for (const id of ['#inbox-count', '#tab-inbox-count']) {
      const badge = document.querySelector(id);
      badge.hidden = count === 0;
      badge.textContent = String(count);
    }
  }

  function agentRow(cabin, agent) {
    return h('button', {
      class: 'agent-row', type: 'button', dataset: { state: agent.state }, style: { '--depth': agent.depth },
      'aria-current': agent.id === selectedAgentId ? 'true' : 'false', onClick: () => ctx.focusAgent(agent.id),
    },
    h('span', { class: 'dot' }),
    h('span', {},
      h('span', { class: 'top' }, h('strong', {}, agent.role), h('span', { class: 'chip' }, shortModel(agent.model)), h('span', { class: 'chip' }, STATE_LABEL[agent.state] || agent.state)),
      h('span', { class: 'activity' }, agent.activity || (agent.state === 'done' ? (agent.result || 'Finished.').slice(0, 140) : agent.error || STATE_LABEL[agent.state]))));
  }

  function renderLive() {
    const view = views.live;
    clear(view);
    const active = ctx.state.cabins.filter((cabin) => cabin.missionId);
    if (!active.length) {
      view.append(h('div', { class: 'empty' }, 'No cabin has a task yet. Press C to give one some work.'));
      return;
    }
    for (const cabin of active) {
      view.append(h('section', { class: 'live-cabin', style: { '--accent': cabin.color } },
        h('header', {}, h('span', { class: 'dot', dataset: { state: cabin.status } }), h('strong', {}, cabin.name), h('span', { class: 'chip' }, MISSION_LABEL[cabin.status] || cabin.status)),
        ...cabin.agents.map((agent) => agentRow(cabin, agent))));
    }
    const recent = ctx.state.activity.slice(0, 25);
    view.append(h('h3', { class: 'eyebrow', style: { marginTop: '16px' } }, 'Recent activity'),
      h('ul', { class: 'timeline' }, recent.map((entry) => h('li', {},
        h('time', { dateTime: entry.t }, timeAgo(entry.t)), h('span', {}, entry.role ? h('b', {}, `${entry.role}: `) : null, entry.text)))));
  }

  function renderAgent() {
    const view = views.agent;
    clear(view);
    const found = selectedAgentId ? agentOf(ctx.state, selectedAgentId) : null;
    if (!found) {
      view.append(h('div', { class: 'empty' }, 'Click an agent in the office or in the Live list to see what it is doing.'));
      return;
    }
    const { agent, cabin } = found;
    const running = ['starting', 'running'].includes(cabin.status);
    const canContinue = !running && (agent.resumable || agent.isChief) && !cabin.changes && Boolean(cabin.missionId);
    const parts = [
      h('div', { class: 'who', style: { display: 'flex', alignItems: 'center', gap: '8px', margin: '10px 0 4px' } },
        h('span', { class: 'dot', dataset: { state: agent.state } }), h('h3', {}, agent.role), h('span', { class: 'chip' }, STATE_LABEL[agent.state] || agent.state)),
      h('p', { class: 'activity' }, agent.activity || '—'),
      h('dl', { class: 'detail-grid' },
        h('dt', {}, 'Cabin'), h('dd', {}, cabin.name),
        h('dt', {}, 'Model'), h('dd', {}, agent.model || '—'),
        h('dt', {}, 'Why this model'), h('dd', {}, agent.modelReason || '—'),
        h('dt', {}, 'Task'), h('dd', {}, agent.task || '—'),
        h('dt', {}, 'Tools used'), h('dd', {}, String(agent.toolCount || 0)),
        h('dt', {}, 'Tokens'), h('dd', {}, formatTokens(agent.tokens)),
        h('dt', {}, 'Started'), h('dd', {}, timeAgo(agent.startedAt))),
      agent.error ? h('div', { class: 'notice', 'data-tone': 'error' }, agent.error) : null,
      agent.result ? h('div', {}, h('div', { class: 'eyebrow', style: { margin: '8px 0 4px' } }, 'Result'), h('div', { class: 'result-box' }, agent.result)) : null,
      h('div', { class: 'row', style: { display: 'flex', gap: '8px', marginTop: '12px' } },
        h('button', { class: 'btn btn-small', type: 'button', onClick: () => ctx.focusAgent(agent.id) }, 'Zoom to agent'),
        h('button', { class: 'btn btn-small', type: 'button', onClick: () => { ctx.showLogsFor(cabin.missionId, agent.id); } }, 'View its log'),
        cabin.missionId ? h('button', { class: 'btn btn-small btn-danger', type: 'button', onClick: async () => {
          const warning = agent.isChief
            ? 'Removing the Chief stops the entire task and removes its agents from the cabin.'
            : 'Any agents delegated by this agent will also be stopped and removed.';
          if (!window.confirm(`Remove ${agent.role}? ${warning}\n\nThe task history and logs will be kept.`)) return;
          try {
            await api(`/api/missions/${encodeURIComponent(cabin.missionId)}/agents/${encodeURIComponent(agent.id)}`, { method: 'DELETE' });
            ctx.toast('Agent removal requested. The task log is kept.');
          } catch (error) { ctx.toast(error.message, 'error'); }
        } }, 'Delete agent') : null,
        running ? h('button', { class: 'btn btn-small btn-danger', type: 'button', onClick: () => ctx.stopMission(cabin) }, 'Stop this cabin\'s task') : null),
      running && ['working', 'waiting'].includes(agent.state)
        ? messageBox
        : canContinue
          ? messageBox
          : h('p', { class: 'activity', style: { marginTop: '12px' } }, running ? 'This agent has finished its part.' : cabin.changes ? 'Apply or discard the pending changes first, then you can continue this agent\'s session.' : 'This task has ended and this agent has no saved session to continue. Start a new task.'),
    ];
    messageBox.dataset.mode = canContinue ? 'continue' : 'message';
    msgEyebrow.textContent = canContinue ? 'Continue this agent\'s session' : 'Message this agent';
    msgSend.textContent = canContinue ? 'Continue' : 'Send now';
    msgText.placeholder = canContinue
      ? 'Ask a follow-up. The agent resumes with everything it did before, in the same cabin. Paste or drop screenshots here.'
      : 'Tell this agent something while it works… Paste or drop screenshots here.';
    view.append(...parts.filter(Boolean));
    if (draft.agentId !== agent.id) { draft = { text: '', agentId: agent.id }; msgText.value = ''; tray.clear(); msgNote.textContent = ''; }
    resizeMessage();
  }

  const msgText = h('textarea', { rows: 3, maxlength: 4000, 'aria-label': 'Message to the agent', placeholder: 'Tell this agent something while it works… Paste or drop screenshots here.' });
  const resizeMessage = autoSizeTextarea(msgText);
  const msgNote = h('small', { class: 'activity', role: 'status' });
  const tray = createImageTray(msgText, (text) => { msgNote.textContent = text; });
  const msgEyebrow = h('div', { class: 'eyebrow' }, 'Message this agent');
  const msgSend = h('button', { class: 'btn btn-primary btn-small', type: 'submit' }, 'Send now');
  const messageBox = h('form', { class: 'message-box' },
    msgEyebrow, msgText, tray.el,
    h('div', { class: 'row' }, tray.attachButton, msgSend), msgNote);
  msgText.addEventListener('keydown', (event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); messageBox.requestSubmit(); } });
  messageBox.addEventListener('submit', async (event) => {
    event.preventDefault();
    const found = selectedAgentId ? agentOf(ctx.state, selectedAgentId) : null;
    if (!found?.cabin.missionId || !msgText.value.trim()) return;
    const button = messageBox.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const continuing = messageBox.dataset.mode === 'continue';
      const url = found.agent.isChief
        ? `/api/cabins/${encodeURIComponent(found.cabin.id)}/command`
        : `/api/missions/${encodeURIComponent(found.cabin.missionId)}/agents/${encodeURIComponent(found.agent.id)}/${continuing ? 'continue' : 'message'}`;
      await api(url, { method: 'POST', body: { message: msgText.value, images: tray.images } });
      msgText.value = '';
      resizeMessage();
      tray.clear();
      msgNote.textContent = continuing ? 'Continuing the same task with your command…' : 'Sent. The Chief will apply it to the same task on its next step.';
    } catch (error) { msgNote.textContent = error.message; } finally { button.disabled = false; }
  });

  showTab('inbox');
  return {
    update() {
      renderInbox();
      if (tab === 'live') renderLive();
      if (tab === 'agent') renderAgent();
      if (tab === 'logs') logs.update();
      if (tab === 'agent' && selectedAgentId && !agentOf(ctx.state, selectedAgentId)) selectedAgentId = null;
    },
    select(agentId) { selectedAgentId = agentId; showTab('agent'); },
    showLogs(missionId, agentId) { showTab('logs'); void logs.show(missionId, agentId); },
    showTab,
    get tab() { return tab; },
  };
}
