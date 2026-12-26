import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, formatTokens, MISSION_LABEL, shortModel, STATE_LABEL, timeAgo } from './api.js';
import { confirmAction } from './dialogs.js';
import { useOfficeImages } from './office-images.js';
import { ImageInput, SessionPrompt } from './OfficeCabins.jsx';
import { clientLabel, externalCabins, externalCabinView, folderOf } from './office-sessions.js';
import { Chat } from './OfficeChat.jsx';
import { CabinAgentTree } from './CabinAgentTree.js';
import { missionsForCabin, officeForCabin } from './office-filter.js';

function Question({ item, cabin, focusAgent, toast }) {
  const [answer, setAnswer] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const send = async (payload) => {
    setPending(true);
    try { await api(`/api/cabin-questions/${encodeURIComponent(item.id)}`, { method: 'POST', body: payload }); toast('Answer sent.'); }
    catch (failure) { setError(failure.message); setPending(false); }
  };
  return <article className="inbox-item" data-id={item.id} data-kind="question"><div className="who"><strong>{item.role} asks</strong><span className="chip">{cabin?.name || 'Cabin'}</span></div><p className="text">{item.question}</p>{item.task && <small className="activity">Working on: {item.task}</small>}
    <form onSubmit={(event) => { event.preventDefault(); if (answer.trim()) void send({ answer }); }}>
      {item.choices.length > 0 && <div className="row">{item.choices.map((choice, index) => <button key={index} className="btn btn-small choice" type="button" disabled={pending} onClick={() => send({ choiceIndex: index })}>{choice}</button>)}</div>}
      <div className="row"><input type="text" maxLength="4000" placeholder="Type your answer" aria-label="Your answer" value={answer} onChange={(event) => setAnswer(event.target.value)} /><button className="btn btn-primary btn-small" type="submit" disabled={pending}>Send</button></div><p className="activity" role="alert">{error}</p>
    </form><div className="row"><button className="btn btn-small" type="button" onClick={() => focusAgent(item.agentId)}>Show agent in office</button></div></article>;
}

function Approval({ item, cabin, focusAgent }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const decide = async (decision) => {
    setPending(true);
    try { await api(`/api/cabin-approvals/${encodeURIComponent(item.id)}`, { method: 'POST', body: { decision } }); }
    catch (failure) { setError(failure.message); setPending(false); }
  };
  return <article className="inbox-item" data-id={item.id} data-kind="approval"><div className="who"><strong>{item.role} needs approval</strong><span className="chip">{cabin?.name || 'Cabin'}</span></div><p className="text">{item.title} <span className="risk" data-risk={item.risk}>{item.risk}</span></p>{item.detail && <pre className="detail">{item.detail}</pre>}
    <div className="row"><button className="btn btn-primary btn-small" type="button" disabled={pending} onClick={() => decide('approve')}>Approve once</button><button className="btn btn-danger btn-small" type="button" disabled={pending} onClick={() => decide('reject')}>Reject</button><button className="btn btn-small" type="button" onClick={() => focusAgent(item.agentId)}>Show agent</button></div><p className="activity" role="alert">{error}</p></article>;
}

