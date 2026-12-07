import { api, clear, h } from './dom.js';

const $ = (selector) => document.querySelector(selector);
const message = $('#page-message');
let models = [];
let servers = [];
let cabins = [];
let skills = [];
let defaultChiefModel = null;

function say(text, tone = 'ok') {
  message.hidden = !text;
  message.textContent = text || '';
  message.dataset.tone = tone;
}

function setStatus(key, state, text) {
  const node = $(`#status-${key}`);
  node.dataset.state = state;
  node.lastElementChild.textContent = text;
}

function renderModels() {
  const grid = $('#model-grid');
  clear(grid);
  for (const model of models) {
    grid.append(h('div', { class: 'model-item' }, h('span', {}, model.name || model.id), model.costTier ? h('span', { class: 'cost', dataset: { cost: model.costTier } }, model.costTier) : null));
  }
}

async function loadModels(refresh) {
  const result = await api(`/api/copilot/models${refresh ? '?refresh=1' : ''}`);
  models = result.models;
  setStatus('copilot', result.connected ? 'done' : 'failed', result.message || (result.connected ? 'Connected' : 'Not connected'));
  renderModels();
  renderDefaultModel();
  renderCabins();
}

function renderDefaultModel() {
  const select = $('#default-chief');
  select.replaceChildren(h('option', { value: '' }, 'Sonnet — best available Sonnet model'),
    ...models.map((model) => h('option', { value: model.id }, model.name || model.id)));
  if (defaultChiefModel && !models.some((model) => model.id === defaultChiefModel)) {
    select.append(h('option', { value: defaultChiefModel }, `${defaultChiefModel} (not currently available)`));
  }
  select.value = defaultChiefModel || '';
}

