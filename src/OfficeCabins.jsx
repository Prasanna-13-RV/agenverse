import { useEffect, useRef, useState } from 'react';
import { api, MISSION_LABEL, shortModel } from './api.js';
import { confirmAction } from './dialogs.js';
import { useOfficeImages } from './office-images.js';
import { externalCabins, externalCabinView } from './office-sessions.js';
import { ReportCard } from './MissionReport.jsx';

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

// Sends a prompt to an idle Copilot session from another app. AgenVerse forks it and works on a reviewed copy.
export function SessionPrompt({ view, toast, onSent, compact = false }) {
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(!compact);
  if (!open) {
    return <button type="button" className="btn btn-small session-prompt-open" onClick={(event) => { event.stopPropagation(); setOpen(true); }}>✍️ Send a prompt</button>;
  }
  const send = async (event) => {
    event.preventDefault(); event.stopPropagation();
    if (!text.trim() || pending) return;
    setPending(true); setNote('');
    try {
      await api(`/api/external-sessions/${encodeURIComponent(view.session.id)}/prompt`, { method: 'POST', body: { message: text } });
      setText('');
      toast(`AgenVerse is continuing the ${view.app} session in ${view.name}.`);
      onSent?.();
    } catch (error) { setNote(error.message); } finally { setPending(false); }
  };
  return <form className="session-prompt" onSubmit={send} onClick={(event) => event.stopPropagation()}>
    <textarea aria-label={`Prompt for the ${view.app} session in ${view.name}`} rows={3} maxLength={4000} value={text} autoFocus={compact}
      placeholder={`Ask the ${view.app} session to do something next…`} onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void send(event); }} />
    <div className="row"><button className="btn btn-primary btn-small" type="submit" disabled={pending || !text.trim()}>{pending ? 'Sending…' : 'Send prompt'}</button>
      {compact && <button className="btn btn-small" type="button" onClick={() => { setOpen(false); setNote(''); }}>Cancel</button>}
      <small className="activity">Keeps the full conversation. Works on a reviewed copy of the folder; {view.app} itself won&apos;t show this follow-up.</small></div>
    {note && <p className="activity" role="alert" style={{ color: '#ffd9d4' }}>{note}</p>}
  </form>;
}

const SESSION_STATE = { working: 'Working', waiting: 'Needs you there', idle: 'Idle', closed: 'Closed' };

export function CabinList({ state, sessions, selected, focusCabin, focusAgent, openDock, openReview, openReport, showSessions, toast }) {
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
      const showReport = (finished || cabin.status === 'review') && Boolean(cabin.summary || cabin.report || cabin.error);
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
        {showReport && <ReportCard status={cabin.status} summary={cabin.summary} report={cabin.report} error={cabin.error}
          onOpen={() => openReport({ ...cabin })} onReview={cabin.changes ? () => openReview(cabin) : null} />}
        <div className="actions">
          {!busy(cabin) && button(cabin, 'new', 'New task', () => openDock(cabin.id), { primary: true })}
          {running && chief && button(cabin, 'message', 'Message', () => focusAgent(chief.id), { title: 'Send the Chief an extra command for this same task' })}
          {running && button(cabin, 'auto', cabin.autoMode ? 'Auto: on' : 'Auto: off', async () => {
            if (!cabin.autoMode && !await confirmAction('Turn on auto mode for this task?\n\nMCP calls on this cabin\'s enabled servers (including ones that write, such as Jira comments or GitLab commits) are approved without asking. Tools that look destructive (delete, merge, approve, release…), commands and web access still ask you.')) return;
            return api(`/api/missions/${cabin.missionId}/auto`, { method: 'POST', body: { enabled: !cabin.autoMode } });
          }, { on: cabin.autoMode, pressed: Boolean(cabin.autoMode), title: cabin.autoMode ? 'Agents are approved automatically (risky tools still ask). Click to ask for every approval again.' : 'Approve MCP calls automatically from now on (risky tools, commands and web access still ask).' })}
          {running && button(cabin, 'stop', 'Stop', async () => { if (await confirmAction(`Stop the running task in ${cabin.name}? Agents are interrupted immediately.`)) return api(`/api/missions/${encodeURIComponent(cabin.missionId)}/stop`, { method: 'POST', body: {} }).then(() => toast('Stopping…')); }, { danger: true })}
          {Boolean(cabin.changes) && !showReport && button(cabin, 'review', 'Review changes', () => openReview(cabin), { primary: true })}
          {finished && !cabin.changes && cabin.missionId && chief && button(cabin, 'continue', 'Continue', () => focusAgent(chief.id), { primary: true, title: 'Keep working in this cabin with the same Chief session' })}
          {finished && !cabin.changes && cabin.missionId && button(cabin, 'clear', 'Clear', () => api(`/api/missions/${cabin.missionId}/dismiss`, { method: 'POST', body: {} }), { title: 'Hide this finished task from the cabin (history and logs are kept)' })}
          <details className="more" onClick={(event) => event.stopPropagation()}><summary className="btn btn-small" aria-label={`More actions for ${cabin.name}`}>⋯</summary><div className="more-menu">
            <a className="btn btn-small" href={`/settings.html#${cabin.id}`}>Settings</a>
            {button(cabin, 'memory', 'Clear memory', async () => {
              if (!await confirmAction(`Permanently clear memory for ${cabin.name}?\n\nThis deletes its recorded task history, logs and recorded Copilot agent sessions. This cannot be undone. Cabin settings, skills, project files and external Jira/GitLab changes are not deleted.`)) return;
              const result = await api(`/api/cabins/${encodeURIComponent(cabin.id)}/memory`, { method: 'DELETE' });
              toast(`Cleared ${result.clearedMissions} task(s); processed ${result.clearedSessions} recorded session(s).`);
            }, { danger: true, disabled: busy(cabin), title: busy(cabin) ? 'Stop the task and resolve its staged changes first' : 'Permanently delete recorded task history and agent sessions' })}
          </div></details>
        </div>
      </article>;
    })}
    <SessionCabins state={state} sessions={sessions} selected={selected} focusCabin={focusCabin} openReview={openReview} openReport={openReport} showSessions={showSessions} toast={toast} />
  </>;
}