function Inbox({ state, focusAgent, toast, scoped }) {
  const items = [...state.questions.map((entry) => ({ ...entry, type: 'q' })), ...state.approvals.map((entry) => ({ ...entry, type: 'a' }))].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const counts = state.approvals.reduce((all, item) => ({ ...all, [item.risk]: (all[item.risk] || 0) + 1 }), {});
  const decideAll = async (decision) => {
    const list = state.approvals.map((item) => `• ${item.role}: ${item.title}`).slice(0, 12).join('\n');
    const text = decision === 'approve' ? `Approve all ${state.approvals.length} pending requests once?\n\n${list}${state.approvals.length > 12 ? '\n…' : ''}\n\nThis includes anything that writes data or runs commands.` : `Reject all ${state.approvals.length} pending requests?`;
    if (!await confirmAction(text)) return;
    try { const result = await api('/api/cabin-approvals', { method: 'POST', body: { decision } }); toast(`${decision === 'approve' ? 'Approved' : 'Rejected'} ${result.decided} request${result.decided === 1 ? '' : 's'}.`); } catch (error) { toast(error.message, 'error'); }
  };
  const auto = async () => {
    if (!await confirmAction('Turn on auto mode for the running task(s)?\n\nMCP calls on enabled servers will be approved automatically from now on, including ones that write. Destructive-looking tools (delete, merge, approve, release…), commands and web access still ask.')) return;
    try { for (const id of new Set(state.approvals.map((item) => item.missionId))) await api(`/api/missions/${encodeURIComponent(id)}/auto`, { method: 'POST', body: { enabled: true } }); toast('Auto mode is on.'); } catch (error) { toast(error.message, 'error'); }
  };
  return <div id="view-inbox">
    {state.approvals.length > 0 && <div className="approve-bar"><span><strong>{state.approvals.length} approval{state.approvals.length === 1 ? '' : 's'} waiting</strong><small className="activity"> {Object.entries(counts).map(([risk, count]) => `${count} ${risk}`).join(', ')}</small></span><span className="row">{!scoped && <><button className="btn btn-primary btn-small" type="button" onClick={() => decideAll('approve')}>Approve all</button><button className="btn btn-danger btn-small" type="button" onClick={() => decideAll('reject')}>Reject all</button></>}<button className="btn btn-small" type="button" title="Approve MCP calls automatically from now on" onClick={auto}>Auto mode</button></span></div>}
    {!items.length && <div className="empty">Nothing needs you right now. Questions and approval requests from any agent will appear here.</div>}
    {items.map((item) => { const cabin = state.cabins.find((entry) => entry.id === item.cabinId) || (item.cabinName ? { name: item.cabinName } : null); return item.type === 'q' ? <Question key={`q-${item.id}`} item={item} cabin={cabin} focusAgent={focusAgent} toast={toast} /> : <Approval key={`a-${item.id}`} item={item} cabin={cabin} focusAgent={focusAgent} />; })}
  </div>;
}

// Session follow-ups look like cabins to the Live and Agent views.
const taskCabins = (state) => (state.sessionTasks || []).map((task) => ({ ...task, id: task.cabinId, color: '#7cb36b' }));

function Live({ state, selectedAgent, focusAgent }) {
  const active = [...state.cabins.filter((cabin) => cabin.missionId), ...taskCabins(state)];
  if (!active.length) return <div id="view-live"><div className="empty">No cabin has a task yet. Press C to give one some work.</div></div>;
  return <div id="view-live">{active.map((cabin) => <section key={cabin.id} className="live-cabin" style={{ '--accent': cabin.color }}><header><span className="dot" data-state={cabin.status} /><strong>{cabin.name}</strong><span className="chip">{MISSION_LABEL[cabin.status] || cabin.status}</span></header>
    {cabin.agents.map((agent) => <button key={agent.id} className="agent-row" type="button" data-state={agent.state} style={{ '--depth': agent.depth }} aria-current={String(agent.id === selectedAgent)} onClick={() => focusAgent(agent.id)}><span className="dot" /><span><span className="top"><strong>{agent.role}</strong><span className="chip">{shortModel(agent.model)}</span><span className="chip">{STATE_LABEL[agent.state] || agent.state}</span></span><span className="activity">{agent.activity || (agent.state === 'done' ? (agent.result || 'Finished.').slice(0, 140) : agent.error || STATE_LABEL[agent.state])}</span></span></button>)}</section>)}
    <h3 className="eyebrow" style={{ marginTop: 16 }}>Recent activity</h3><ul className="timeline">{state.activity.slice(0, 25).map((entry, index) => <li key={index}><time dateTime={entry.t}>{timeAgo(entry.t)}</time><span>{entry.role && <b>{entry.role}: </b>}{entry.text}</span></li>)}</ul></div>;
}

