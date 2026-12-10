import { useEffect, useRef, useState } from 'react';
import { api, MISSION_LABEL, shortModel } from './api.js';
import { useOfficeImages } from './office-images.js';
import { externalCabins, externalCabinView } from './office-sessions.js';

const PROVIDER = { copilot: 'GitHub Copilot', claude: 'Claude Code', librechat: 'LibreChat' };
export const busy = (cabin) => ['starting', 'running', 'review'].includes(cabin.status) || cabin.changes > 0;
const workspaceLabel = (workspace) => workspace.mode === 'local'
  ? `${(workspace.paths || [workspace.path]).length} local folder(s) (reviewed copies)${workspace.gitlab ? ' + GitLab' : ''}`
  : ({ none: 'No project files', gitlab: 'GitLab via MCP' }[workspace.mode]);

export function ImageInput({ tray, text, setText, placeholder, label, id, onSubmitKey }) {
  const picker = useRef(null);
  const textarea = useRef(null);
  useEffect(() => {
    const node = textarea.current;
    if (node && node.getClientRects().length) {
      node.style.height = 'auto';
      node.style.height = `${node.scrollHeight + node.offsetHeight - node.clientHeight}px`;
    }
  }, [text]);
  const addImages = (files, event) => {
    const images = [...files].filter((file) => file.type.startsWith('image/'));
    if (images.length) { event.preventDefault(); void tray.add(images); }
  };
  return <>
    <textarea id={id} ref={textarea} maxLength="4000" aria-label={label} placeholder={placeholder} value={text} onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onSubmitKey?.(event); } }}
      onPaste={(event) => addImages(event.clipboardData.files, event)}
      onDragOver={(event) => { if ([...event.dataTransfer.items].some((item) => item.kind === 'file')) event.preventDefault(); }}
      onDrop={(event) => addImages(event.dataTransfer.files, event)} />
    <div className="tray-wrap"><div className="tray" aria-live="polite">{tray.images.map((image, index) => <figure className="thumb" key={`${image.name}-${index}`}>
      <img src={`data:${image.mimeType};base64,${image.data}`} alt={image.name} />
      <button type="button" aria-label={`Remove ${image.name}`} onClick={() => tray.remove(index)}>×</button>
    </figure>)}</div><input ref={picker} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden tabIndex={-1}
      onChange={(event) => { void tray.add([...event.target.files]); event.target.value = ''; }} /></div>
    <button className="btn btn-small" type="button" title="Attach images (you can also paste or drop them)" onClick={() => picker.current?.click()}>📎 Attach image</button>
  </>;
}

