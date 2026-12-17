import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { collection, doc, onSnapshot, query, runTransaction, serverTimestamp, Timestamp, where } from 'firebase/firestore';
import { RemoteKeepAwake } from './RemoteKeepAwake.jsx';
import { ChainFlow } from './ChainFlow.jsx';
import { ChatThread } from './ChatThread.jsx';
import { AuthShell } from './AuthShell.jsx';
import { RemoteNeedsYou } from './RemoteNeedsYou.jsx';
import { RemoteLock, RemoteSessions } from './RemoteLaptopControls.jsx';
import { RemoteCamera } from './RemoteCamera.jsx';
import { RemoteTelegram } from './RemoteTelegram.jsx';
import { RemoteChanges } from './RemoteReview.jsx';
import { RemotePush } from './RemotePush.jsx';
import { auth, configured, db, officeId } from './remote-firebase.js';
import { MISSION_LABEL } from './api.js';
import { SummaryText } from './MissionReport.jsx';
import { appOf, clientLabel } from './office-sessions.js';
import { reportAttention, reportFacts, reportOutcome } from './report-text.js';
import './remote-office.css';

const SESSION_STATE = { working: 'Working', waiting: 'Needs you on the laptop', idle: 'Idle', closed: 'Closed' };
const statusLabel = (status) => MISSION_LABEL[status] || status;

// The finished task's report: outcome first, then facts, then the full text on demand.
function RemoteReport({ status, report }) {
  const outcome = reportOutcome(report.summary) || (status === 'failed' ? report.error : '');
  const attention = reportAttention(report.summary);
  return <div className="remote-report" data-status={status}>
    <p className="remote-report-head">{status === 'failed' ? '⚠ Task failed' : status === 'review' ? '📄 Done — review the changes on the laptop' : status === 'stopped' ? '■ Stopped' : '✓ Task complete'}</p>
    {outcome && <p>{outcome}</p>}
    {attention.length > 0 && <p className="remote-report-attention">⚑ {attention[0]}</p>}
    <div className="chip-row">{reportFacts(report).map((fact) => <span key={fact} className="fact">{fact}</span>)}</div>
    {report.summary && <details className="how"><summary>Full report</summary><SummaryText text={report.summary} /></details>}
  </div>;
}

const emptyState = { cabins: [] };
const defaultSettings = { show3d: true, compact: false, defaultCabin: '', alerts: true };
const templates = [
  ['🐞', 'Fix a bug', 'Find and fix the bug where '],
  ['🧪', 'Run tests', 'Run the test suite, explain any failures and fix them.'],
  ['🔎', 'Review code', 'Review the latest changes and list risks or improvements.'],
  ['📝', 'Summarize', 'Summarize what this project does and how it is structured.'],
];
const awakeLabel = { active: 'Awake', starting: 'Waking…', sleeping: 'Sleeping', error: 'Error', disabled: 'Off' };

function loadRecent() {
  try { return JSON.parse(localStorage.getItem('agenverse.recent') || '[]').slice(0, 5); }
  catch { return []; }
}

function loadSettings() {
  try { return { ...defaultSettings, ...JSON.parse(localStorage.getItem('agenverse.phone') || '{}') }; }
  catch { return defaultSettings; }
}
const messages = {
  queued: 'Prompt submitted; waiting for the laptop.',
  claimed: 'Laptop received the prompt. Starting the task…',
  started: 'Task started on the laptop.',
  rejected: 'The task could not start or expired. Check the laptop before trying again.',
};

export function OfficeScene({ state }) {
  const node = useRef(null);
  const scene = useRef(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let instance;
    import('./main.js').then(({ mountOffice }) => mountOffice(node.current, () => {}, () => {}))
      .then((result) => {
        instance = result;
        if (!active) { result.dispose(); return; }
        scene.current = result;
        setReady(true);
      }).catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; scene.current = null; instance?.dispose(); };
  }, []);
  // Android Studio / VS Code / CLI sessions on the laptop get their own cabins, just like on the desktop.
  useEffect(() => { if (ready) scene.current?.update(state, state.sessions || []); }, [state, ready]);
  return <div className="remote-scene-wrap"><div className="remote-scene" ref={node} role="img" aria-label="3D office" />
    {error && <p role="alert">The 3D office could not start: {error}</p>}</div>;
}