function Agent({ state, selectedAgent, focusAgent, showLogs, toast, stopMission }) {
  const cabins = [...state.cabins, ...taskCabins(state)];
  return <div className="agent-view">
    {cabins.length ? cabins.map((cabin) => <section key={cabin.id} className="agent-cabin"><h3>{cabin.name}</h3><CabinAgentTree agents={cabin.agents} selectedAgentId={selectedAgent} onSelectAgent={focusAgent} /></section>) : <div className="empty">No agents in this cabin yet.</div>}
    {selectedAgent && <AgentDetails state={state} selectedAgent={selectedAgent} focusAgent={focusAgent} showLogs={showLogs} toast={toast} stopMission={stopMission} />}
    {!selectedAgent && cabins.length > 0 && <p className="activity">Select an agent to see its task, activity and available actions.</p>}
  </div>;
}

function AgentDetails({ state, selectedAgent, focusAgent, showLogs, toast, stopMission }) {
  const foundCabin = [...state.cabins, ...taskCabins(state)].find((cabin) => cabin.agents.some((agent) => agent.id === selectedAgent));
  const agent = foundCabin?.agents.find((entry) => entry.id === selectedAgent);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(false);
  const tray = useOfficeImages();
  const form = useRef(null);
  useEffect(() => { setText(''); setNote(''); tray.clear(); }, [selectedAgent]);
  if (!agent) return <div id="view-agent"><div className="empty">Click an agent in the office or in the Live list to see what it is doing.</div></div>;
  const cabin = foundCabin;
  const running = ['starting', 'running'].includes(cabin.status);
  // A finished follow-up to another app's session is continued by sending that session a new prompt (from its card).
  const canContinue = !running && !cabin.external && (agent.resumable || agent.isChief) && !cabin.changes && Boolean(cabin.missionId);
  const canMessage = running && ['working', 'waiting'].includes(agent.state);
  const submit = async (event) => {
    event.preventDefault(); if (!text.trim() || pending) return;
    setPending(true);
    try {
      const url = agent.isChief && !cabin.external ? `/api/cabins/${encodeURIComponent(cabin.id)}/command` : `/api/missions/${encodeURIComponent(cabin.missionId)}/agents/${encodeURIComponent(agent.id)}/${canContinue ? 'continue' : 'message'}`;
      await api(url, { method: 'POST', body: { message: text, images: tray.images } });
      setText(''); tray.clear(); setNote(canContinue ? 'Continuing the same task with your command…' : 'Sent. The Chief will apply it to the same task on its next step.');
    } catch (error) { setNote(error.message); } finally { setPending(false); }
  };
  const remove = async () => {
    const warning = agent.isChief ? 'Removing the Chief stops the entire task and removes its agents from the cabin.' : 'Any agents delegated by this agent will also be stopped and removed.';
    if (!await confirmAction(`Remove ${agent.role}? ${warning}\n\nThe task history and logs will be kept.`)) return;
    try { await api(`/api/missions/${encodeURIComponent(cabin.missionId)}/agents/${encodeURIComponent(agent.id)}`, { method: 'DELETE' }); toast('Agent removal requested. The task log is kept.'); } catch (error) { toast(error.message, 'error'); }
  };
  return <div id="view-agent"><div className="who" style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '10px 0 4px' }}><span className="dot" data-state={agent.state} /><h3>{agent.role}</h3><span className="chip">{STATE_LABEL[agent.state] || agent.state}</span></div>
    <p className="activity">{agent.activity || '—'}</p><dl className="detail-grid"><dt>Cabin</dt><dd>{cabin.name}</dd><dt>Model</dt><dd>{agent.model || '—'}</dd><dt>Why this model</dt><dd>{agent.modelReason || '—'}</dd><dt>Task</dt><dd>{agent.task || '—'}</dd><dt>Tools used</dt><dd>{agent.toolCount || 0}</dd><dt>Tokens</dt><dd>{formatTokens(agent.tokens)}</dd><dt>Started</dt><dd>{timeAgo(agent.startedAt)}</dd></dl>
    {agent.error && <div className="notice" data-tone="error">{agent.error}</div>}{agent.result && <div><div className="eyebrow" style={{ margin: '8px 0 4px' }}>Result</div><div className="result-box">{agent.result}</div></div>}
    <div className="row" style={{ display: 'flex', gap: 8, marginTop: 12 }}><button className="btn btn-small" type="button" onClick={() => focusAgent(agent.id)}>Zoom to agent</button><button className="btn btn-small" type="button" onClick={() => showLogs(cabin.missionId, agent.id)}>View its log</button>{cabin.missionId && <button className="btn btn-small btn-danger" type="button" onClick={remove}>Delete agent</button>}{running && <button className="btn btn-small btn-danger" type="button" onClick={() => stopMission(cabin)}>Stop this cabin&apos;s task</button>}</div>
    {(canMessage || canContinue) ? <form className="message-box" ref={form} onSubmit={submit}><div className="eyebrow">{canContinue ? 'Continue this agent’s session' : 'Message this agent'}</div><ImageInput tray={tray} text={text} setText={setText} label="Message to the agent" placeholder={canContinue ? 'Ask a follow-up. The agent resumes with everything it did before, in the same cabin. Paste or drop screenshots here.' : 'Tell this agent something while it works… Paste or drop screenshots here.'} onSubmitKey={() => form.current?.requestSubmit()} /><div className="row"><button className="btn btn-primary btn-small" type="submit" disabled={pending}>{canContinue ? 'Continue' : 'Send now'}</button></div><small className="activity" role="status">{tray.message || note}</small></form>
      : <p className="activity" style={{ marginTop: 12 }}>{running ? 'This agent has finished its part.' : cabin.changes ? 'Apply or discard the pending changes first, then you can continue this agent’s session.' : cabin.external ? `To keep going, send the ${cabin.app} session a new prompt from its card in the Cabins panel.` : 'This task has ended and this agent has no saved session to continue. Start a new task.'}</p>}
  </div>;
}