export function CabinList({ state, sessions, selected, focusCabin, focusAgent, openDock, openReview, showSessions, toast }) {
  const [pending, setPending] = useState({});
  const act = async (key, fn) => {
    setPending((v) => ({ ...v, [key]: true }));
    try { await fn(); } catch (error) { toast(error.message, 'error'); }
    finally { setPending((v) => ({ ...v, [key]: false })); }
  };
  const button = (cabin, key, label, fn, options = {}) => <button key={key} type="button" className={`btn btn-small${options.primary ? ' btn-primary' : ''}${options.danger ? ' btn-danger' : ''}${options.on ? ' btn-on' : ''}`}
    title={options.title} aria-pressed={options.pressed} disabled={options.disabled || pending[`${cabin.id}-${key}`]}
    onClick={(event) => { event.stopPropagation(); void act(`${cabin.id}-${key}`, fn); }}>{label}</button>;
  return <>
    {!state.cabins.length && <div className="empty">No cabins yet. Add one to get started.</div>}
    {state.cabins.map((cabin) => {
      const running = ['starting', 'running'].includes(cabin.status);
      const finished = ['completed', 'failed', 'stopped', 'interrupted'].includes(cabin.status);
      const chief = cabin.agents.find((agent) => agent.isChief);
      return <article key={cabin.id} className="cabin-card" style={{ '--accent': cabin.color }} aria-current={String(selected === cabin.id)} onClick={() => focusCabin(cabin.id)}>
        <header><h3><button className="cabin-name" type="button" onClick={(event) => { event.stopPropagation(); focusCabin(cabin.id); }}>{cabin.name}</button></h3><span className="chip" data-state={cabin.status}><span className="dot" />{MISSION_LABEL[cabin.status] || cabin.status}</span></header>
        <p className="request">{cabin.request || 'Ready for work.'}</p>
        {cabin.error && <div className="notice" data-tone="error" style={{ marginTop: 8 }}>{cabin.error}</div>}
        {(cabin.warnings || []).map((warning, index) => <div key={index} className="notice" data-tone="warn" style={{ marginTop: 8 }}>⚠ {warning} See the Logs tab.</div>)}
        <div className="meta"><span className="chip">{cabin.agents.length} agent{cabin.agents.length === 1 ? '' : 's'}</span><span className="chip" title="Chief model">{cabin.chiefModel ? shortModel(cabin.chiefModel) : 'Chief: Sonnet'}</span><span className="chip">{workspaceLabel(cabin.workspace)}</span>
          {cabin.autoMode && <span className="chip" title="MCP calls are approved automatically; risky tools still ask">Auto-approve</span>}
          {cabin.provider !== 'copilot' && <span className="chip">{PROVIDER[cabin.provider]} (not runnable yet)</span>}
          {Boolean(cabin.questions) && <span className="chip" style={{ color: 'var(--waiting)' }}>? {cabin.questions}</span>}
          {Boolean(cabin.approvals) && <span className="chip" style={{ color: 'var(--review)' }}>Approvals {cabin.approvals}</span>}
          {Boolean(cabin.changes) && <span className="chip" style={{ color: 'var(--review)' }}>{cabin.changes} change{cabin.changes === 1 ? '' : 's'}</span>}
        </div>
        {cabin.summary && (finished || cabin.status === 'review') && <details onClick={(event) => event.stopPropagation()}><summary style={{ cursor: 'pointer', marginTop: 8, color: 'var(--brass-strong)' }}>Chief&apos;s summary</summary><div className="summary">{cabin.summary}</div></details>}
        <div className="actions">
          {!busy(cabin) && button(cabin, 'new', 'New task', () => openDock(cabin.id), { primary: true })}
          {running && chief && button(cabin, 'message', 'Message', () => focusAgent(chief.id), { title: 'Send the Chief an extra command for this same task' })}
          {running && button(cabin, 'auto', cabin.autoMode ? 'Auto: on' : 'Auto: off', () => {
            if (!cabin.autoMode && !window.confirm('Turn on auto mode for this task?\n\nMCP calls on this cabin\'s enabled servers (including ones that write, such as Jira comments or GitLab commits) are approved without asking. Tools that look destructive (delete, merge, approve, release…), commands and web access still ask you.')) return;
            return api(`/api/missions/${cabin.missionId}/auto`, { method: 'POST', body: { enabled: !cabin.autoMode } });
          }, { on: cabin.autoMode, pressed: Boolean(cabin.autoMode), title: cabin.autoMode ? 'Agents are approved automatically (risky tools still ask). Click to ask for every approval again.' : 'Approve MCP calls automatically from now on (risky tools, commands and web access still ask).' })}
          {running && button(cabin, 'stop', 'Stop', () => { if (window.confirm(`Stop the running task in ${cabin.name}? Agents are interrupted immediately.`)) return api(`/api/missions/${encodeURIComponent(cabin.missionId)}/stop`, { method: 'POST', body: {} }).then(() => toast('Stopping…')); }, { danger: true })}
          {Boolean(cabin.changes) && button(cabin, 'review', 'Review changes', () => openReview(cabin), { primary: true })}
          {finished && !cabin.changes && cabin.missionId && chief && button(cabin, 'continue', 'Continue', () => focusAgent(chief.id), { primary: true, title: 'Keep working in this cabin with the same Chief session' })}
          {finished && !cabin.changes && cabin.missionId && button(cabin, 'clear', 'Clear', () => api(`/api/missions/${cabin.missionId}/dismiss`, { method: 'POST', body: {} }))}
          {button(cabin, 'memory', 'Clear memory', async () => {
            if (!window.confirm(`Permanently clear memory for ${cabin.name}?\n\nThis deletes its recorded task history, logs and recorded Copilot agent sessions. This cannot be undone. Cabin settings, skills, project files and external Jira/GitLab changes are not deleted.`)) return;
            const result = await api(`/api/cabins/${encodeURIComponent(cabin.id)}/memory`, { method: 'DELETE' });
            toast(`Cleared ${result.clearedMissions} task(s); processed ${result.clearedSessions} recorded session(s).`);
          }, { danger: true, disabled: busy(cabin), title: busy(cabin) ? 'Stop the task and resolve its staged changes first' : 'Permanently delete recorded task history and agent sessions' })}
          <a className="btn btn-small" href={`/settings.html#${cabin.id}`} onClick={(event) => event.stopPropagation()}>Settings</a>
        </div>
      </article>;
    })}
    {externalCabins(sessions).length > 0 && <h3 className="eyebrow" style={{ margin: '14px 4px 6px' }}>Other Copilot apps (read-only)</h3>}
    {externalCabins(sessions).map((group) => { const view = externalCabinView(group); return <article key={view.id} className="cabin-card external" style={{ '--accent': view.color }} aria-current={String(selected === view.id)} onClick={() => focusCabin(view.id)}>
      <header><h3><button type="button" className="cabin-name" onClick={(event) => { event.stopPropagation(); focusCabin(view.id); }}>{view.name}</button></h3><span className="chip" data-state={view.waiting ? 'waiting' : view.working ? 'working' : 'idle'}><span className="dot" />{view.waiting ? 'Waiting' : view.working ? 'Working' : 'Idle'}</span></header>
      <p className="request">Copilot sessions open in this app. Read-only: answer them in the app itself.</p><div className="meta"><span className="chip">{group.sessions.length} open</span>{Boolean(view.working) && <span className="chip">{view.working} working</span>}{Boolean(view.waiting) && <span className="chip" style={{ color: 'var(--waiting)' }}>{view.waiting} waiting for you</span>}</div>
      <div className="actions"><button className="btn btn-small" type="button" onClick={(event) => { event.stopPropagation(); showSessions(); }}>See sessions</button></div>
    </article>; })}
  </>;
}

