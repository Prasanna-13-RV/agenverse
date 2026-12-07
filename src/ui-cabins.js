import { api, autoSizeTextarea, clear, createImageTray, h, MISSION_LABEL, shortModel } from './dom.js';
import { externalCabins, externalCabinView } from './ui-external.js';

const WORKSPACE_LABEL = { none: 'No project files', local: 'Local folder (reviewed copy)', gitlab: 'GitLab via MCP' };
const workspaceLabel = (workspace) => workspace.mode === 'local'
  ? `${(workspace.paths || [workspace.path]).length} local folder(s) (reviewed copies)${workspace.gitlab ? ' + GitLab' : ''}`
  : WORKSPACE_LABEL[workspace.mode];
const PROVIDER_LABEL = { copilot: 'GitHub Copilot', claude: 'Claude Code', librechat: 'LibreChat' };
const busy = (cabin) => ['starting', 'running', 'review'].includes(cabin.status) || cabin.changes > 0;

export function createCabinList(ctx) {
  const list = document.querySelector('#cabin-list');
  const expanded = new Set();

  async function act(button, task) {
    button.disabled = true;
    try { await task(); } catch (error) { ctx.toast(error.message, 'error'); } finally { button.disabled = false; }
  }

  function card(cabin) {
    const running = ['starting', 'running'].includes(cabin.status);
    const finished = ['completed', 'failed', 'stopped', 'interrupted'].includes(cabin.status);
    const chips = [
      h('span', { class: 'chip' }, `${cabin.agents.length} agent${cabin.agents.length === 1 ? '' : 's'}`),
      h('span', { class: 'chip', title: 'Chief model' }, cabin.chiefModel ? shortModel(cabin.chiefModel) : 'Chief: Sonnet'),
      h('span', { class: 'chip' }, workspaceLabel(cabin.workspace)),
      cabin.autoMode ? h('span', { class: 'chip', title: 'MCP calls are approved automatically; risky tools still ask' }, 'Auto-approve') : null,
      cabin.provider !== 'copilot' ? h('span', { class: 'chip' }, `${PROVIDER_LABEL[cabin.provider]} (not runnable yet)`) : null,
      cabin.questions ? h('span', { class: 'chip', style: { color: 'var(--waiting)' } }, `? ${cabin.questions}`) : null,
      cabin.approvals ? h('span', { class: 'chip', style: { color: 'var(--review)' } }, `Approvals ${cabin.approvals}`) : null,
      cabin.changes ? h('span', { class: 'chip', style: { color: 'var(--review)' } }, `${cabin.changes} change${cabin.changes === 1 ? '' : 's'}`) : null,
    ];
    const stop = (event) => event.stopPropagation();
    const actions = [];
    if (!busy(cabin)) {
      actions.push(h('button', { class: 'btn btn-primary btn-small', type: 'button', onClick: (event) => { stop(event); ctx.openDock(cabin.id); } }, 'New task'));
    }
    if (running) {
      const runningChief = cabin.agents.find((agent) => agent.isChief);
      if (runningChief) actions.push(h('button', { class: 'btn btn-small', type: 'button', title: 'Send the Chief an extra command for this same task', onClick: (event) => { stop(event); ctx.focusAgent(runningChief.id); } }, 'Message'));
      actions.push(h('button', {
        class: `btn btn-small${cabin.autoMode ? ' btn-on' : ''}`, type: 'button', 'aria-pressed': String(Boolean(cabin.autoMode)),
        title: cabin.autoMode ? 'Agents are approved automatically (risky tools still ask). Click to ask for every approval again.' : 'Approve MCP calls automatically from now on (risky tools, commands and web access still ask).',
        onClick: (event) => {
          stop(event);
          if (!cabin.autoMode && !window.confirm('Turn on auto mode for this task?\n\nMCP calls on this cabin\'s enabled servers (including ones that write, such as Jira comments or GitLab commits) are approved without asking. Tools that look destructive (delete, merge, approve, release…), commands and web access still ask you.')) return;
          void act(event.currentTarget, () => api(`/api/missions/${cabin.missionId}/auto`, { method: 'POST', body: { enabled: !cabin.autoMode } }));
        },
      }, cabin.autoMode ? 'Auto: on' : 'Auto: off'));
      actions.push(h('button', { class: 'btn btn-danger btn-small', type: 'button', onClick: (event) => { stop(event); void act(event.currentTarget, () => ctx.stopMission(cabin)); } }, 'Stop'));
    }
    if (cabin.changes) {
      actions.push(h('button', { class: 'btn btn-primary btn-small', type: 'button', onClick: (event) => { stop(event); ctx.openReview(cabin); } }, 'Review changes'));
    }
    if (finished && !cabin.changes && cabin.missionId) {
      const chief = cabin.agents.find((agent) => agent.isChief);
      if (chief) actions.push(h('button', { class: 'btn btn-primary btn-small', type: 'button', title: 'Keep working in this cabin with the same Chief session', onClick: (event) => { stop(event); ctx.focusAgent(chief.id); } }, 'Continue'));
      actions.push(h('button', { class: 'btn btn-small', type: 'button', onClick: (event) => { stop(event); void act(event.currentTarget, () => api(`/api/missions/${cabin.missionId}/dismiss`, { method: 'POST', body: {} })); } }, 'Clear'));
    }
    actions.push(h('button', {
      class: 'btn btn-danger btn-small', type: 'button', disabled: busy(cabin),
      title: busy(cabin) ? 'Stop the task and resolve its staged changes first' : 'Permanently delete recorded task history and agent sessions',
      onClick: (event) => {
        stop(event);
        if (!window.confirm(`Permanently clear memory for ${cabin.name}?\n\nThis deletes its recorded task history, logs and recorded Copilot agent sessions. This cannot be undone. Cabin settings, skills, project files and external Jira/GitLab changes are not deleted.`)) return;
        void act(event.currentTarget, async () => {
          const result = await api(`/api/cabins/${encodeURIComponent(cabin.id)}/memory`, { method: 'DELETE' });
          ctx.toast(`Cleared ${result.clearedMissions} task(s); processed ${result.clearedSessions} recorded session(s).`);
        });
      },
    }, 'Clear memory'));
    actions.push(h('a', { class: 'btn btn-small', href: `/settings.html#${cabin.id}`, onClick: stop }, 'Settings'));
    const showSummary = cabin.summary && (finished || cabin.status === 'review');
    return h('article', {
      class: 'cabin-card', style: { '--accent': cabin.color }, 'aria-current': String(ctx.selectedCabinId === cabin.id),
      onClick: () => ctx.focusCabin(cabin.id),
    },
    h('header', {},
      h('h3', {}, h('button', { class: 'cabin-name', type: 'button', onClick: (event) => { stop(event); ctx.focusCabin(cabin.id); } }, cabin.name)),
      h('span', { class: 'chip', dataset: { state: cabin.status } }, h('span', { class: 'dot' }), MISSION_LABEL[cabin.status] || cabin.status)),
    h('p', { class: 'request' }, cabin.request || 'Ready for work.'),
    cabin.error ? h('div', { class: 'notice', 'data-tone': 'error', style: { marginTop: '8px' } }, cabin.error) : null,
    ...(cabin.warnings || []).map((warning) => h('div', { class: 'notice', 'data-tone': 'warn', style: { marginTop: '8px' } }, `⚠ ${warning} See the Logs tab.`)),
    h('div', { class: 'meta' }, chips),
    showSummary ? h('details', {
      open: expanded.has(cabin.id), onClick: stop,
      onToggle: (event) => { if (event.currentTarget.open) expanded.add(cabin.id); else expanded.delete(cabin.id); },
    }, h('summary', { style: { cursor: 'pointer', marginTop: '8px', color: 'var(--brass-strong)' } }, 'Chief\'s summary'), h('div', { class: 'summary' }, cabin.summary)) : null,
    h('div', { class: 'actions' }, actions));
  }

  function externalCard(group) {
    const view = externalCabinView(group);
    return h('article', {
      class: 'cabin-card external', style: { '--accent': view.color }, 'aria-current': String(ctx.selectedCabinId === view.id), onClick: () => ctx.focusCabin(view.id),
    },
    h('header', {},
      h('h3', {}, h('button', { class: 'cabin-name', type: 'button', onClick: (event) => { event.stopPropagation(); ctx.focusCabin(view.id); } }, view.name)),
      h('span', { class: 'chip', dataset: { state: view.waiting ? 'waiting' : view.working ? 'working' : 'idle' } }, h('span', { class: 'dot' }), view.waiting ? 'Waiting' : view.working ? 'Working' : 'Idle')),
    h('p', { class: 'request' }, 'Copilot sessions open in this app. Read-only: answer them in the app itself.'),
    h('div', { class: 'meta' }, [
      h('span', { class: 'chip' }, `${group.sessions.length} open`),
      view.working ? h('span', { class: 'chip' }, `${view.working} working`) : null,
      view.waiting ? h('span', { class: 'chip', style: { color: 'var(--waiting)' } }, `${view.waiting} waiting for you`) : null,
    ]),
    h('div', { class: 'actions' }, h('button', { class: 'btn btn-small', type: 'button', onClick: (event) => { event.stopPropagation(); ctx.showPanel('right'); ctx.side.showTab('sessions'); } }, 'See sessions')));
  }

  return {
    update() {
      clear(list);
      if (!ctx.state.cabins.length) list.append(h('div', { class: 'empty' }, 'No cabins yet. Add one to get started.'));
      for (const cabin of ctx.state.cabins) list.append(card(cabin));
      const groups = ctx.external ? externalCabins(ctx.external.sessions) : [];
      if (groups.length) {
        list.append(h('h3', { class: 'eyebrow', style: { margin: '14px 4px 6px' } }, 'Other Copilot apps (read-only)'));
        for (const group of groups) list.append(externalCard(group));
      }
    },
  };
}