const KINDS = [['agent', 'Agents'], ['message', 'Messages'], ['thinking', 'Thinking'], ['tool', 'Tool calls'], ['result', 'Results'], ['mcp', 'MCP'], ['question', 'Questions'], ['approval', 'Approvals'], ['owner', 'You'], ['error', 'Errors'], ['usage', 'Tokens'], ['mission', 'Mission'], ['review', 'Review']];
const ICON = { agent: '＋', message: '💬', thinking: '…', tool: '⚙', result: '✓', mcp: '🔌', question: '?', approval: '🛡', owner: '👤', error: '!', usage: '#', mission: '▶', review: '📄' };

function Logs({ state, selectedCabin, target, scroller, active }) {
  const [missions, setMissions] = useState([]);
  const [current, setCurrent] = useState('');
  const [agent, setAgent] = useState('');
  const [data, setData] = useState(null);
  const [summary, setSummary] = useState('');
  const [follow, setFollow] = useState(true);
  const [hidden, setHidden] = useState(['usage', 'thinking']);
  const [expanded, setExpanded] = useState(() => new Set());
  const atBottom = useRef(true);
  const lastTarget = useRef(null);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const newTarget = target && target !== lastTarget.current;
    if (newTarget) lastTarget.current = target;
    api('/api/missions').then((list) => {
      if (!live) return;
      const available = missionsForCabin(list, selectedCabin);
      setMissions(available);
      setCurrent((old) => (newTarget && available.some((mission) => mission.id === target.missionId) && target.missionId) || (available.some((mission) => mission.id === old) && old) || available[0]?.id || '');
      if (newTarget && target.agentId && available.some((mission) => mission.id === target.missionId)) setAgent(target.agentId);
      if (!available.length) setSummary('No tasks have run in this selection yet.');
    }).catch((error) => { if (live) setSummary(error.message); });
    return () => { live = false; };
  }, [target, active, selectedCabin, state.cabins.map((cabin) => cabin.missionId).join(','), (state.sessionTasks || []).map((task) => task.missionId).join(',')]);
  useEffect(() => {
    if (!current || !active) return;
    let live = true;
    const fetchLog = async () => {
      try {
        const result = await api(`/api/missions/${encodeURIComponent(current)}/log`);
        if (!live) return;
        const node = scroller.current;
        atBottom.current = !node || node.scrollHeight - node.scrollTop - node.clientHeight < 40;
        setData(result); setSummary('');
      } catch (error) { if (live) setSummary(error.message); }
    };
    void fetchLog();
    const timer = setInterval(fetchLog, 1200);
    return () => { live = false; clearInterval(timer); };
  }, [current, scroller, active]);
  useEffect(() => { setExpanded(new Set()); }, [current]);
  useLayoutEffect(() => { if (follow && atBottom.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; }, [data, follow, scroller]);
  const visibleData = data?.id === current ? data : null;
  const entries = (visibleData?.log || []).filter((entry) => !hidden.includes(entry.kind) && (!agent || entry.agentId === agent));
  return <div id="view-logs" className="logs"><div className="log-tools"><select aria-label="Mission" id="log-mission" value={current} onChange={(event) => { setCurrent(event.target.value); setData(null); setAgent(''); }}>{missions.map((mission) => <option key={mission.id} value={mission.id}>{mission.cabinName} · {mission.status} · {mission.request.slice(0, 40)}</option>)}</select><select aria-label="Filter by agent" value={agent} onChange={(event) => setAgent(event.target.value)}><option value="">All agents</option>{(visibleData?.agents || []).map((entry) => <option key={entry.id} value={entry.id}>{entry.role} ({shortModel(entry.model)})</option>)}</select><label className="check" style={{ margin: 0 }}><input type="checkbox" id="log-follow" checked={follow} onChange={(event) => setFollow(event.target.checked)} /><span>Follow</span></label></div>
    <div className="kind-filter" role="group" aria-label="Filter by kind">{KINDS.map(([kind, label]) => <label key={kind} className="chip kind"><input type="checkbox" checked={!hidden.includes(kind)} onChange={(event) => setHidden((old) => event.target.checked ? old.filter((value) => value !== kind) : [...old, kind])} />{label}</label>)}</div>
    <p className="activity">{summary || (visibleData && `${entries.length} of ${visibleData.log.length} entries · ${visibleData.status}`)}</p><ol className="log-list">{visibleData && !entries.length && <li className="empty">Nothing to show for these filters yet.</li>}{entries.map((entry) => { const head = <span className="log-head"><time dateTime={entry.t}>{new Date(entry.t).toLocaleTimeString([], { hour12: false })}</time><span className="log-icon" aria-hidden="true">{ICON[entry.kind] || '•'}</span>{entry.role && <b>{entry.role}</b>}<span className="log-text">{entry.text}</span></span>; return <li key={entry.n} className="log-entry" data-kind={entry.kind}>{entry.detail ? <details open={expanded.has(entry.n)} onToggle={(event) => { const isOpen = event.currentTarget.open; if (isOpen !== expanded.has(entry.n)) setExpanded((old) => { const next = new Set(old); if (isOpen) next.add(entry.n); else next.delete(entry.n); return next; }); }}><summary>{head}</summary><pre className="detail">{entry.detail}</pre></details> : head}</li>; })}</ol></div>;
}