// One card per Android Studio / VS Code / CLI session open on this laptop, named after its project folder.
function SessionCabins({ state, sessions, selected, focusCabin, openReview, openReport, showSessions, toast }) {
  const views = externalCabins(sessions, state.sessionTasks).map(externalCabinView);
  if (!views.length) return null;
  return <>
    <h3 className="eyebrow" style={{ margin: '14px 4px 6px' }}>Apps on this laptop</h3>
    {views.map((view) => {
      const { session, task } = view;
      const taskRunning = task && ['starting', 'running'].includes(task.status);
      const taskFinished = task && ['completed', 'failed', 'stopped', 'interrupted', 'review'].includes(task.status);
      const stateKey = taskRunning ? 'working' : session.state;
      const asCabin = task && { id: view.id, name: task.name, missionId: task.missionId, status: task.status, request: task.request, summary: task.summary, report: task.report, error: task.error, changes: task.changes };
      return <article key={view.id} className="cabin-card external" style={{ '--accent': view.color }} aria-current={String(selected === view.id)} onClick={() => focusCabin(view.id)}>
        <header><h3><button type="button" className="cabin-name" title={session.cwd || view.name} onClick={(event) => { event.stopPropagation(); focusCabin(view.id); }}>{view.name}</button></h3>
          <span className="chip" data-state={stateKey}><span className="dot" />{taskRunning ? 'AgenVerse working' : SESSION_STATE[session.state] || session.state}</span></header>
        <div className="meta" style={{ marginTop: 4 }}><span className="chip app-chip" style={{ '--accent': view.color }}>{view.app}</span>{session.updatedAt && <span className="chip">active {timeSince(session.updatedAt)}</span>}</div>
        <p className="request" title={session.title}>{session.title || 'Untitled session'}</p>
        {session.state === 'waiting' && <div className="notice" data-tone="warn" style={{ marginTop: 8 }}>It is waiting for an answer or approval in {view.app}. Answer it there.</div>}
        {taskRunning && <p className="activity" style={{ marginTop: 6 }}>Follow-up: {task.request}</p>}
        {taskFinished && <ReportCard status={task.status} summary={task.summary} report={task.report} error={task.error}
          onOpen={() => openReport(asCabin)} onReview={task.changes ? () => openReview(asCabin) : null} />}
        {view.promptable && <SessionPrompt view={view} toast={toast} compact />}
        <div className="actions">
          {taskRunning && <button className="btn btn-small btn-danger" type="button" onClick={async (event) => { event.stopPropagation(); if (await confirmAction(`Stop AgenVerse's follow-up in ${view.name}?`)) api(`/api/missions/${encodeURIComponent(task.missionId)}/stop`, { method: 'POST', body: {} }).then(() => toast('Stopping…'), (error) => toast(error.message, 'error')); }}>Stop follow-up</button>}
          {taskFinished && !task.changes && <button className="btn btn-small" type="button" onClick={(event) => { event.stopPropagation(); api(`/api/missions/${encodeURIComponent(task.missionId)}/dismiss`, { method: 'POST', body: {} }).catch((error) => toast(error.message, 'error')); }}>Clear</button>}
          <button className="btn btn-small" type="button" onClick={(event) => { event.stopPropagation(); showSessions(session.id); }}>Recent activity</button>
        </div>
      </article>;
    })}
  </>;
}

function timeSince(iso) {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  if (!Number.isFinite(minutes) || minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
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
    setId(dock.id); setMessage(''); if (dock.text) setRequest(dock.text);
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