function cabinCard(cabin) {
  const form = h('form', { class: 'cabin-settings', id: cabin.id, style: { '--accent': cabin.color } });
  const name = h('input', { type: 'text', maxlength: 40, value: cabin.name, required: true, id: `${cabin.id}-name` });
  const provider = h('select', { id: `${cabin.id}-provider` },
    h('option', { value: 'copilot' }, 'GitHub Copilot'), h('option', { value: 'claude' }, 'Claude Code (cannot run tasks yet)'), h('option', { value: 'librechat' }, 'LibreChat (cannot run tasks yet)'));
  provider.value = cabin.provider;
  const chief = h('select', { id: `${cabin.id}-chief` }, h('option', { value: '' }, 'Default — best available Sonnet model'),
    ...models.map((model) => h('option', { value: model.id }, `${model.name || model.id}${model.costTier ? ` · ${model.costTier}` : ''}`)));
  if (cabin.chiefModel && !models.some((model) => model.id === cabin.chiefModel)) chief.append(h('option', { value: cabin.chiefModel }, `${cabin.chiefModel} (not currently available)`));
  chief.value = cabin.chiefModel || '';
  const cost = h('select', { id: `${cabin.id}-cost` }, ['low', 'medium', 'high'].map((tier) => h('option', { value: tier }, tier === 'low' ? 'Low only — cheapest' : tier === 'medium' ? 'Up to medium' : 'Any model')));
  cost.value = cabin.maxCost;
  const chiefMode = h('select', { id: `${cabin.id}-mode` }, h('option', { value: 'delegate' }, 'Delegating — plans, creates agents, reviews (recommended)'), h('option', { value: 'hands-on' }, 'Hands-on — may also use tools itself'));
  chiefMode.value = cabin.chiefMode || 'delegate';
  const sameHost = servers.reduce((all, server) => ({ ...all, [server.host]: (all[server.host] || 0) + 1 }), {});
  const mcpBoxes = [...servers].sort((a, b) => String(a.host).localeCompare(String(b.host))).map((server) => {
    const box = h('input', { type: 'checkbox', value: server.name, checked: cabin.mcpServers.includes(server.name) ? true : null });
    const duplicate = server.host && sameHost[server.host] > 1 ? ` · ${sameHost[server.host]} entries share this address, enable only one` : '';
    return h('label', { class: 'check' }, box, h('span', {}, server.name.replace(/^com\.worldline\//, ''), h('small', {}, `${server.type}${server.host ? ` · ${server.host}` : ''}${server.hasCredentials ? ' · saved credentials' : ' · sign-in via Copilot'}${duplicate}`)));
  });
  const skillBoxes = skills.map((skill) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', value: skill.id, checked: (cabin.skillIds || []).includes(skill.id) ? true : null }),
    h('span', {}, skill.name)));
  const readOnly = h('input', { type: 'checkbox', checked: cabin.autoApproveReadOnlyMcp ? true : null });
  const autoMode = h('input', { type: 'checkbox', checked: cabin.autoMode ? true : null });
  const shell = h('input', { type: 'checkbox', checked: cabin.allowShell ? true : null });
  const local = h('input', { type: 'checkbox', checked: cabin.workspace.mode === 'local' });
  const gitlab = h('input', { type: 'checkbox', checked: cabin.workspace.mode === 'gitlab' || cabin.workspace.gitlab === true });
  const locations = [
    h('label', { class: 'check' }, local, h('span', {}, 'Folders on this computer', h('small', {}, 'Agents work on copies; you review changes before applying them.'))),
    h('label', { class: 'check' }, gitlab, h('span', {}, 'GitLab (via MCP)', h('small', {}, 'Guides agents to use branches. Enable a GitLab MCP server above; MCP access and writes follow the server and approval settings even when this option is off.'))),
  ];
  const folderList = h('div');
  const addFolder = (value = '') => {
    const folder = h('input', { type: 'text', maxlength: 1024, value, placeholder: 'C:\\Projects\\my-app', 'aria-label': 'Project folder' });
    const browse = h('button', { class: 'btn btn-small', type: 'button', onClick: async () => {
      browse.disabled = true;
      try {
        const picked = await api(`/api/cabins/${encodeURIComponent(cabin.id)}/workspace/pick`, { method: 'POST', body: {} });
        if (picked.path) folder.value = picked.path;
      } catch (error) { say(error.message, 'error'); } finally { browse.disabled = false; }
    } }, 'Browse…');
    const row = h('div', { style: { display: 'flex', gap: '8px', marginBottom: '8px' } }, folder, browse,
      h('button', { class: 'btn btn-small', type: 'button', onClick: () => { row.remove(); if (!folderList.children.length) addFolder(); } }, 'Remove'));
    folderList.append(row);
  };
  for (const path of cabin.workspace.paths || [cabin.workspace.path || '']) addFolder(path);
  const folderRow = h('div', { class: 'field' }, h('label', {}, 'Project folders'), folderList,
    h('button', { class: 'btn btn-small', type: 'button', onClick: () => { if (folderList.children.length < 10) addFolder(); else say('Choose at most 10 project folders.', 'error'); } }, 'Add folder'),
    h('small', {}, 'Folders must not overlap. Secrets (.env, keys), node_modules and .git are not copied.'),
    h('label', { class: 'check' }, shell, h('span', {}, 'Let agents run commands (tests, builds)', h('small', {}, 'Commands are NOT confined to the copy and can reach anything your account can. Each one asks you first. Off by default.'))));
  const syncFolder = () => { folderRow.hidden = !local.checked; };
  form.addEventListener('change', syncFolder);

  const save = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save cabin');
  const remove = h('button', { class: 'btn btn-danger', type: 'button', onClick: async () => {
    if (!window.confirm(`Remove ${cabin.name}? Its history stays on disk.`)) return;
    try { await api(`/api/cabins/${encodeURIComponent(cabin.id)}`, { method: 'DELETE' }); await load(); say(`${cabin.name} removed.`); } catch (error) { say(error.message, 'error'); }
  } }, 'Remove');
  form.append(
    h('header', {}, h('h3', {}, cabin.name), h('span', { class: 'chip' }, cabin.provider === 'copilot' ? 'Runs on Copilot' : 'Cannot run tasks')),
    h('div', { class: 'grid-2' },
      h('div', {},
        h('div', { class: 'field' }, h('label', { for: name.id }, 'Cabin name'), name),
        h('div', { class: 'field' }, h('label', { for: provider.id }, 'Provider'), provider),
        h('div', { class: 'field' }, h('label', { for: chief.id }, 'Chief model'), chief, h('small', {}, 'The Chief plans, delegates and reviews. Use a strong model here.')),
        h('div', { class: 'field' }, h('label', { for: cost.id }, 'Most expensive model agents may use'), cost, h('small', {}, 'The Chief picks the cheapest model that fits each task, never above this.')),
        h('div', { class: 'field' }, h('label', { for: `${cabin.id}-mode` }, 'How the Chief works'), chiefMode, h('small', {}, 'Delegating: the Chief only plans, creates agents and reviews, so every piece of work is done by a visible agent on a model it chooses.'))),
      h('div', {},
        h('fieldset', {}, h('legend', {}, 'MCP servers this cabin may use'),
          servers.length ? h('div', { class: 'server-list' }, mcpBoxes) : h('div', { class: 'notice' }, 'No MCP servers were found in your Copilot configuration.'),
          h('label', { class: 'check' }, readOnly, h('span', {}, 'Allow read-only MCP calls without asking', h('small', {}, 'Calls that change data (creating a branch, commenting) always ask you.'))),
          h('label', { class: 'check' }, autoMode, h('span', {}, 'Auto mode: approve MCP calls automatically', h('small', {}, 'Every task in this cabin starts with auto mode on: calls on the servers above are approved without asking, including ones that write (Jira comments, GitLab commits). Tools that look destructive (delete, merge, approve, release…), commands, web access and anything outside the project copy still ask. You can switch it off during a task.')))),
        h('fieldset', {}, h('legend', {}, 'Skills for this cabin'),
          skillBoxes.length ? h('div', { class: 'server-list' }, skillBoxes) : h('p', {}, 'No skills yet. Create one in the Skills tab.'),
          h('small', {}, 'Selected skills are shared with the Chief and every agent. Changes apply to the next task or continuation.'),
          h('p', {}, h('a', { href: '/skills.html' }, 'Manage skills'))),
        h('fieldset', {}, h('legend', {}, 'Where may agents make changes?'), locations, h('small', {}, 'Select either or both. With neither selected, agents deliver text and use MCP tools only.'), folderRow))),
    h('div', { class: 'row', style: { display: 'flex', gap: '8px', marginTop: '8px' } }, save, remove));
  syncFolder();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    save.disabled = true;
    try {
      const mode = local.checked ? 'local' : gitlab.checked ? 'gitlab' : 'none';
      const selectedServers = mcpBoxes.map((label) => label.querySelector('input')).filter((box) => box.checked).map((box) => box.value);
      await api(`/api/cabins/${encodeURIComponent(cabin.id)}`, { method: 'PATCH', body: {
        name: name.value, provider: provider.value, chiefModel: chief.value || null, maxCost: cost.value, chiefMode: chiefMode.value,
        mcpServers: selectedServers,
        skillIds: skillBoxes.map((label) => label.querySelector('input')).filter((box) => box.checked).map((box) => box.value),
        autoApproveReadOnlyMcp: readOnly.checked, autoMode: autoMode.checked, allowShell: shell.checked,
        workspace: mode === 'local' ? { mode, paths: [...folderList.querySelectorAll('input')].map((input) => input.value), gitlab: gitlab.checked } : { mode },
      } });
      if (gitlab.checked && !selectedServers.some((entry) => /gitlab/i.test(entry))) say('Saved. Enable a GitLab MCP server for this cabin so its agents can create branches.', 'warn');
      else say(`${name.value} saved.`);
      await load();
    } catch (error) { say(error.message, 'error'); } finally { save.disabled = false; }
  });
  return form;
}