function Sessions({ state, sessions, error, expandedId, toast }) {
  const views = new Map(externalCabins(sessions, state.sessionTasks).map(externalCabinView).map((view) => [view.session.id, view]));
  const [expanded, setExpanded] = useState({});
  const [recent, setRecent] = useState({});
  const expandedRef = useRef(expanded);
  const cards = useRef(new Map());
  expandedRef.current = expanded;
  const load = async (id) => {
    try { const result = await api(`/api/external-sessions/${encodeURIComponent(id)}`); setRecent((v) => ({ ...v, [id]: result.recent || [] })); }
    catch (failure) { setRecent((v) => ({ ...v, [id]: [{ kind: 'status', text: failure.message }] })); }
  };
  useEffect(() => { if (expandedId) { setExpanded((v) => ({ ...v, [expandedId.id]: true })); void load(expandedId.id); cards.current.get(expandedId.id)?.scrollIntoView({ block: 'nearest' }); } }, [expandedId]);
  useEffect(() => { for (const session of sessions) if (expandedRef.current[session.id]) void load(session.id); }, [sessions]);
  const icons = { user: '👤', message: '💬', tool: '⚙', approval: '🛡', status: '•' };
  return <div className="external session-view"><header className="session-heading"><h3>Copilot sessions</h3><span className="chip">{sessions.length} open</span></header><p className="activity">Sessions from Android Studio, VS Code and Copilot CLI. Answer questions in their original app; idle sessions can be continued on a reviewed copy.</p><div className="ext-list">{error ? <div className="notice" data-tone="error">{error}</div> : !sessions.length ? <div className="empty">No external Copilot sessions in this selection. Choose All cabins to see every session.</div> : sessions.map((session) => { const view = views.get(session.id); const task = view?.task; return <details key={session.id} ref={(node) => { if (node) cards.current.set(session.id, node); else cards.current.delete(session.id); }} className="ext-card" data-state={session.state} data-id={session.id} open={Boolean(expanded[session.id])} onToggle={(event) => { const open = event.currentTarget.open; if (open !== Boolean(expanded[session.id])) { setExpanded((v) => ({ ...v, [session.id]: open })); if (open) void load(session.id); } }}>
    <summary><span className="top"><span className="dot" data-state={session.state} /><strong title={session.cwd}>{folderOf(session)}</strong><span className="chip">{clientLabel(session.client)}</span><span className="chip" data-state={session.state}>{{ working: 'Working', waiting: 'Needs you there', idle: 'Idle' }[session.state] || session.state}</span></span><span className="ext-title">{session.title}</span><small className="activity">{timeAgo(session.updatedAt)}{session.lastActivity ? ` · ${session.lastActivity}` : ''}{task ? ` · AgenVerse follow-up: ${MISSION_LABEL[task.status] || task.status}` : ''}</small></summary>
    {session.cwd && <p className="activity ext-path">{session.cwd}</p>}
    {view?.promptable ? <SessionPrompt view={view} toast={toast} /> : session.state === 'idle' && task && (['starting', 'running'].includes(task.status) || task.changes > 0) && <p className="activity">AgenVerse is already working on this session{task.changes ? ' and its changes wait for your review' : ''}.</p>}
    <ul className="timeline ext-recent">{(recent[session.id] || [{ text: 'Loading…' }]).map((entry, index) => <li key={index}>{entry.t && <time dateTime={entry.t}>{new Date(entry.t).toLocaleTimeString([], { hour12: false })}</time>} {icons[entry.kind] || '•'} {entry.text}</li>)}</ul>
  </details>; })}</div></div>;
}