export function createTaskDock(ctx) {
  const dock = document.querySelector('#task-dock');
  const select = document.querySelector('#dock-cabin');
  const request = document.querySelector('#dock-request');
  const resizeRequest = autoSizeTextarea(request);
  const config = document.querySelector('#dock-config');
  const message = document.querySelector('#dock-message');
  const start = document.querySelector('#dock-start');
  const form = document.querySelector('#dock-form');
  const tray = createImageTray(request, (text) => { if (text) setMessage(text); else if (message.dataset.tone === 'error' && /image/i.test(message.textContent)) setMessage(''); });
  request.closest('.field').after(tray.el);
  start.before(tray.attachButton);

  function setMessage(text, tone = 'error') {
    message.hidden = !text;
    message.textContent = text || '';
    message.dataset.tone = tone;
  }

  function renderConfig() {
    clear(config);
    const cabin = ctx.state.cabins.find((entry) => entry.id === select.value);
    if (!cabin) { start.disabled = true; return; }
    const servers = cabin.mcpServers.length ? cabin.mcpServers.map((name) => name.replace(/^com\.worldline\//, '')) : [];
    config.append(
      h('span', { class: 'chip' }, PROVIDER_LABEL[cabin.provider]),
      h('span', { class: 'chip' }, cabin.chiefModel ? `Chief: ${shortModel(cabin.chiefModel)}` : 'Chief: Sonnet'),
      h('span', { class: 'chip' }, `Agents up to ${cabin.maxCost} cost`),
      h('span', { class: 'chip', title: servers.join(', ') }, servers.length ? `MCP: ${servers.length} server${servers.length === 1 ? '' : 's'}` : 'MCP: none enabled'),
      h('span', { class: 'chip', title: (cabin.workspace.paths || [cabin.workspace.path || '']).join('\n') }, workspaceLabel(cabin.workspace)),
      h('a', { href: `/settings.html#${cabin.id}`, class: 'chip' }, 'Change'));
    if (cabin.provider !== 'copilot') setMessage(`${PROVIDER_LABEL[cabin.provider]} cannot run tasks yet. Switch this cabin to GitHub Copilot in Settings.`);
    else if (busy(cabin)) setMessage('This cabin is busy or has changes waiting for your review.', 'warn');
    else if (cabin.workspace.mode === 'none' && !cabin.mcpServers.length) setMessage('This cabin has no MCP servers or project folder, so its agents can only produce text answers.', 'warn');
    else setMessage('');
    start.disabled = cabin.provider !== 'copilot' || busy(cabin);
  }

  function fill() {
    const previous = select.value;
    select.replaceChildren(...ctx.state.cabins.map((cabin) => h('option', { value: cabin.id }, `${cabin.name}${busy(cabin) ? ' (busy)' : ''}`)));
    if (ctx.state.cabins.some((cabin) => cabin.id === previous)) select.value = previous;
  }

  const controller = {
    open(cabinId) {
      fill();
      const target = cabinId || ctx.selectedCabinId || ctx.state.cabins.find((cabin) => !busy(cabin))?.id || ctx.state.cabins[0]?.id;
      if (target) select.value = target;
      dock.hidden = false;
      renderConfig();
      resizeRequest();
      request.focus();
    },
    close() { dock.hidden = true; },
    get isOpen() { return !dock.hidden; },
    update() {
      if (dock.hidden) return;
      const value = select.value;
      fill();
      select.value = value;
      renderConfig();
    },
  };

  select.addEventListener('change', () => { ctx.focusCabin(select.value); renderConfig(); });
  document.querySelector('#dock-close').addEventListener('click', controller.close);
  request.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); form.requestSubmit(); }
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    start.disabled = true;
    try {
      await api(`/api/cabins/${encodeURIComponent(select.value)}/missions`, { method: 'POST', body: { request: request.value, images: tray.images } });
      request.value = '';
      resizeRequest();
      tray.clear();
      ctx.toast('The Chief is on it. Watch the cabin, or open the Live tab.');
      ctx.focusCabin(select.value);
      ctx.showLive();
      controller.close();
    } catch (error) {
      setMessage(error.message);
    } finally {
      renderConfig();
    }
  });
  return controller;
}