function renderCabins() {
  const holder = $('#cabin-settings');
  const focused = document.activeElement?.id;
  clear(holder);
  holder.append(...cabins.map(cabinCard));
  if (focused) document.getElementById(focused)?.focus();
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
}

async function load() {
  cabins = (await api('/api/cabins/state')).cabins;
  renderCabins();
}

async function boot() {
  try {
    const [providers, serverList, library, defaults] = await Promise.all([api('/api/providers'), api('/api/mcp/servers'), api('/api/skills'), api('/api/cabin-defaults')]);
    servers = serverList;
    skills = library;
    defaultChiefModel = defaults.chiefModel;
    renderDefaultModel();
    $('#lc-endpoint').value = providers.settings.libreChatEndpoint || '';
    $('#lc-agent').value = providers.settings.libreChatAgentName || '';
    if (providers.credentials.libreChatApiKeyConfigured) { $('#lc-key-saved').textContent = '· saved securely'; $('#lc-remove').hidden = false; }
    for (const key of ['claude', 'librechat']) {
      const result = providers.verified?.[key];
      if (result) setStatus(key, result.connected ? 'done' : 'failed', result.message);
    }
    await load();
    if (providers.verified?.copilot?.connected) await loadModels(false);
  } catch (error) { say(error.message, 'error'); }
}