export function SideContent({ tab, state, selectedAgent, selectedCabin, focusAgent, showLogs, toast, stopMission, logTarget, sessions, sessionError, expandedSession, scroller }) {
  const { state: scoped, sessions: scopedSessions } = officeForCabin(state, sessions, selectedCabin);
  return <>
    <div hidden={tab !== 'inbox'}><Inbox state={scoped} scoped={Boolean(selectedCabin)} focusAgent={focusAgent} toast={toast} /></div>
    {tab === 'live' && <Live state={scoped} selectedAgent={selectedAgent} focusAgent={focusAgent} />}
    <div hidden={tab !== 'agent'}><Agent state={scoped} selectedAgent={selectedAgent} focusAgent={focusAgent} showLogs={showLogs} toast={toast} stopMission={stopMission} /></div>
    <div hidden={tab !== 'chat'}><Chat key={selectedCabin || 'all'} state={scoped} selectedCabin={selectedCabin} scroller={scroller} active={tab === 'chat'} /></div>
    <div hidden={tab !== 'logs'}><Logs key={selectedCabin || 'all'} state={scoped} selectedCabin={selectedCabin} target={logTarget} scroller={scroller} active={tab === 'logs'} /></div>
    <div hidden={tab !== 'sessions'}><Sessions state={scoped} sessions={scopedSessions} error={sessionError} expandedId={expandedSession} toast={toast} /></div>
  </>;
}