function SignedInOffice({ user }) {
  const [state, setState] = useState(emptyState);
  const [fresh, setFresh] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [cabinId, setCabinId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const receipt = useRef(null);
  const receiptTimer = useRef(null);
  const [accessRequests, setAccessRequests] = useState([]);
  const [accessError, setAccessError] = useState('');
  const [tab, setTab] = useState('office');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef(null);
  const [installPrompt, setInstallPrompt] = useState(null);

  
  useEffect(() => {
    const capture = (event) => { event.preventDefault(); setInstallPrompt(event); };
    const close = (event) => {
      if (event.key === 'Escape') {
        menuButton.current?.focus();
        setMenuOpen(false);
      }
    };
    window.addEventListener('beforeinstallprompt', capture);
    window.addEventListener('keydown', close);
    return () => { window.removeEventListener('beforeinstallprompt', capture); window.removeEventListener('keydown', close); };
  }, []);
  const [chatSelected, setChatSelected] = useState(null);
  const [seenChat, setSeenChat] = useState(0);
  const chatEnd = useRef(null);
  const [settings, setSettings] = useState(loadSettings);
  const [recent, setRecent] = useState(loadRecent);
  const promptBox = useRef(null);
  const updateSettings = (change) => setSettings((old) => {
    const next = { ...old, ...change };
    try { localStorage.setItem('agenverse.phone', JSON.stringify(next)); } catch { /* storage unavailable */ }
    return next;
  });
  useEffect(() => {
    const ref = doc(db, 'agenverseRemote', officeId, 'state', 'current');
    const unsubscribe = onSnapshot(ref, { includeMetadataChanges: true }, (result) => {
      setState(result.data() || emptyState);
      setFresh(result.exists() && !result.metadata.fromCache);
      setError('');
    }, (failure) => { setFresh(false); setError(`Unable to receive office state: ${failure.message}`); });
    const timer = setInterval(() => setNow(Date.now()), 2000);
    return () => { unsubscribe(); clearInterval(timer); receipt.current?.(); clearTimeout(receiptTimer.current); };
  }, []);

  useEffect(() => {
    const requests = query(collection(db, 'agenverseRemote', officeId, 'accessRequests'), where('status', '==', 'pending'));
    return onSnapshot(requests, (result) => {
      setAccessRequests(result.docs.map((entry) => ({ id: entry.id, ...entry.data() })));
      setAccessError('');
    }, (failure) => setAccessError(`Unable to receive access requests: ${failure.message}`));
  }, []);

  const updatedAt = state.updatedAt?.toMillis?.() || 0;
  const online = fresh && navigator.onLine && updatedAt > 0 && now - updatedAt < 45_000;
  const cabins = state.cabins || [];
  const sessions = state.sessions || [];
  // Idle Android Studio / VS Code / CLI sessions can take a prompt; the laptop continues them on a reviewed copy.
  const sessionTargets = sessions.filter((session) => session.canPrompt).map((session) => ({
    id: `ext-${session.id}`, name: session.folder || 'session', app: clientLabel(session.client),
  }));
  const target = sessionTargets.find((entry) => entry.id === cabinId);
  useEffect(() => {
    if (!cabins.some((cabin) => cabin.id === cabinId) && !sessionTargets.some((entry) => entry.id === cabinId)) setCabinId(cabins.find((cabin) => cabin.id === settings.defaultCabin)?.id || cabins[0]?.id || '');
  }, [cabins, sessionTargets.map((entry) => entry.id).join(), cabinId, settings.defaultCabin]);

  async function submit(event) {
    event.preventDefault();
    if (pending.current || !online || !cabinId || !prompt.trim()) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    const stateRef = doc(db, 'agenverseRemote', officeId, 'state', 'current');
    const requestRef = doc(collection(db, 'agenverseRemote', officeId, 'prompts'));
    const expiresAt = Timestamp.fromMillis(Date.now() + 20_000);
    let submitted = false;
    try {
      await runTransaction(db, async (tx) => {
        const current = await tx.get(stateRef);
        const data = current.data();
        if (!data?.instanceId || !data.updatedAt || Date.now() - data.updatedAt.toMillis() >= 45_000) {
          throw new Error('The laptop is offline. Prompt was not submitted.');
        }
        tx.set(requestRef, { uid: user.uid, email: user.email, cabinId, prompt: prompt.trim(), instanceId: data.instanceId,
          status: 'queued', createdAt: serverTimestamp(), expiresAt });
      });
      submitted = true;
      const sent = prompt.trim();
      setRecent((old) => {
        const next = [sent, ...old.filter((entry) => entry !== sent)].slice(0, 5);
        try { localStorage.setItem('agenverse.recent', JSON.stringify(next)); } catch { /* storage unavailable */ }
        return next;
      });
      setPrompt('');
      setMessage(messages.queued);
      receipt.current?.();
      clearTimeout(receiptTimer.current);
      receiptTimer.current = setTimeout(() => {
        setMessage('The outcome is unconfirmed. Check the laptop before sending the prompt again.');
        setBusy(false);
      }, 30_000);
      receipt.current = onSnapshot(requestRef, (result) => {
        const status = result.data()?.status;
        if (messages[status]) setMessage(messages[status]);
        if (status === 'started' || status === 'rejected') {
          clearTimeout(receiptTimer.current);
          setBusy(false);
        }
      }, (failure) => {
        clearTimeout(receiptTimer.current);
        setBusy(false);
        setError(`Unable to follow prompt status. Check the laptop before retrying: ${failure.message}`);
      });
    } catch (failure) {
      setError(`Prompt not confirmed. Check the laptop before retrying: ${failure.message}`);
    } finally {
      pending.current = false;
      if (!submitted) setBusy(false);
    }
  }

  const pendingItems = state.pending || [];
  const attention = Array.isArray(state.pending) ? pendingItems.length : cabins.reduce((sum, cabin) => sum + (cabin.questions || 0) + (cabin.approvals || 0), 0);
  const waitingSessions = sessions.filter((session) => session.state === 'waiting').length;
  const features = state.features || {};
  const working = cabins.filter((cabin) => ['starting', 'running'].includes(cabin.status)).length
    + sessions.filter((session) => ['starting', 'running'].includes(session.task?.status)).length;
  const selectedCabin = cabins.find((cabin) => cabin.id === cabinId);
  const tabs = [['office', '🏢', 'Office'], ['chat', '💬', 'Chat'], ['send', '✍️', 'Prompt'], ['laptop', '💻', 'Laptop']];
  const menu = [...tabs, ['camera', '📷', 'Camera'], ['telegram', '✈️', 'Telegram'], ['settings', '⚙️', 'Settings']];
  const closeMenu = () => { menuButton.current?.focus(); setMenuOpen(false); };
  const go = (key) => { setTab(key); if (menuOpen) closeMenu(); window.scrollTo?.(0, 0); };
  const chatLog = selectedCabin?.chat || [];
  const totalChat = cabins.reduce((sum, cabin) => sum + (cabin.chat?.length ? cabin.chat[cabin.chat.length - 1].n : 0), 0);
  useEffect(() => { if (tab === 'chat') setSeenChat(totalChat); else if (totalChat < seenChat) setSeenChat(0); }, [tab, totalChat, seenChat]);
  useEffect(() => { setChatSelected(null); }, [cabinId]);
  useEffect(() => {
    if (tab === 'chat' && !chatSelected) chatEnd.current?.scrollIntoView?.({ block: 'end' });
  }, [tab, chatLog.length, chatSelected]);
  const unread = Math.max(0, totalChat - seenChat);
  const badgeFor = (key) => {
    const count = key === 'laptop' ? accessRequests.length + waitingSessions : key === 'office' ? pendingItems.length : key === 'chat' ? unread : 0;
    return count > 0 ? <b className="badge">{count > 99 ? '99+' : count}</b> : null;
  };
  const telegramState = features.telegram || 'off';
  const reviewHint = features.review ? 'Loading the changes…' : 'Changes are ready to review on the laptop. (To review them here, set AGENVERSE_REMOTE_REVIEW=1 on the laptop.)';
  const seenAttention = useRef(null);
  useEffect(() => {
    document.title = attention > 0 ? `(${attention}) AgenVerse` : 'AgenVerse';
    if (!updatedAt) return;
    if (seenAttention.current !== null && attention > seenAttention.current && settings.alerts) navigator.vibrate?.([120, 60, 120]);
    seenAttention.current = attention;
  }, [attention, settings.alerts, updatedAt]);
  const showNeeds = () => { setTab('office'); setTimeout(() => document.getElementById('needs-you')?.scrollIntoView?.({ behavior: 'smooth' }), 50); };
  const fillPrompt = (text) => { setPrompt(text); setTab('send'); setTimeout(() => promptBox.current?.focus(), 50); };
  const awake = state.keepAwake?.status;

  function acknowledge(request) {
    const ref = doc(db, 'agenverseRemote', officeId, 'accessRequests', request.id);
    runTransaction(db, async (tx) => {
      const current = (await tx.get(ref)).data();
      if (current?.status !== 'pending' || !current.requestedAt?.isEqual(request.requestedAt)) {
        throw new Error('The request changed. Review the latest request.');
      }
      tx.update(ref, { status: 'acknowledged' });
    }).catch((failure) => setAccessError(`Unable to acknowledge request: ${failure.message}`));
  }

  const promptForm = <form onSubmit={submit} className="card">
    <div className="field"><label htmlFor="remote-cabin">Send to</label><select id="remote-cabin" value={cabinId} onChange={(event) => setCabinId(event.target.value)} required>
      <optgroup label="AgenVerse cabins">{cabins.map((cabin) => <option value={cabin.id} key={cabin.id}>{cabin.name} — {statusLabel(cabin.status)}</option>)}</optgroup>
      {sessionTargets.length > 0 && <optgroup label="Idle sessions on the laptop">{sessionTargets.map((entry) => <option value={entry.id} key={entry.id}>{entry.app} · {entry.name}</option>)}</optgroup>}
    </select></div>
    {target && <p className="hint">Continues the {target.app} conversation in <b>{target.name}</b> with its full history, on a reviewed copy of the folder. {target.app} itself will not show this follow-up; review the changes on the laptop.</p>}
    <div className="field"><label htmlFor="remote-prompt">What should the agents do?</label><textarea id="remote-prompt" ref={promptBox} value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={4000} placeholder="Describe the task…" required /><small className="char-count">{prompt.length}/4000</small></div>
    <button className="btn btn-primary btn-block" disabled={!online || busy || !cabinId || !prompt.trim()}>{busy ? 'Sending…' : 'Send to laptop'}</button>
    {!online && <p className="hint">The laptop is offline, so prompts are paused.</p>}
    {message && <p role="status" className="banner" data-tone="ok">{message}</p>}{error && <p role="alert" className="banner" data-tone="error">{error}</p>}
  </form>;

  return <main className="remote-page" data-compact={settings.compact || undefined}>
    <header className="remote-header"><div className="brand-line">
      <button ref={menuButton} type="button" className="menu-button" aria-label="Open menu" aria-expanded={menuOpen} aria-controls="side-menu" onClick={() => setMenuOpen(true)}><span /><span /><span />{(pendingItems.length + unread + accessRequests.length + waitingSessions) > 0 && <i className="menu-dot" />}</button>
      <strong>agenverse</strong><span className="pill" data-online={online || undefined}><i />{online ? 'Online' : 'Offline'}</span></div>
      {attention > 0 && <button className="pill pill-alert" type="button" aria-label={`${attention} need${attention === 1 ? 's' : ''} you — tap to answer`} onClick={showNeeds}>🔔 {attention} need{attention === 1 ? 's' : ''} you</button>}</header>
    <div className="remote-body">
      {tab === 'office' && <>
        <section className="overview" aria-label="Overview">
          <button type="button" className="stat" onClick={() => setTab('chat')}><b>{working}</b><span>Working</span></button>
          <button type="button" className="stat" data-alert={attention > 0 || undefined} onClick={attention > 0 ? showNeeds : undefined}><b>{attention || '✓'}</b><span>{attention > 0 ? 'Need you' : 'All clear'}</span></button>
          <button type="button" className="stat" data-ok={awake === 'active' || undefined} onClick={() => setTab('laptop')}><b>{online ? (awakeLabel[awake] || 'Online') : 'Off'}</b><span>Laptop</span></button>
        </section>
        <div className="quick-actions">
          <button type="button" className="btn" onClick={() => setTab('send')}>✍️ New task</button>
          <button type="button" className="btn" onClick={() => setTab('laptop')}>🔒 Lock</button>
          <button type="button" className="btn" onClick={() => setTab('camera')}>📷 Camera</button>
          <button type="button" className="btn" onClick={() => setTab('telegram')}>✈️ Telegram{telegramState === 'paired' ? ' ✓' : ''}</button>
        </div>
        <RemoteNeedsYou db={db} officeId={officeId} user={user} pending={pendingItems} cabins={cabins} online={online} />
        {settings.show3d ? <OfficeScene state={state} /> : <div className="card"><p>3D view is off to save data and battery. Turn it on in Settings.</p></div>}
        <section className="card"><h2>Delegation flow</h2><p className="hint">{selectedCabin ? `${selectedCabin.name}: ${selectedCabin.status}` : 'No cabin yet'}</p><ChainFlow chain={selectedCabin?.chain} /></section>
        <section className="card"><h2>Cabins <small>{working} working</small></h2>
          {cabins.map((cabin) => <div key={cabin.id} className="cabin-row" data-selected={cabin.id === cabinId || undefined}>
            <button type="button" className="cabin-pick" onClick={() => setCabinId(cabin.id)}><span className="swatch" style={{ background: cabin.color }} /><strong>{cabin.name}</strong><span className="status" data-status={cabin.status}>{statusLabel(cabin.status)}</span></button>
            {cabin.report && <RemoteReport status={cabin.status} report={cabin.report} />}
            <ul className="agent-list">{cabin.agents.map((agent) => <li key={agent.id}><span>{agent.role}</span><em data-state={agent.state}>{agent.state}</em></li>)}</ul>
            {(cabin.questions > 0 || cabin.approvals > 0) && <p className="hint">Waiting for you — see Needs you above.</p>}
            {cabin.changes > 0 && (cabin.review ? <RemoteChanges db={db} officeId={officeId} user={user} online={online} review={cabin.review} /> : <p className="hint">{reviewHint}</p>)}</div>)}
          {cabins.length === 0 && <p className="hint">Waiting for the laptop to report its cabins.</p>}</section>
        {sessions.length > 0 && <section className="card"><h2>Apps on the laptop <small>{sessions.length} open</small></h2>
          {sessions.map((session) => { const task = session.task; const running = ['starting', 'running'].includes(task?.status); return <div key={session.id} className="cabin-row session-row">
            <div className="cabin-pick"><span className="swatch" style={{ background: appOf(session.client).color }} /><strong>{session.folder || 'Session'}</strong>
              <span className="status" data-status={running ? 'running' : session.state}>{running ? 'AgenVerse working' : SESSION_STATE[session.state] || session.state}</span></div>
            <p className="hint">{clientLabel(session.client)} · {session.title}</p>
            {running && <p className="hint">Follow-up: {task.request}</p>}
            {task?.report && !running && <RemoteReport status={task.status} report={task.report} />}
            {task?.changes > 0 && (task.review ? <RemoteChanges db={db} officeId={officeId} user={user} online={online} review={task.review} /> : <p className="hint">{reviewHint}</p>)}
            {session.state === 'waiting' && <p className="hint">It is waiting for an answer in {clientLabel(session.client)}. Answer it on the laptop.</p>}
            {session.canPrompt && <button type="button" className="btn btn-small" disabled={!online} onClick={() => { setCabinId(`ext-${session.id}`); setTab('send'); setTimeout(() => promptBox.current?.focus(), 50); }}>✍️ Send a prompt</button>}
          </div>; })}</section>}
      </>}
      {tab === 'chat' && <section className="card chat-card">
        <div className="chip-row" role="tablist" aria-label="Cabin">{cabins.map((cabin) => <button key={cabin.id} type="button" role="tab" className="chip" aria-selected={cabin.id === cabinId} onClick={() => setCabinId(cabin.id)}><span className="swatch" style={{ background: cabin.color }} />{cabin.name}</button>)}</div>
        <div className="chat-chain"><ChainFlow chain={selectedCabin?.chain} /></div>
        {chatLog.length === 0 && <p className="hint">{selectedCabin ? 'No messages yet. Send a prompt below and the agents\u2019 conversation will appear here.' : 'Waiting for the laptop to report its cabins.'}</p>}
        <ChatThread log={chatLog} selected={chatSelected} onSelect={setChatSelected} showChain={false} />
        <div ref={chatEnd} />
        <form className="chat-compose" onSubmit={submit}>
          <textarea aria-label={`Message ${selectedCabin?.name || 'cabin'}`} value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={4000} rows={1} placeholder={online ? 'Ask the agents…' : 'Laptop offline'} disabled={!online} />
          <button className="btn btn-primary" aria-label="Send" disabled={!online || busy || !cabinId || !prompt.trim()}>{busy ? '…' : '➤'}</button>
        </form>
        {message && <p role="status" className="banner" data-tone="ok">{message}</p>}{error && <p role="alert" className="banner" data-tone="error">{error}</p>}
        <p className="hint">Latest messages only. Full logs and tool output stay on the laptop.</p>
      </section>}
      {tab === 'send' && <>{promptForm}
        <section className="card"><h2>Quick start</h2>
          <div className="template-grid">{templates.map(([icon, label, text]) => <button key={label} type="button" className="template" onClick={() => fillPrompt(text)}><span aria-hidden="true">{icon}</span>{label}</button>)}</div>
          {recent.length > 0 && <><h3 className="sub">Recent</h3><ul className="recent-list">{recent.map((entry) => <li key={entry}><button type="button" onClick={() => fillPrompt(entry)}>{entry}</button></li>)}</ul></>}
          <p className="hint">Approvals and questions appear on the Office tab. File changes are reviewed on the laptop.</p></section></>}
      <section className="card" hidden={tab !== 'laptop'} style={{ order: 1 }}><RemoteKeepAwake db={db} officeId={officeId} instanceId={state.instanceId} online={online} status={state.keepAwake} /></section>
      {tab === 'camera' && <RemoteCamera db={db} officeId={officeId} user={user} online={online} features={features} />}
      {tab === 'telegram' && <RemoteTelegram db={db} officeId={officeId} user={user} online={online} features={features} />}
      {tab === 'laptop' && <>
        <section className="card laptop-hero" style={{ order: 0 }} data-online={online || undefined}>
          <span className="laptop-icon" aria-hidden="true">💻</span>
          <div><h2>{online ? 'Laptop is online' : 'Laptop is offline'}</h2>
            <p className="hint">Last update {updatedAt ? new Date(updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'never'} · Power: {awakeLabel[awake] || 'Normal'}</p></div></section>
        <section className="card" style={{ order: 0 }}><RemoteLock db={db} officeId={officeId} user={user} online={online} available={features.lock !== false} /></section>
        <section className="card" style={{ order: 2 }}><RemoteSessions sessions={sessions} /></section>
        <section className="card" style={{ order: 2 }}><h2>Access requests</h2>
          <p className="hint">Approving does not unlock Windows. Only someone with Windows credentials can unlock the laptop.</p>
          {accessRequests.length === 0 && <p>No pending requests.</p>}
          {accessRequests.map((request) => <div key={request.id} className="cabin-row"><p>Access requested by account {request.uid}.</p>
            <button className="btn btn-small" type="button" onClick={() => acknowledge(request)}>Acknowledge</button></div>)}
          {accessError && <p role="alert" className="banner" data-tone="error">{accessError}</p>}</section>
      </>}
      {tab === 'settings' && <>
        <RemotePush db={db} officeId={officeId} user={user} features={features} />
        <section className="card"><h2>Account</h2><p>{user.email}</p><p className="hint">Office: {officeId}</p>
          <button className="btn btn-block" type="button" onClick={() => signOut(auth).catch((failure) => setError(failure.message))}>Sign out</button></section>
        <section className="card"><h2>Preferences</h2>
          <label className="check"><input type="checkbox" checked={settings.show3d} onChange={(event) => updateSettings({ show3d: event.target.checked })} /><span>Show the 3D office</span></label>
          <label className="check"><input type="checkbox" checked={settings.compact} onChange={(event) => updateSettings({ compact: event.target.checked })} /><span>Compact layout</span></label>
          <label className="check"><input type="checkbox" checked={settings.alerts} onChange={(event) => updateSettings({ alerts: event.target.checked })} /><span>Vibrate when agents need me</span></label>
          <div className="field"><label htmlFor="default-cabin">Default cabin</label><select id="default-cabin" value={settings.defaultCabin} onChange={(event) => updateSettings({ defaultCabin: event.target.value })}>
            <option value="">First cabin</option>{cabins.map((cabin) => <option key={cabin.id} value={cabin.id}>{cabin.name}</option>)}</select></div>
          <p className="hint">Saved on this phone only.</p></section>
      </>}
    </div>
    <nav className="bottom-nav" aria-label="Main">{tabs.map(([key, icon, label]) => <button key={key} type="button" aria-current={tab === key ? 'page' : undefined} onClick={() => go(key)}><span aria-hidden="true">{icon}</span>{label}{badgeFor(key)}</button>)}</nav>
    {menuOpen && <div className="menu-scrim" onClick={closeMenu} />}
    <aside id="side-menu" className="side-menu" data-open={menuOpen || undefined} aria-label="Menu" inert={!menuOpen}>
      <div className="side-menu-head"><div><strong>agenverse</strong><p className="hint">{user.email}</p></div>
        <button type="button" className="menu-close" aria-label="Close menu" onClick={closeMenu}>✕</button></div>
      <nav aria-label="All sections">{menu.map(([key, icon, label]) => <button key={key} type="button" className="side-item" aria-current={tab === key ? 'page' : undefined} onClick={() => go(key)}>
        <span aria-hidden="true">{icon}</span>{label}
        {key === 'telegram' && <em className="side-tag" data-on={telegramState === 'paired' || undefined}>{telegramState === 'paired' ? 'On' : telegramState === 'ready' ? 'Connect' : telegramState === 'unreachable' ? 'Blocked' : telegramState === 'rejected' ? 'Error' : 'Setup'}</em>}
        {key === 'camera' && features.camera && <em className="side-tag" data-on={features.cameraReady || undefined}>{features.cameraReady ? 'Ready' : 'Off'}</em>}
        {badgeFor(key)}</button>)}</nav>
      <div className="side-menu-foot">
        {installPrompt && <button type="button" className="btn btn-primary btn-block" onClick={() => { installPrompt.prompt(); setInstallPrompt(null); setMenuOpen(false); }}>📲 Install app</button>}
        <button type="button" className="btn btn-block" onClick={() => signOut(auth).catch((failure) => setError(failure.message))}>Sign out</button>
        <p className="hint">{online ? '🟢 Laptop online' : '⚪ Laptop offline'} · Office {officeId}</p></div>
    </aside>
  </main>;
}

export function RemoteOffice() {
  const [user, setUser] = useState(undefined);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!auth) return undefined;
    return onAuthStateChanged(auth, setUser, (failure) => setError(failure.message));
  }, []);
  async function login(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try { await signInWithEmailAndPassword(auth, email, password); setPassword(''); }
    catch (failure) { setError(`Sign-in failed: ${failure.message}`); }
    finally { setBusy(false); }
  }
  if (!configured) return <main className="remote-panel"><h1>Remote office is not configured</h1><p>Set the Firebase and office build variables before publishing.</p></main>;
  if (user === undefined) return <main className="remote-panel">Checking sign-in…{error && <p role="alert">{error}</p>}</main>;
  if (user) return <SignedInOffice user={user} />;
  return <AuthShell eyebrow="YOUR OFFICE, ANYWHERE" title="Welcome back.">
    <form onSubmit={login}>
      <p className="auth-description">Sign in to connect with your office from your phone.</p>
      <div className="field"><label htmlFor="remote-email">Worldline email</label><input id="remote-email" type="email" autoComplete="username" placeholder="you@worldline.com" value={email} onChange={(event) => setEmail(event.target.value)} required /></div>
      <div className="field"><label htmlFor="remote-password">Password</label><input id="remote-password" type="password" autoComplete="current-password" placeholder="Enter your password" value={password} onChange={(event) => setPassword(event.target.value)} required /></div>
      <button className="btn btn-primary" disabled={busy}>{busy ? 'Signing in…' : 'Enter the office'} <span aria-hidden="true">→</span></button>
      <p className="auth-footnote">New here? Create your account on the laptop, then sign in to request access.</p>
      {error && <p id="login-message" role="alert">{error}</p>}
    </form>
  </AuthShell>;
}