export function TaskDock({ state, dock, close, focusCabin, showLive, toast }) {
  const [id, setId] = useState('');
  const [request, setRequest] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const tray = useOfficeImages();
  const form = useRef(null);
  const cabin = state.cabins.find((entry) => entry.id === id);
  const servers = cabin?.mcpServers || [];
  const warning = cabin && (cabin.provider !== 'copilot' ? `${PROVIDER[cabin.provider]} cannot run tasks yet. Switch this cabin to GitHub Copilot in Settings.`
    : busy(cabin) ? 'This cabin is busy or has changes waiting for your review.'
      : cabin.workspace.mode === 'none' && !servers.length ? 'This cabin has no MCP servers or project folder, so its agents can only produce text answers.' : '');
  useEffect(() => {
    if (!dock) return;
    setId(dock.id); setMessage('');
    form.current?.querySelector('textarea')?.focus();
  }, [dock]);
  const submit = async (event) => {
    event.preventDefault(); if (!cabin || busy(cabin) || cabin.provider !== 'copilot' || submitting) return;
    setSubmitting(true); setMessage('');
    try {
      await api(`/api/cabins/${encodeURIComponent(id)}/missions`, { method: 'POST', body: { request, images: tray.images } });
      setRequest(''); tray.clear(); toast('The Chief is on it. Watch the cabin, or open the Live tab.'); focusCabin(id); showLive(); close();
    } catch (error) { setMessage(error.message); } finally { setSubmitting(false); }
  };
  return <section className="dock" id="task-dock" aria-label="New task" hidden={!dock}><header><div><div className="eyebrow">Give a cabin some work</div><h2>New task</h2></div><button className="btn btn-small btn-icon" id="dock-close" type="button" aria-label="Close" onClick={close}>×</button></header>
    <form id="dock-form" ref={form} onSubmit={submit}><div className="cols"><div className="field"><label htmlFor="dock-cabin">Cabin</label><select id="dock-cabin" required value={id} onChange={(event) => { setId(event.target.value); focusCabin(event.target.value); }}>{state.cabins.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}{busy(entry) ? ' (busy)' : ''}</option>)}</select></div></div>
      <div className="field" style={{ marginTop: 12 }}><label htmlFor="dock-request">What should this cabin do?</label>
        <ImageInput id="dock-request" tray={tray} text={request} setText={setRequest} label="What should this cabin do?" placeholder="For example: Complete Jira ticket ABC-123 — read it, plan the work, implement it and review the code." onSubmitKey={() => form.current?.requestSubmit()} />
        <small>The cabin&apos;s Chief plans the work, creates only the agents it needs and picks a model for each. Ctrl+Enter to start.</small></div>
      {cabin && <div className="config" id="dock-config"><span className="chip">{PROVIDER[cabin.provider]}</span><span className="chip">{cabin.chiefModel ? `Chief: ${shortModel(cabin.chiefModel)}` : 'Chief: Sonnet'}</span><span className="chip">Agents up to {cabin.maxCost} cost</span><span className="chip" title={servers.join(', ')}>{servers.length ? `MCP: ${servers.length} server${servers.length === 1 ? '' : 's'}` : 'MCP: none enabled'}</span><span className="chip" title={(cabin.workspace.paths || [cabin.workspace.path || '']).join('\n')}>{workspaceLabel(cabin.workspace)}</span><a className="chip" href={`/settings.html#${cabin.id}`}>Change</a></div>}
      <div className="foot">{(message || tray.message || warning) && <div className="notice" id="dock-message" data-tone={message || tray.message || cabin?.provider !== 'copilot' ? 'error' : 'warn'}>{message || tray.message || warning}</div>}<span style={{ flex: 1 }} /><button className="btn btn-primary" id="dock-start" type="submit" disabled={!cabin || cabin.provider !== 'copilot' || busy(cabin) || submitting || !request.trim()}>Start task</button></div>
    </form></section>;
}