$('#check-copilot').addEventListener('click', async (event) => {
  event.currentTarget.disabled = true;
  setStatus('copilot', 'working', 'Checking sign-in and models…');
  try { await loadModels(true); } catch (error) { setStatus('copilot', 'failed', error.message); } finally { event.currentTarget.disabled = false; }
});
$('#check-claude').addEventListener('click', async (event) => {
  event.currentTarget.disabled = true;
  setStatus('claude', 'working', 'Checking…');
  try { const result = await api('/api/providers/test/claude', { method: 'POST', body: {} }); setStatus('claude', result.connected ? 'done' : 'failed', result.message); } catch (error) { setStatus('claude', 'failed', error.message); } finally { event.currentTarget.disabled = false; }
});
async function saveLibreChat(extra = {}) {
  return api('/api/providers/settings', { method: 'PUT', body: { libreChatEndpoint: $('#lc-endpoint').value, libreChatAgentName: $('#lc-agent').value, libreChatApiKey: $('#lc-key').value, ...extra } });
}
$('#librechat-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  setStatus('librechat', 'working', 'Saving and checking…');
  try {
    const saved = await saveLibreChat();
    $('#lc-key').value = '';
    $('#lc-key-saved').textContent = saved.credentials.libreChatApiKeyConfigured ? '· saved securely' : '';
    $('#lc-remove').hidden = !saved.credentials.libreChatApiKeyConfigured;
    const result = await api('/api/providers/test/librechat', { method: 'POST', body: {} });
    setStatus('librechat', result.connected ? 'done' : 'failed', result.message);
  } catch (error) { setStatus('librechat', 'failed', error.message); }
});
$('#lc-remove').addEventListener('click', async () => {
  try { await saveLibreChat({ libreChatApiKey: '', removeLibreChatApiKey: true }); $('#lc-key-saved').textContent = ''; $('#lc-remove').hidden = true; setStatus('librechat', 'idle', 'Saved key removed'); } catch (error) { say(error.message, 'error'); }
});
$('#add-cabin').addEventListener('click', async () => {
  try { const cabin = await api('/api/cabins', { method: 'POST', body: {} }); await load(); say(`${cabin.name} added.`); location.hash = cabin.id; } catch (error) { say(error.message, 'error'); }
});
$('#cabin-defaults-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const result = await api('/api/cabin-defaults', { method: 'PUT', body: { chiefModel: $('#default-chief').value || null } });
    defaultChiefModel = result.chiefModel;
    say('Default model saved for new cabins.');
  } catch (error) { say(error.message, 'error'); }
});

boot();
