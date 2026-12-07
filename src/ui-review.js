import { api, clear, h } from './dom.js';

export function createReview(ctx) {
  const root = document.querySelector('#review');
  const files = document.querySelector('#review-files');
  const diffPane = document.querySelector('#review-diff');
  const cabinLabel = document.querySelector('#review-cabin');
  const note = document.querySelector('#review-note');
  const apply = document.querySelector('#review-apply');
  const reject = document.querySelector('#review-reject');
  let missionId = null;
  let changes = [];
  let current = null;
  const selected = new Set();

  function close() {
    root.hidden = true;
    missionId = null;
  }

  function renderDiff(change) {
    clear(diffPane);
    if (!change) {
      diffPane.append(h('div', { class: 'review-empty' }, 'Choose a file to see what changed.'));
      return;
    }
    if (change.binary) { diffPane.append(h('div', { class: 'review-empty' }, `Binary file (${change.size.toLocaleString()} bytes). Approve or reject it as a whole.`)); return; }
    if (change.status === 'deleted') { diffPane.append(h('div', { class: 'review-empty' }, 'This file would be deleted.')); return; }
    if (!change.diff) {
      diffPane.append(h('div', { class: 'review-empty' }, change.diffOmitted ? 'The diff is too large to show here. You can still approve or reject this file.' : 'No text diff is available for this file.'));
      return;
    }
    const lines = change.diff.split('\n').map((line) => {
      const kind = line.startsWith('@@') ? 'hunk' : line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : '';
      return h('div', { class: kind }, line || ' ');
    });
    diffPane.append(h('pre', { class: 'diff', tabindex: 0, 'aria-label': `Changes in ${change.path}` }, lines));
  }

  function renderFiles() {
    clear(files);
    for (const change of changes) {
      const box = h('input', { type: 'checkbox', 'aria-label': `Apply ${change.path}`, checked: selected.has(change.path) ? true : null,
        onClick: (event) => { event.stopPropagation(); if (event.currentTarget.checked) selected.add(change.path); else selected.delete(change.path); sync(); } });
      files.append(h('button', {
        class: 'file-item', type: 'button', role: 'option', 'aria-current': String(current === change),
        onClick: () => { current = change; renderFiles(); renderDiff(change); },
      }, box, h('span', { class: 'badge', dataset: { kind: change.status } }, change.status), h('span', { class: 'path', title: change.folder ? `${change.folder}\n${change.path}` : change.path }, `\u200E${change.path}${change.folder ? ` · ${change.folder}` : ''}`)));
    }
  }

  function sync() {
    apply.textContent = selected.size === changes.length ? `Apply all ${changes.length}` : `Apply selected (${selected.size})`;
    apply.disabled = selected.size === 0;
  }

  async function open(cabin) {
    missionId = cabin.missionId;
    cabinLabel.textContent = cabin.name;
    root.hidden = false;
    clear(files);
    clear(diffPane).append(h('div', { class: 'review-empty' }, 'Loading changes…'));
    note.textContent = 'Your original folders are untouched until you apply changes.';
    try {
      changes = await api(`/api/missions/${encodeURIComponent(missionId)}/changes`);
      selected.clear();
      changes.forEach((change) => selected.add(change.path));
      current = changes[0] || null;
      renderFiles();
      renderDiff(current);
      sync();
      if (!changes.length) note.textContent = 'There are no pending changes.';
    } catch (error) {
      clear(diffPane).append(h('div', { class: 'review-empty' }, error.message));
    }
  }

  async function decide(decision) {
    if (!missionId) return;
    if (decision === 'reject' && !window.confirm('Discard all staged changes? Your project folder will not be modified.')) return;
    if (decision === 'approve' && !window.confirm(`Apply ${selected.size} file change${selected.size === 1 ? '' : 's'} to the original project folder(s)?`)) return;
    apply.disabled = true;
    reject.disabled = true;
    try {
      const result = await api(`/api/missions/${encodeURIComponent(missionId)}/changes`, {
        method: 'POST', body: decision === 'approve' ? { decision, paths: [...selected] } : { decision },
      });
      if (result.conflicts?.length || result.skipped?.length) {
        ctx.toast(`${result.applied.length} applied. ${result.conflicts.length} conflict(s), ${result.skipped.length} skipped; those changes remain for review.`, 'error');
        await open({ missionId, name: cabinLabel.textContent });
      } else {
        ctx.toast(decision === 'approve' ? `Applied ${result.applied.length} file${result.applied.length === 1 ? '' : 's'} to your project folder.` : 'Changes rejected. Your folder was not modified.');
        close();
      }
    } catch (error) {
      ctx.toast(error.message, 'error');
    } finally {
      reject.disabled = false;
      sync();
    }
  }

  apply.addEventListener('click', () => decide('approve'));
  reject.addEventListener('click', () => decide('reject'));
  document.querySelector('#review-close').addEventListener('click', close);
  root.addEventListener('click', (event) => { if (event.target === root) close(); });
  window.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !root.hidden) close(); });
  return { open, close, get isOpen() { return !root.hidden; } };
}
