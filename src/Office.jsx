import { useCallback, useEffect, useRef, useState } from 'react';
import { api, useCabins } from './api.js';
import { confirmAction } from './dialogs.js';
import { createNotifier } from './notify.js';
import { CabinList, TaskDock, busy } from './OfficeCabins.jsx';
import { SideContent } from './OfficeSide.jsx';
import { Review } from './OfficeReview.jsx';
import { ReportModal } from './MissionReport.jsx';
import { externalCabins } from './office-sessions.js';
import { reportOutcome } from './report-text.js';
import { AdminLink } from './AdminLink.jsx';
import { ShareOffice } from './ShareOffice.jsx';
import { CameraRelay } from './CameraRelay.jsx';

export function OfficePage() {
  const { state, connection } = useCabins();
  return <OfficeShell state={state} connection={connection} />;
}

// The office itself. The browser page feeds it from the server. The editor extension passes `sessions` (and owns the
// connection, notifications and the review screen), so those browser-only parts switch off there.
// `incoming` is a request from the host to focus a cabin or open the task box; `connectionNotice` replaces the loading text.
export function OfficeShell({ state, connection, sessions: hostedSessions, incoming, onReview, connectionNotice }) {
  const hosted = hostedSessions !== undefined;
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 900px)').matches);
  const [polledSessions, setSessions] = useState([]);
  const sessions = hostedSessions ?? polledSessions;
  const [sessionError, setSessionError] = useState('');
  const [selectedCabin, setSelectedCabin] = useState(null);
  const [selectedAgent, setSelectedAgent] = useState(null);
  const [tab, setTab] = useState('inbox');
  const [leftOpen, setLeftOpen] = useState(() => !window.matchMedia('(max-width: 900px)').matches);
  const [rightOpen, setRightOpen] = useState(() => !window.matchMedia('(max-width: 900px)').matches);
  const [wide, setWide] = useState(false);
  const [dock, setDock] = useState(null);
  const [review, setReview] = useState(null);
  const [report, setReport] = useState(null);
  const [logTarget, setLogTarget] = useState(null);
  const [expandedSession, setExpandedSession] = useState(null);
  const [notice, setNotice] = useState(null);
  const [sceneError, setSceneError] = useState('');
  const [sceneReady, setSceneReady] = useState(false);
  const [adding, setAdding] = useState(false);
  const [notifyState, setNotifyState] = useState('off');
  const sceneNode = useRef(null);
  const scene = useRef(null);
  const scroller = useRef(null);
  const pinNodes = useRef(new Map());
  const latest = useRef({});
  const notifier = useRef(null);
  const previous = useRef(new Map());
  const toastTimer = useRef(null);
  const waiting = useRef(new Set());
  const externalPrimed = useRef(false);
  const originalTitle = useRef(document.title);
  const initialState = useRef(state);
  const toast = useCallback((text, tone = 'info') => {
    setNotice({ text, tone }); clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setNotice(null), tone === 'error' ? 7000 : 3500);
  }, []);
  const showCabins = useCallback(() => { setLeftOpen(true); if (compact) setRightOpen(false); }, [compact]);
  const showActivity = useCallback(() => { setRightOpen(true); if (compact) setLeftOpen(false); }, [compact]);
  const focusCabin = useCallback((id) => { setSelectedCabin(id); setSelectedAgent(null); if (id) { scene.current?.office.focusCabin(id); showActivity(); } if (compact) setLeftOpen(false); }, [compact, showActivity]);
  const focusAgent = useCallback((id) => {
    scene.current?.office.focusAgent(id); showActivity();
    if (String(id).startsWith('ext:')) { setSelectedCabin(`ext-${String(id).slice(4)}`); setExpandedSession({ id: String(id).slice(4) }); setTab('sessions'); }
    else {
      const cabin = [...(latest.current.state?.cabins || []), ...(latest.current.state?.sessionTasks || []).map((task) => ({ ...task, id: task.cabinId }))].find((item) => item.agents.some((agent) => agent.id === id));
      if (cabin) setSelectedCabin(cabin.id);
      setSelectedAgent(id); setTab('agent');
    }
  }, [showActivity]);
  const showLive = useCallback(() => { showActivity(); setTab('live'); }, [showActivity]);
  const showSessions = useCallback((id) => { showActivity(); setTab('sessions'); if (typeof id === 'string') { setSelectedCabin(`ext-${id}`); setExpandedSession({ id }); } else setSelectedCabin(null); }, [showActivity]);
  const showLogs = useCallback((missionId, agentId) => { showActivity(); setLogTarget({ missionId, agentId }); setTab('logs'); }, [showActivity]);
  const openDock = useCallback((id, text) => {
    const snapshot = latest.current;
    const target = id || snapshot.selectedCabin || snapshot.state?.cabins.find((cabin) => !busy(cabin))?.id || snapshot.state?.cabins[0]?.id || '';
    setDock({ id: target, key: Date.now(), text });
  }, []);
  const stopMission = useCallback(async (cabin) => {
    if (!await confirmAction(`Stop the running task in ${cabin.name}? Agents are interrupted immediately.`)) return;
    try { await api(`/api/missions/${encodeURIComponent(cabin.missionId)}/stop`, { method: 'POST', body: {} }); toast('Stopping…'); }
    catch (error) { toast(error.message, 'error'); }
  }, [toast]);
  latest.current = { state, selectedCabin, selectedAgent, dock, review: review || report, leftOpen, rightOpen, focusAgent, focusCabin, openDock, showCabins, showActivity, showSessions };

  useEffect(() => {
    const query = window.matchMedia('(max-width: 900px)');
    const change = (event) => {
      setCompact(event.matches);
      if (event.matches) { setLeftOpen(false); setRightOpen(false); setWide(false); }
    };
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);

  useEffect(() => {
    if (!hosted) {
      notifier.current = createNotifier({ onClick: (id) => {
        if (id?.startsWith('ext-')) latest.current.showSessions();
        else latest.current.focusAgent(id);
      } });
      setNotifyState(notifier.current.state);
    }
    return () => { clearTimeout(toastTimer.current); document.title = originalTitle.current; };
  }, []);
  useEffect(() => {
    if (hosted) return undefined;
    let active = true;
    const refresh = async () => {
      try {
        const result = await api('/api/external-sessions');
        if (!active) return;
        const next = result.sessions;
        for (const session of next) {
          if (session.state !== 'waiting') { waiting.current.delete(session.id); continue; }
          if (!waiting.current.has(session.id)) { waiting.current.add(session.id); if (externalPrimed.current) notifier.current?.external(session); }
        }
        externalPrimed.current = true;
        setSessions(next); setSessionError('');
      } catch (error) { if (active) setSessionError(error.message); }
    };
    void refresh();
    const timer = setInterval(refresh, 6000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (state === initialState.current || !notifier.current) return;
    notifier.current.update(state, (item) => state.cabins.find((cabin) => cabin.id === item.cabinId)?.name || item.cabinName || 'Cabin');
    const all = [...state.cabins, ...(state.sessionTasks || []).map((task) => ({ ...task, id: task.cabinId }))];
    for (const cabin of all) {
      const before = previous.current.get(cabin.id);
      if (before && before !== cabin.status && ['starting', 'running'].includes(before) && ['review', 'completed', 'failed'].includes(cabin.status)) {
        const outcome = reportOutcome(cabin.summary);
        notifier.current.finished({ ...cabin, summary: outcome || cabin.summary }, cabin.status);
        toast(`${cabin.name}: ${cabin.status === 'failed' ? 'the task failed' : 'finished'}${outcome ? ` — ${outcome.slice(0, 120)}` : ''}. Open its report in the Cabins panel.`, cabin.status === 'failed' ? 'error' : 'info');
      }
    }
    previous.current = new Map(all.map((cabin) => [cabin.id, cabin.status]));
  }, [state]);
  useEffect(() => { if (connection === 'offline') toast('Lost contact with the AgenVerse server. Retrying…', 'error'); }, [connection, toast]);
  useEffect(() => {
    let active = true;
    let instance;
    import('./main.js').then(({ mountOffice }) => mountOffice(sceneNode.current, ({ type, id }) => type === 'agent' ? latest.current.focusAgent(id) : latest.current.focusCabin(id), (office) => {
      for (const [id, node] of pinNodes.current) {
        const position = office.getAgentScreenPosition(id);
        node.style.display = position?.visible ? '' : 'none';
        if (position?.visible) { node.style.left = `${position.x}px`; node.style.top = `${position.y - 8}px`; }
      }
    })).then((result) => {
      instance = result;
      if (!active) { result.dispose(); return; }
      scene.current = result;
      setSceneReady(true);
    }).catch((error) => { if (active) setSceneError(error.message); });
    return () => { active = false; scene.current = null; instance?.dispose(); };
  }, []);
  useEffect(() => { scene.current?.update(state, sessions); }, [state, sessions, sceneReady]);
  useEffect(() => {
    if (!incoming || !sceneReady) return;
    const current = latest.current;
    if (incoming.type === 'focus') {
      current.focusCabin(incoming.cabinId);
      if (incoming.agentId) current.focusAgent(incoming.agentId); else current.showActivity();
      if (incoming.tab) setTab(incoming.tab);
    } else if (incoming.type === 'new-task') current.openDock(incoming.cabinId, incoming.text);
  }, [incoming, sceneReady]);
  useEffect(() => {
    if (selectedCabin && !state.cabins.some((cabin) => cabin.id === selectedCabin) && !externalCabins(sessions, state.sessionTasks).some((cabin) => cabin.id === selectedCabin)) setSelectedCabin(null);
  }, [state, sessions, selectedCabin]);
  useEffect(() => {
    const handler = (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const current = latest.current;
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target?.isContentEditable) {
        if (event.key === 'Escape' && current.dock) setDock(null);
        return;
      }
      if (current.review) return;
      const key = event.key.toLowerCase();
      if (key === 'c') { event.preventDefault(); current.openDock(); }
      else if (key === 'i') { event.preventDefault(); if (current.rightOpen) setRightOpen(false); else current.showActivity(); }
      else if (key === 'l') { event.preventDefault(); if (current.leftOpen) setLeftOpen(false); else current.showCabins(); }
      else if (key === 'escape' && current.dock) setDock(null);
    };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  }, []);

  const count = state.questions.length + state.approvals.length;
  const tasks = state.sessionTasks || [];
  const working = state.cabins.filter((cabin) => ['starting', 'running'].includes(cabin.status)).length + tasks.filter((task) => ['starting', 'running'].includes(task.status)).length;
  const reviews = state.cabins.filter((cabin) => cabin.changes > 0).length + tasks.filter((task) => task.changes > 0).length;
  const sessionCount = sessions.filter((session) => session.state === 'working' || session.state === 'waiting').length
    + (state.sessionTasks || []).filter((task) => ['starting', 'running'].includes(task.status)).length;
  const pins = new Map();
  for (const item of state.questions) { const entry = pins.get(item.agentId) || { q: 0, a: 0 }; entry.q++; pins.set(item.agentId, entry); }
  for (const item of state.approvals) { const entry = pins.get(item.agentId) || { q: 0, a: 0 }; entry.a++; pins.set(item.agentId, entry); }
  const toggleNotify = async () => {
    const result = await notifier.current.toggle(); setNotifyState(notifier.current.state);
    if (result === 'blocked') toast('Notifications are blocked. Allow them for this site in your browser settings, then try again.', 'error');
    else if (result === 'unsupported') toast('This browser does not support desktop notifications.', 'error');
    else if (result === 'on') toast('You will get a desktop notification when an agent needs you and this tab is in the background.');
  };
  const addCabin = async () => {
    setAdding(true);
    try { const cabin = await api('/api/cabins', { method: 'POST', body: {} }); toast(`${cabin.name} added. Open Settings to choose its model, MCP servers and project folder.`); }
    catch (error) { toast(error.message, 'error'); } finally { setAdding(false); }
  };
  return <main className="stage" data-left={leftOpen ? 'open' : 'closed'} data-right={!rightOpen ? 'closed' : wide ? 'wide' : 'open'}>
    <div id="scene" className="scene" ref={sceneNode} role="img" aria-label="3D office with AI agent cabins. Use the Cabins and Live panels for the same information in text." />
    <header className="topbar"><a className="brand" href="/" aria-label="AgenVerse office"><span className="brand-mark" aria-hidden="true"><span /><span /><span /><span /></span><span><strong>agenverse</strong><small>AI WORKFORCE OFFICE</small></span></a>
      <div className="top-status" id="top-status" aria-live="polite"><span className="chip" data-state={working ? 'working' : 'idle'}><span className="dot" />{working ? `${working} cabin${working === 1 ? '' : 's'} working` : 'All quiet'}</span>{count > 0 && <span className="chip" data-state="waiting"><span className="dot" />{count} need{count === 1 ? 's' : ''} you</span>}{reviews > 0 && <span className="chip" data-state="review"><span className="dot" />{reviews} to review</span>}</div>
      <nav className="top-actions" aria-label="Main"><button className="btn btn-primary" id="btn-new-task" type="button" aria-label="New task" onClick={() => openDock()}>＋ <span className="label">New task</span> <kbd>C</kbd></button>{!hosted && <button className="btn" id="btn-notify" type="button" aria-label="Toggle alerts" data-state={notifyState} aria-pressed={notifyState === 'on'} title={notifyState === 'on' ? 'Desktop notifications are on. Click to turn off.' : notifyState === 'blocked' ? 'Notifications are blocked for this site in your browser settings.' : notifyState === 'unsupported' ? 'This browser does not support desktop notifications.' : 'Get a desktop notification when an agent needs you.'} onClick={toggleNotify}>🔔 <span className="label">Alerts {notifyState === 'on' ? 'on' : 'off'}</span></button>}
        <button className="btn" id="btn-inbox" type="button" aria-controls="side-panel" onClick={() => { focusCabin(null); showActivity(); setTab('inbox'); }}>Inbox <span className="count" id="inbox-count" hidden={!count}>{count}</span></button>{!hosted && <><a className="btn" href="/agents.html">Agents</a><a className="btn" href="/skills.html">Skills</a><a className="btn" href="/settings.html">Settings</a><a className="btn" href="/help.html">Help</a><ShareOffice /><AdminLink /></>}<button className="btn btn-icon" id="btn-fit" type="button" title="Show all cabins (F)" aria-label="Show all cabins" onClick={() => scene.current?.office.fitAll()}>⤢</button></nav>
    </header>
    <aside className={`panel panel-left${leftOpen ? '' : ' collapsed'}`} id="cabin-panel" aria-label="Cabins"><div className="panel-head"><h2>Cabins</h2><span><button className="btn btn-small" id="btn-add-cabin" type="button" title="Add a cabin" disabled={adding} onClick={addCabin}>＋ Cabin</button><button className="btn btn-small btn-icon" id="btn-hide-left" type="button" aria-label="Hide cabins panel" title="Hide (L)" onClick={() => setLeftOpen(false)}>‹</button></span></div><div className="panel-body" id="cabin-list"><CabinList state={state} sessions={sessions} selected={selectedCabin} focusCabin={focusCabin} focusAgent={focusAgent} openDock={openDock} openReview={onReview ?? setReview} openReport={setReport} showSessions={showSessions} toast={toast} /></div></aside>
    <button className={`btn btn-small panel-handle left${leftOpen ? '' : ' show'}`} id="btn-show-left" type="button" aria-label="Show cabins panel" onClick={showCabins}>› Cabins</button>
    <aside className={`panel panel-right${rightOpen ? '' : ' collapsed'}`} id="side-panel" aria-label="Activity"><div className="activity-header"><div className="tabs" role="tablist">{[['inbox', 'Inbox'], ['live', 'Live'], ['chat', 'Chat'], ['agent', 'Agent'], ['logs', 'Logs'], ['sessions', 'Sessions']].map(([key, label]) => <button key={key} className="tab" role="tab" id={`tab-${key}`} data-tab={key} aria-selected={tab === key} type="button" title={key === 'inbox' ? 'Questions and approvals that need you' : key === 'sessions' ? 'Copilot sessions open in other apps (VS Code, Android Studio, CLI)' : undefined} onClick={() => setTab(key)}>{label}{key === 'inbox' && <span className="count" id="tab-inbox-count" hidden={!count}>{count}</span>}{key === 'sessions' && <span className="count" id="tab-sessions-count" hidden={!sessionCount}>{sessionCount}</span>}</button>)}</div><div className="activity-controls">{!compact && <button className="btn btn-small btn-icon" id="btn-wide" type="button" aria-pressed={wide} aria-label="Make the activity panel wider" title="Wider panel" onClick={() => setWide(!wide)}>↔</button>}<button className="btn btn-small btn-icon" id="btn-hide-right" type="button" aria-label="Hide activity panel" title="Hide (I)" onClick={() => setRightOpen(false)}>›</button></div></div>
      <nav className="cabin-switcher" aria-label="Filter activity by cabin"><button type="button" aria-pressed={!selectedCabin} onClick={() => focusCabin(null)}>All cabins</button>{[...state.cabins, ...externalCabins(sessions, state.sessionTasks)].map((cabin) => <button key={cabin.id} type="button" aria-pressed={selectedCabin === cabin.id} onClick={() => focusCabin(cabin.id)}>{cabin.name}</button>)}</nav>
      <div className="panel-body" id="side-body" ref={scroller} role="tabpanel"><SideContent tab={tab} state={state} selectedAgent={selectedAgent} selectedCabin={selectedCabin} focusAgent={focusAgent} showLogs={showLogs} toast={toast} stopMission={stopMission} logTarget={logTarget} sessions={sessions} sessionError={sessionError} expandedSession={expandedSession} scroller={scroller} /></div></aside>
    <button className={`btn btn-small panel-handle right${rightOpen ? '' : ' show'}`} id="btn-show-right" type="button" aria-label="Show activity panel" onClick={showActivity}>‹ Activity</button>
    <div className="pins" id="pins">{[...pins].map(([id, counts]) => { const label = [counts.q ? `? ${counts.q}` : null, counts.a ? `Approve ${counts.a}` : null].filter(Boolean).join(' · '); return <button key={id} ref={(node) => { if (node) pinNodes.current.set(id, node); else pinNodes.current.delete(id); }} className="pin" type="button" style={{ display: 'none' }} aria-label={`An agent needs you: ${label}. Click to answer.`} onClick={() => { focusAgent(id); setTab('inbox'); }}>{label}</button>; })}</div>
    <TaskDock dock={dock} state={state} close={() => setDock(null)} focusCabin={focusCabin} showLive={showLive} toast={toast} />
    {review && <Review cabin={review} close={() => setReview(null)} toast={toast} />}
    {report && !review && <ReportModal task={report} close={() => setReport(null)} onReview={report.changes ? () => { (onReview ?? setReview)(report); setReport(null); } : null} />}
    {!hosted && <CameraRelay toast={toast} />}
    {notice && <div className="toast" id="toast" role="status" aria-live="polite" data-tone={notice.tone}>{notice.text}</div>}
    {connectionNotice || ((sceneError || state === initialState.current) && <div className={`load-message${sceneError ? ' error' : ''}`} role="status">{sceneError ? `The office could not start: ${sceneError}` : 'Preparing your office…'}</div>)}
  </main>;
}
