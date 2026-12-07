import { api, clear, h } from './dom.js';

const $ = (selector) => document.querySelector(selector);
let editing = null;
let skills = [];

function say(text, tone = 'ok') {
  const message = $('#skill-message');
  message.hidden = !text;
  message.textContent = text;
  message.dataset.tone = tone;
}

function reset() {
  editing = null;
  $('#skill-form').reset();
  $('#editor-title').textContent = 'New skill';
}

function render() {
  const list = clear($('#skill-list'));
  if (!skills.length) list.append(h('p', {}, 'No skills saved yet.'));
  for (const skill of skills) {
    list.append(h('article', { class: 'card' },
      h('h3', {}, skill.name),
      h('p', {}, `${skill.content.length.toLocaleString()} characters`),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', onClick: () => {
          editing = skill.id;
          $('#skill-name').value = skill.name;
          $('#skill-content').value = skill.content;
          $('#skill-file').value = '';
          $('#editor-title').textContent = 'Edit skill';
          $('#skill-name').focus();
        } }, 'Edit'),
        h('button', { type: 'button', class: 'btn btn-danger', onClick: async () => {
          if (!window.confirm(`Delete "${skill.name}"?`)) return;
          try {
            await api(`/api/skills/${encodeURIComponent(skill.id)}`, { method: 'DELETE', body: {} });
            if (editing === skill.id) reset();
            await load();
            say('Skill deleted.');
          } catch (error) { say(error.message, 'error'); }
        } }, 'Delete'))));
  }
}

async function load() {
  skills = await api('/api/skills');
  render();
}

$('#skill-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  if (!/\.md$/i.test(file.name)) { say('Choose a .md file.', 'error'); event.target.value = ''; return; }
  if (file.size > 80000) { say('The file is too large; skills are limited to 20,000 characters.', 'error'); event.target.value = ''; return; }
  try {
    const text = await file.text();
    if (text.length > 20000) throw new Error('Skills are limited to 20,000 characters.');
    $('#skill-content').value = text;
    if (!$('#skill-name').value) $('#skill-name').value = file.name.replace(/\.md$/i, '').slice(0, 100);
    say('Markdown imported. Review it before saving.');
  } catch (error) { say(error.message, 'error'); }
});

$('#skill-reset').addEventListener('click', reset);
$('#skill-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type=submit]');
  button.disabled = true;
  try {
    await api(editing ? `/api/skills/${encodeURIComponent(editing)}` : '/api/skills', {
      method: editing ? 'PUT' : 'POST',
      body: { name: $('#skill-name').value, content: $('#skill-content').value },
    });
    reset();
    await load();
    say('Skill saved. Select it in cabin settings.');
  } catch (error) { say(error.message, 'error'); } finally { button.disabled = false; }
});

load().catch((error) => say(error.message, 'error'));
