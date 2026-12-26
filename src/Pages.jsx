import { useEffect, useMemo, useState } from 'react';
import { api, formatTokens, MISSION_LABEL, shortModel, STATE_LABEL, timeAgo, useCabins, useExternalSessions } from './api.js';
import { ReportHistory } from './ReportHistory.jsx';
import { clientLabel, folderOf } from './office-sessions.js';
import { UsagePanel } from './UsagePanel.jsx';
import { PageHeader } from './Layout.jsx';
import { useNavigate } from './navigation.js';
import { AuthShell } from './AuthShell.jsx';

function Notice({ children, tone = 'ok' }) {
  if (!children) return null;
  return <div className="notice" data-tone={tone} role="status">{children}</div>;
}

function StatusLine({ state = 'idle', children }) {
  return <div className="status-line" data-state={state}><span className="dot" /><span>{children}</span></div>;
}

function ExternalSessions({ sessions, error }) {
  const [expanded, setExpanded] = useState({});
  const [details, setDetails] = useState({});
  const load = async (id) => {
    if (details[id]) return;
    try {
      const result = await api(`/api/external-sessions/${encodeURIComponent(id)}`);
      setDetails((current) => ({ ...current, [id]: result.recent || [] }));
    } catch (failure) {
      setDetails((current) => ({ ...current, [id]: [{ text: failure.message }] }));
    }
  };
  return (
    <div className="external">
      <p className="activity">Copilot sessions open in Android Studio, VS Code or the Copilot CLI. Answer their own questions in that app; to give an idle one a new prompt, use its card in the office.</p>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {!error && sessions.length === 0 ? <div className="empty">No other Copilot sessions are open right now.</div> : null}
      <div className="ext-list">
        {sessions.map((session) => (
          <details key={session.id} className="ext-card" data-state={session.state} open={Boolean(expanded[session.id])} onToggle={(event) => {
            const open = event.currentTarget.open;
            setExpanded((current) => ({ ...current, [session.id]: open }));
            if (open) void load(session.id);
          }}>
            <summary>
              <span className="top"><span className="dot" data-state={session.state} /><strong title={session.cwd}>{folderOf(session)}</strong><span className="chip">{clientLabel(session.client)}</span><span className="chip" data-state={session.state}>{STATE_LABEL[session.state] || session.state}</span></span>
              <span className="ext-title">{session.title}</span>
              <small className="activity">{timeAgo(session.updatedAt)}{session.lastActivity ? ` · ${session.lastActivity}` : ''}</small>
            </summary>
            <ul className="timeline ext-recent">
              {(details[session.id] || [{ text: 'Loading…' }]).map((entry, index) => <li key={`${session.id}-${index}`}>{entry.text}</li>)}
            </ul>
          </details>
        ))}
      </div>
    </div>
  );
}

export function LoginPage() {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [mode, setMode] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [registering, setRegistering] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [profile, setProfile] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    fetch('/api/auth/config').then(async (response) => {
      if (!response.ok) throw new Error('Unable to load authentication settings.');
      const config = await response.json();
      if (active) setMode(config.mode);
      if (config.mode === 'firebase') {
        const session = await fetch('/api/auth/session');
        if (session.ok) {
          const result = await session.json();
          if (active) setProfile(result.profile);
        }
      }
    }).catch((error) => { if (active) setMessage(error.message); });
    return () => { active = false; };
  }, []);
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(registering ? '/api/auth/register' : '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mode === 'firebase' ? { email, password } : { code }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Unable to unlock the office.');
      if (registering) {
        setRegistering(false);
        setPassword('');
        setMessage('Account created. Sign in to request office approval.');
        return;
      }
      if (payload.profile?.mustChange || (payload.profile && !payload.profile.officeAccess)) {
        setProfile(payload.profile);
        setPassword('');
      } else {
        navigate('/', true);
      }
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  };
  const changePassword = async (event) => {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/auth/change-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: password, newPassword }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Unable to change password.');
      setPassword(''); setNewPassword(''); setProfile(null);
      setMessage('Password changed. Sign in with your new password.');
    } catch (error) {
      setMessage(error.message);
    } finally { setBusy(false); }
  };
  const logout = async () => {
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!response.ok) throw new Error('Unable to sign out.');
      setProfile(null); setPassword(''); setMessage('');
    } catch (error) { setMessage(error.message); }
  };
  return (
    <AuthShell eyebrow={mode === 'firebase' ? 'YOUR OFFICE AWAITS' : 'YOUR LOCAL OFFICE'}
      title={profile?.mustChange ? 'Create a new password.' : registering ? 'Join the universe.' : 'Welcome back.'}>
        {profile?.mustChange ? <form onSubmit={changePassword}>
          <p>Enter your temporary password and choose a new one. Use at least 12 characters.</p>
          <div className="field"><label htmlFor="current-password">Temporary password</label><input id="current-password" type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></div>
          <div className="field"><label htmlFor="new-password">New password</label><input id="new-password" type="password" autoComplete="new-password" minLength="12" maxLength="128" required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></div>
          <button className="btn btn-primary" type="submit" disabled={busy}>Change password</button>
          <button className="btn" type="button" onClick={logout}>Sign out</button>
        </form> : profile && !profile.officeAccess ? <div>
          <p>Your account is awaiting office approval. Contact the administrator.</p>
          <button className="btn" type="button" onClick={logout}>Sign out</button>
        </div> : <form onSubmit={submit}>
          {mode === 'firebase' && <div className="auth-switch" aria-label="Account options">
            <button type="button" aria-pressed={!registering} disabled={busy} onClick={() => { setRegistering(false); setMessage(''); }}>Sign in</button>
            <button type="button" aria-pressed={registering} disabled={busy} onClick={() => { setRegistering(true); setMessage(''); }}>Create account</button>
          </div>}
          {mode === 'firebase' ? <>
            <p className="auth-description">{registering ? 'Create your account, then sign in to request access to the office.' : 'Sign in with your Worldline account.'}</p>
            <div className="field"><label htmlFor="login-email">Worldline email</label><input id="login-email" type="email" autoComplete="username" placeholder="you@worldline.com" required value={email} onChange={(event) => setEmail(event.target.value)} /></div>
            <div className="field"><label htmlFor="login-password">Password</label><input id="login-password" type="password" autoComplete={registering ? 'new-password' : 'current-password'} minLength={registering ? 12 : undefined} maxLength={registering ? 128 : undefined} placeholder={registering ? 'At least 12 characters' : 'Enter your password'} required value={password} onChange={(event) => setPassword(event.target.value)} /></div>
          </> : mode === 'local' ? <>
          <p>Enter the access code printed in the terminal where AgenVerse was started. Keep it private.</p>
          <div className="field">
            <label htmlFor="login-code">Access code</label>
            <input id="login-code" type="password" required autoComplete="off" placeholder="Enter your access code" spellCheck="false" value={code} onChange={(event) => setCode(event.target.value)} />
          </div>
          </> : <p className="auth-description">Loading sign-in options…</p>}
          <button className="btn btn-primary" type="submit" disabled={busy || !mode}>{busy ? 'Please wait…' : registering ? 'Create account' : 'Enter the office'} <span aria-hidden="true">→</span></button>
        </form>}
        <p id="login-message" role="status">{message}</p>
    </AuthShell>
  );
}

export function AgentsPage() {
  const { state, connection } = useCabins();
  const { sessions, error: sessionError } = useExternalSessions();
  const [cabinFilter, setCabinFilter] = useState('');
  const [stateFilter, setStateFilter] = useState('');
  const [missions, setMissions] = useState([]);
  const [historyError, setHistoryError] = useState('');
  const [taskHistory, setTaskHistory] = useState([]);
  const [taskHistoryError, setTaskHistoryError] = useState('');
  const [deviceFilter, setDeviceFilter] = useState('all');
  const [outcomeFilter, setOutcomeFilter] = useState('all');

  useEffect(() => {
    const timer = setTimeout(async () => {
      try {
        setMissions(await api('/api/missions'));
        setHistoryError('');
      } catch (error) {
        setHistoryError(error.message);
      }
      try {
        setTaskHistory(await api('/api/task-history'));
        setTaskHistoryError('');
      } catch (error) {
        setTaskHistoryError(error.message);
      }
    }, 800);
    return () => clearTimeout(timer);
  }, [state]);

  const agents = useMemo(() => state.cabins.flatMap((cabin) => {
    if ((cabinFilter && cabin.id !== cabinFilter) || !cabin.missionId) return [];
    return cabin.agents.filter((agent) => !stateFilter || agent.state === stateFilter).map((agent) => ({ cabin, agent }));
  }), [state.cabins, cabinFilter, stateFilter]);
  const visibleTasks = taskHistory.filter((task) => {
    const outcome = task.changes === 'rejected' ? 'rejected' : task.status;
    return (deviceFilter === 'all' || task.device === deviceFilter) && (outcomeFilter === 'all' || outcome === outcomeFilter);
  });

  return (
    <>
      <PageHeader active="agents" />
      <main className="page">
        <h1>Agents</h1>
        <p className="lead">Every agent the Chiefs have created, with its model and what it is doing. Agents exist only while a task runs; finished tasks stay in the history below.</p>
        <section className="section" aria-labelledby="now-title">
          <h2 id="now-title">Current agents</h2>
          <div className="toolbar">
            <label className="sr-only" htmlFor="filter-cabin">Filter by cabin</label>
            <select id="filter-cabin" value={cabinFilter} onChange={(event) => setCabinFilter(event.target.value)}>
              <option value="">All cabins</option>{state.cabins.map((cabin) => <option key={cabin.id} value={cabin.id}>{cabin.name}</option>)}
            </select>
            <label className="sr-only" htmlFor="filter-state">Filter by state</label>
            <select id="filter-state" value={stateFilter} onChange={(event) => setStateFilter(event.target.value)}>
              <option value="">Any state</option><option value="working">Working</option><option value="waiting">Needs you</option><option value="done">Done</option><option value="failed">Failed</option><option value="idle">Idle</option>
            </select>
            <span className="chip">{connection === 'live' ? 'Live' : connection === 'polling' ? 'Refreshing every few seconds' : connection === 'offline' ? 'Offline' : 'Reconnecting…'}</span>
          </div>
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Agents in all cabins</caption>
              <thead><tr><th scope="col">Agent</th><th scope="col">Cabin</th><th scope="col">Model</th><th scope="col">Status</th><th scope="col">Doing</th><th scope="col">Tokens</th></tr></thead>
              <tbody>
                {agents.length ? agents.map(({ cabin, agent }) => (
                  <tr key={agent.id}>
                    <td style={{ paddingLeft: `${10 + agent.depth * 18}px` }}><strong>{agent.role}</strong>{agent.isChief ? <span className="chip" style={{ marginLeft: 8 }}>Chief</span> : null}</td>
                    <td><span className="chip" style={{ borderColor: cabin.color }}>{cabin.name}</span></td>
                    <td><div>{shortModel(agent.model)}</div>{agent.modelReason ? <small className="muted">{agent.modelReason}</small> : null}</td>
                    <td><span className="chip" data-state={agent.state}><span className="dot" />{STATE_LABEL[agent.state] || agent.state}</span></td>
                    <td className="muted">{agent.activity || (agent.state === 'done' ? (agent.result || '').slice(0, 140) : agent.error || '—')}</td>
                    <td className="muted">{formatTokens(agent.tokens)}</td>
                  </tr>
                )) : <tr><td colSpan="6" className="empty">No agents yet. Give a cabin a task from the office and its Chief will create agents here.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
        <section className="section" aria-labelledby="reports-title">
          <h2 id="reports-title">Task reports</h2>
          <p>What each recent task achieved, in the lead agent&apos;s own report. Search them, reread them, or post one to a Jira issue or GitLab merge request.</p>
          <ReportHistory missions={missions} cabins={state.cabins} error={historyError} />
        </section>
        <section className="section" aria-labelledby="usage-title">
          <h2 id="usage-title">Usage</h2>
          <UsagePanel tasks={taskHistory} />
        </section>
        <section className="section" aria-labelledby="ext-title">
          <h2 id="ext-title">Other Copilot sessions on this computer</h2>
          <ExternalSessions sessions={sessions} error={sessionError} />
        </section>
        <section className="section" aria-labelledby="history-title">
          <h2 id="history-title">Task history by device</h2>
          <p>Device labels are approximate browser information, not verified device identities. This archive stores task metadata only.</p>
          <div className="toolbar">
            <label className="sr-only" htmlFor="history-device">Filter by device</label>
            <select id="history-device" value={deviceFilter} onChange={(event) => setDeviceFilter(event.target.value)}>
              <option value="all">All devices</option><option value="mobile">Mobile</option><option value="desktop">Desktop</option><option value="unknown">Unknown</option>
            </select>
            <label className="sr-only" htmlFor="history-outcome">Filter by outcome</label>
            <select id="history-outcome" value={outcomeFilter} onChange={(event) => setOutcomeFilter(event.target.value)}>
              <option value="all">All outcomes</option><option value="completed">Completed</option><option value="rejected">Changes rejected</option><option value="failed">Failed</option><option value="stopped">Stopped</option><option value="interrupted">Interrupted</option>
            </select>
          </div>
          {taskHistoryError ? <Notice tone="error">{taskHistoryError}</Notice> : visibleTasks.length ? <div className="history-cards">
            {visibleTasks.map((task) => <article className="history-card" key={task.id}>
              <div className="history-card-top"><strong>{task.device === 'mobile' ? 'Mobile' : task.device === 'desktop' ? 'Desktop' : 'Unknown device'}</strong>
                <span className="chip" data-state={task.changes === 'rejected' ? 'failed' : task.status}><span className="dot" />{task.changes === 'rejected' ? 'Changes rejected' : MISSION_LABEL[task.status] || task.status}</span></div>
              <p className="activity">Task {task.id.slice(0, 8)} · <time dateTime={task.createdAt} title={new Date(task.createdAt).toLocaleString()}>{timeAgo(task.createdAt)}</time></p>
            </article>)}
          </div> : <div className="empty">{taskHistory.length ? 'No tasks match these filters.' : 'No tasks have run yet.'}</div>}
        </section>
        <section className="section" aria-labelledby="recent-history-title">
          <h2 id="recent-history-title">Recent task details</h2>
          <p>The most recent task details and prompts remain on this computer, as before.</p>
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Previous tasks</caption>
              <thead><tr><th scope="col">When</th><th scope="col">Cabin</th><th scope="col">Request</th><th scope="col">Result</th><th scope="col">Agents</th></tr></thead>
              <tbody>
                {historyError ? <tr><td colSpan="5" className="empty">{historyError}</td></tr>
                  : missions.length ? missions.slice(0, 50).map((mission) => (
                    <tr key={mission.id}>
                      <td className="muted">{timeAgo(mission.createdAt)}</td><td>{mission.cabinName}</td><td>{mission.request}</td>
                      <td><span className="chip" data-state={mission.status}><span className="dot" />{MISSION_LABEL[mission.status] || mission.status}</span>{mission.changes === 'applied' || mission.changes === 'partial' ? <small className="muted"> · changes {mission.changes}</small> : null}</td>
                      <td className="muted">{mission.agentCount} · Chief {shortModel(mission.chiefModel)}</td>
                    </tr>
                  )) : <tr><td colSpan="5" className="empty">No tasks have run yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </>
  );
}

function SkillForm({ initial, onSave, onReset }) {
  const [name, setName] = useState(initial?.name || '');
  const [content, setContent] = useState(initial?.content || '');
  const [error, setError] = useState('');
  useEffect(() => { setName(initial?.name || ''); setContent(initial?.content || ''); }, [initial]);
  const importFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!/\.md$/i.test(file.name)) { setError('Choose a .md file.'); event.target.value = ''; return; }
    if (file.size > 80000) { setError('The file is too large; skills are limited to 20,000 characters.'); event.target.value = ''; return; }
    const text = await file.text();
    if (text.length > 20000) { setError('Skills are limited to 20,000 characters.'); return; }
    setContent(text);
    if (!name) setName(file.name.replace(/\.md$/i, '').slice(0, 100));
    setError('');
  };
  return (
    <form onSubmit={async (event) => {
      event.preventDefault();
      try { await onSave({ name, content }); setError(''); }
      catch (failure) { setError(failure.message); }
    }}>
      <div className="field"><label htmlFor="skill-name">Name</label><input id="skill-name" type="text" maxLength="100" required value={name} onChange={(event) => setName(event.target.value)} /></div>
      <div className="field"><label htmlFor="skill-file">Import Markdown file</label><input id="skill-file" type="file" accept=".md,text/markdown,text/plain" onChange={importFile} /><small>Import replaces the text below; you can also paste or edit it directly.</small></div>
      <div className="field"><label htmlFor="skill-content">Instructions</label><textarea id="skill-content" rows="16" maxLength="20000" required value={content} onChange={(event) => setContent(event.target.value)} /><small>Up to 20,000 characters per skill.</small></div>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <div className="row"><button className="btn btn-primary" type="submit">Save skill</button><button className="btn" type="button" onClick={onReset}>New skill</button></div>
    </form>
  );
}

export function SkillsPage() {
  const [skills, setSkills] = useState([]);
  const [editing, setEditing] = useState(null);
  const [message, setMessage] = useState('');
  const [tone, setTone] = useState('ok');
  const load = async () => setSkills(await api('/api/skills'));
  useEffect(() => { load().catch((error) => { setMessage(error.message); setTone('error'); }); }, []);
  const save = async (value) => {
    await api(editing ? `/api/skills/${encodeURIComponent(editing.id)}` : '/api/skills', {
      method: editing ? 'PUT' : 'POST',
      body: value,
    });
    setEditing(null);
    await load();
    setMessage('Skill saved. Select it in cabin settings.');
    setTone('ok');
  };
  const remove = async (skill) => {
    if (!window.confirm(`Delete "${skill.name}"?`)) return;
    try {
      await api(`/api/skills/${encodeURIComponent(skill.id)}`, { method: 'DELETE', body: {} });
      if (editing?.id === skill.id) setEditing(null);
      await load();
      setMessage('Skill deleted.');
      setTone('ok');
    } catch (error) {
      setMessage(error.message);
      setTone('error');
    }
  };
  return (
    <>
      <PageHeader active="skills" />
      <main className="page">
        <h1>Skills</h1>
        <p className="lead">Save reusable Markdown instructions, such as the Jira issue types to use for test cases. Select one or more skills for a cabin in Settings.</p>
        <p>Only add instructions you trust. Selected skills are sent to the cabin&apos;s AI agents; they do not grant access or bypass approvals. Do not include secrets.</p>
        <Notice tone={tone}>{message}</Notice>
        <section className="section">
          <h2>{editing ? 'Edit skill' : 'New skill'}</h2>
          <SkillForm key={editing?.id || 'new'} initial={editing} onSave={save} onReset={() => setEditing(null)} />
        </section>
        <section className="section">
          <h2>Saved skills</h2>
          {!skills.length ? <p>No skills saved yet.</p> : skills.map((skill) => (
            <article className="card" key={skill.id}>
              <h3>{skill.name}</h3><p>{skill.content.length.toLocaleString()} characters</p>
              <div className="row">
                <button className="btn" type="button" onClick={() => setEditing(skill)}>Edit</button>
                <button className="btn btn-danger" type="button" onClick={() => void remove(skill)}>Delete</button>
              </div>
            </article>
          ))}
        </section>
      </main>
    </>
  );
}

function ProviderCard({ title, badge, description, children }) {
  return <article className="card"><h3>{title} {badge ? <span className="chip">{badge}</span> : null}</h3><p>{description}</p>{children}</article>;
}

function CabinSettings({ cabin, models, servers, skills, onReload, onNotice }) {
  const [values, setValues] = useState(() => ({
    ...cabin,
    paths: cabin.workspace.paths || [cabin.workspace.path || ''],
    local: cabin.workspace.mode === 'local',
    gitlab: cabin.workspace.mode === 'gitlab' || cabin.workspace.gitlab === true,
  }));
  const [saving, setSaving] = useState(false);
  const set = (key, value) => setValues((current) => ({ ...current, [key]: value }));
  const sameHost = servers.reduce((all, server) => ({ ...all, [server.host]: (all[server.host] || 0) + 1 }), {});
  const updateChecked = (key, value) => set(key, values[key].includes(value) ? values[key].filter((item) => item !== value) : [...values[key], value]);
  const pickFolder = async (index) => {
    const next = [...values.paths];
    try {
      const result = await api(`/api/cabins/${encodeURIComponent(cabin.id)}/workspace/pick`, { method: 'POST', body: {} });
      if (result.path) { next[index] = result.path; set('paths', next); }
    } catch (error) { onNotice(error.message, 'error'); }
  };
  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const mode = values.local ? 'local' : values.gitlab ? 'gitlab' : 'none';
      const workspace = mode === 'local'
        ? { mode, paths: values.paths, gitlab: values.gitlab }
        : { mode };
      await api(`/api/cabins/${encodeURIComponent(cabin.id)}`, {
        method: 'PATCH',
        body: {
          name: values.name,
          provider: values.provider,
          chiefModel: values.chiefModel || null,
          maxCost: values.maxCost,
          chiefMode: values.chiefMode || 'delegate',
          mcpServers: values.mcpServers,
          skillIds: values.skillIds || [],
          autoApproveReadOnlyMcp: values.autoApproveReadOnlyMcp,
          autoMode: values.autoMode,
          allowShell: values.allowShell,
          workspace,
        },
      });
      onNotice(values.gitlab && !values.mcpServers.some((item) => /gitlab/i.test(item))
        ? 'Saved. Enable a GitLab MCP server for this cabin so its agents can create branches.'
        : `${values.name} saved.`, values.gitlab && !values.mcpServers.some((item) => /gitlab/i.test(item)) ? 'warn' : 'ok');
      await onReload();
    } catch (error) {
      onNotice(error.message, 'error');
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(`Remove ${cabin.name}? Its history stays on disk.`)) return;
    try {
      await api(`/api/cabins/${encodeURIComponent(cabin.id)}`, { method: 'DELETE' });
      await onReload();
      onNotice(`${cabin.name} removed.`);
    } catch (error) {
      onNotice(error.message, 'error');
    }
  };
  return (
    <form className="cabin-settings" id={cabin.id} style={{ '--accent': cabin.color }} onSubmit={save}>
      <header><h3>{cabin.name}</h3><span className="chip">{cabin.provider === 'copilot' ? 'Runs on Copilot' : 'Cannot run tasks'}</span></header>
      <div className="grid-2">
        <div>
          <div className="field"><label htmlFor={`${cabin.id}-name`}>Cabin name</label><input id={`${cabin.id}-name`} type="text" maxLength="40" required value={values.name} onChange={(event) => set('name', event.target.value)} /></div>
          <div className="field"><label htmlFor={`${cabin.id}-provider`}>Provider</label><select id={`${cabin.id}-provider`} value={values.provider} onChange={(event) => set('provider', event.target.value)}><option value="copilot">GitHub Copilot</option><option value="claude">Claude Code (cannot run tasks yet)</option><option value="librechat">LibreChat (cannot run tasks yet)</option></select></div>
          <div className="field"><label htmlFor={`${cabin.id}-chief`}>Chief model</label><select id={`${cabin.id}-chief`} value={values.chiefModel || ''} onChange={(event) => set('chiefModel', event.target.value)}><option value="">Default — best available Sonnet model</option>{models.map((model) => <option key={model.id} value={model.id}>{model.name || model.id}{model.costTier ? ` · ${model.costTier}` : ''}</option>)}{values.chiefModel && !models.some((model) => model.id === values.chiefModel) ? <option value={values.chiefModel}>{values.chiefModel} (not currently available)</option> : null}</select><small>The Chief plans, delegates and reviews. Use a strong model here.</small></div>
          <div className="field"><label htmlFor={`${cabin.id}-cost`}>Most expensive model agents may use</label><select id={`${cabin.id}-cost`} value={values.maxCost} onChange={(event) => set('maxCost', event.target.value)}><option value="low">Low only — cheapest</option><option value="medium">Up to medium</option><option value="high">Any model</option></select><small>The Chief picks the cheapest model that fits each task, never above this.</small></div>
          <div className="field"><label htmlFor={`${cabin.id}-mode`}>How the Chief works</label><select id={`${cabin.id}-mode`} value={values.chiefMode || 'delegate'} onChange={(event) => set('chiefMode', event.target.value)}><option value="delegate">Delegating — plans, creates agents, reviews (recommended)</option><option value="hands-on">Hands-on — may also use tools itself</option></select><small>Delegating keeps each piece of work visible under an agent on a model it chooses.</small></div>
        </div>
        <div>
          <fieldset><legend>MCP servers this cabin may use</legend>
            {servers.length ? <div className="server-list">{[...servers].sort((a, b) => String(a.host).localeCompare(String(b.host))).map((server) => {
              const duplicate = server.host && sameHost[server.host] > 1 ? ` · ${sameHost[server.host]} entries share this address, enable only one` : '';
              return <label className="check" key={server.name}><input type="checkbox" checked={values.mcpServers.includes(server.name)} onChange={() => updateChecked('mcpServers', server.name)} /><span>{server.name.replace(/^com\.worldline\//, '')}<small>{server.type}{server.host ? ` · ${server.host}` : ''}{server.hasCredentials ? ' · saved credentials' : ' · sign-in via Copilot'}{duplicate}</small></span></label>;
            })}</div> : <div className="notice">No MCP servers were found in your Copilot configuration.</div>}
            <label className="check"><input type="checkbox" checked={values.autoApproveReadOnlyMcp} onChange={(event) => set('autoApproveReadOnlyMcp', event.target.checked)} /><span>Allow read-only MCP calls without asking<small>Calls that change data (creating a branch, commenting) always ask.</small></span></label>
            <label className="check"><input type="checkbox" checked={values.autoMode} onChange={(event) => set('autoMode', event.target.checked)} /><span>Auto mode: approve MCP calls automatically<small>Enabled-server calls, including writes, are approved; destructive tools, commands, web access and paths outside the project copy still ask.</small></span></label>
          </fieldset>
          <fieldset><legend>Skills for this cabin</legend>
            {skills.length ? <div className="server-list">{skills.map((skill) => <label className="check" key={skill.id}><input type="checkbox" checked={(values.skillIds || []).includes(skill.id)} onChange={() => updateChecked('skillIds', skill.id)} /><span>{skill.name}</span></label>)}</div> : <p>No skills yet. Create one in the <a href="/skills.html">Skills tab</a>.</p>}
            <small>Selected skills are shared with the Chief and every agent. Changes apply to the next task or continuation.</small>
          </fieldset>
          <fieldset><legend>Where may agents make changes?</legend>
            <label className="check"><input type="checkbox" checked={values.local} onChange={(event) => set('local', event.target.checked)} /><span>Folders on this computer<small>Agents work on copies; you review changes before applying them.</small></span></label>
            <label className="check"><input type="checkbox" checked={values.gitlab} onChange={(event) => set('gitlab', event.target.checked)} /><span>GitLab (via MCP)<small>Guides agents to use branches. Enable a GitLab MCP server for access.</small></span></label>
            <small>Select either or both. Without either, agents deliver text and use MCP tools only.</small>
            {values.local ? <div className="field"><label>Project folders</label>{values.paths.map((path, index) => <div key={index} style={{ display: 'flex', gap: 8, marginBottom: 8 }}><input type="text" maxLength="1024" value={path} placeholder="C:\\Projects\\my-app" aria-label="Project folder" onChange={(event) => { const next = [...values.paths]; next[index] = event.target.value; set('paths', next); }} /><button className="btn btn-small" type="button" onClick={() => void pickFolder(index)}>Browse…</button><button className="btn btn-small" type="button" onClick={() => set('paths', values.paths.filter((_, item) => item !== index).length ? values.paths.filter((_, item) => item !== index) : [''])}>Remove</button></div>)}<button className="btn btn-small" type="button" onClick={() => values.paths.length < 10 ? set('paths', [...values.paths, '']) : onNotice('Choose at most 10 project folders.', 'error')}>Add folder</button><small>Folders must not overlap. Secrets (.env, keys), node_modules and .git are not copied.</small><label className="check"><input type="checkbox" checked={values.allowShell} onChange={(event) => set('allowShell', event.target.checked)} /><span>Let agents run commands (tests, builds)<small>Commands are not confined to the copy and can reach anything your account can. Each one asks first. Off by default.</small></span></label></div> : null}
          </fieldset>
        </div>
      </div>
      <div className="row" style={{ display: 'flex', gap: 8, marginTop: 8 }}><button className="btn btn-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save cabin'}</button><button className="btn btn-danger" type="button" onClick={() => void remove()}>Remove</button></div>
    </form>
  );
}

export function SettingsPage() {
  const [data, setData] = useState({ cabins: [], models: [], servers: [], skills: [] });
  const [defaultChiefModel, setDefaultChiefModel] = useState('');
  const [sessionCommands, setSessionCommands] = useState(false);
  const [providers, setProviders] = useState(null);
  const [message, setMessage] = useState('');
  const [tone, setTone] = useState('ok');
  const [statuses, setStatuses] = useState({});
  const [libreChat, setLibreChat] = useState({ endpoint: '', agentName: '', key: '', keyConfigured: false });

  const say = (text, nextTone = 'ok') => { setMessage(text); setTone(nextTone); };
  const setStatus = (name, state, text) => setStatuses((current) => ({ ...current, [name]: { state, text } }));
  const loadCabins = async () => {
    const state = await api('/api/cabins/state');
    setData((current) => ({ ...current, cabins: state.cabins }));
  };
  const loadModels = async (refresh) => {
    const result = await api(`/api/copilot/models${refresh ? '?refresh=1' : ''}`);
    setData((current) => ({ ...current, models: result.models }));
    setStatus('copilot', result.connected ? 'done' : 'failed', result.message || (result.connected ? 'Connected' : 'Not connected'));
    await loadCabins();
  };

  useEffect(() => {
    Promise.all([api('/api/providers'), api('/api/mcp/servers'), api('/api/skills'), api('/api/cabin-defaults'), api('/api/cabins/state')])
      .then(([providerData, servers, skills, defaults, state]) => {
        setProviders(providerData);
        setLibreChat({
          endpoint: providerData.settings.libreChatEndpoint || '',
          agentName: providerData.settings.libreChatAgentName || '',
          key: '',
          keyConfigured: providerData.credentials.libreChatApiKeyConfigured,
        });
        setData((current) => ({ ...current, servers, skills, cabins: state.cabins }));
        setDefaultChiefModel(defaults.chiefModel || '');
        setSessionCommands(defaults.sessionCommands === true);
        for (const key of ['claude', 'copilot', 'librechat']) {
          const result = providerData.verified?.[key];
          if (result) setStatus(key, result.connected ? 'done' : 'failed', result.message);
        }
        if (providerData.verified?.copilot?.connected) void loadModels(false);
      })
      .catch((error) => say(error.message, 'error'));
  }, []);

  useEffect(() => {
    if (!location.hash) return;
    const cabinId = location.hash.slice(1);
    document.getElementById(cabinId)?.scrollIntoView({ block: 'start' });
  }, [data.cabins]);

  const saveLibreChat = async (extra = {}) => api('/api/providers/settings', { method: 'PUT', body: {
    libreChatEndpoint: libreChat.endpoint,
    libreChatAgentName: libreChat.agentName,
    libreChatApiKey: libreChat.key,
    ...extra,
  } });
  const checkProvider = async (key) => {
    setStatus(key, 'working', 'Checking…');
    try {
      const result = await api(`/api/providers/test/${key}`, { method: 'POST', body: {} });
      setStatus(key, result.connected ? 'done' : 'failed', result.message);
    } catch (error) { setStatus(key, 'failed', error.message); }
  };
  const saveDefault = async (event) => {
    event.preventDefault();
    try {
      const result = await api('/api/cabin-defaults', { method: 'PUT', body: { chiefModel: defaultChiefModel || null } });
      setDefaultChiefModel(result.chiefModel || '');
      say('Default model saved for new cabins.');
    } catch (error) { say(error.message, 'error'); }
  };
  const addCabin = async () => {
    try {
      const cabin = await api('/api/cabins', { method: 'POST', body: {} });
      await loadCabins();
      say(`${cabin.name} added.`);
      location.hash = cabin.id;
    } catch (error) { say(error.message, 'error'); }
  };

  return (
    <>
      <PageHeader active="settings" />
      <main className="page">
        <h1>Settings</h1>
        <p className="lead">Connect your AI providers, then set up each cabin: which model its Chief uses, which MCP servers it may call, and where its agents may make changes.</p>
        <Notice tone={tone}>{message}</Notice>
        <section className="section" aria-labelledby="providers-title">
          <h2 id="providers-title">AI providers</h2>
          <p>AgenVerse checks each provider before offering it. Credentials stay with the provider&apos;s own sign-in and are never shown here.</p>
          <div className="cards">
            <ProviderCard title="GitHub Copilot" badge="Runs tasks" description="Runs every cabin's Chief and agents, with their MCP servers. Uses your existing Copilot sign-in.">
              <StatusLine state={statuses.copilot?.state}>{statuses.copilot?.text || 'Not checked yet'}</StatusLine>
              <div className="row"><button className="btn btn-primary" type="button" disabled={!providers} onClick={() => { setStatus('copilot', 'working', 'Checking sign-in and models…'); void loadModels(true).catch((error) => setStatus('copilot', 'failed', error.message)); }}>Check Copilot</button></div>
              <div className="model-grid">{data.models.map((model) => <div className="model-item" key={model.id}><span>{model.name || model.id}</span>{model.costTier ? <span className="cost" data-cost={model.costTier}>{model.costTier}</span> : null}</div>)}</div>
            </ProviderCard>
            <ProviderCard title="Claude Code" badge="Not runnable yet" description="The Claude CLI can be detected, but AgenVerse cannot yet run cabin tasks through it.">
              <StatusLine state={statuses.claude?.state}>{statuses.claude?.text || 'Not checked yet'}</StatusLine>
              <div className="row"><button className="btn" type="button" onClick={() => void checkProvider('claude')}>Check Claude CLI</button></div>
            </ProviderCard>
            <ProviderCard title="LibreChat" badge="Not runnable yet" description="Connection check only. The API key is encrypted for your Windows user and never returned to the browser.">
              <form autoComplete="off" onSubmit={async (event) => {
                event.preventDefault();
                setStatus('librechat', 'working', 'Saving and checking…');
                try {
                  const saved = await saveLibreChat();
                  setLibreChat((current) => ({ ...current, key: '', keyConfigured: saved.credentials.libreChatApiKeyConfigured }));
                  const result = await api('/api/providers/test/librechat', { method: 'POST', body: {} });
                  setStatus('librechat', result.connected ? 'done' : 'failed', result.message);
                } catch (error) { setStatus('librechat', 'failed', error.message); }
              }}>
                <div className="field"><label htmlFor="lc-endpoint">Base URL</label><input id="lc-endpoint" type="url" maxLength="2048" placeholder="http://localhost:3080" value={libreChat.endpoint} onChange={(event) => setLibreChat((current) => ({ ...current, endpoint: event.target.value }))} /></div>
                <div className="field"><label htmlFor="lc-agent">Agent name or ID</label><input id="lc-agent" type="text" maxLength="120" value={libreChat.agentName} onChange={(event) => setLibreChat((current) => ({ ...current, agentName: event.target.value }))} /></div>
                <div className="field"><label htmlFor="lc-key">API key <small>{libreChat.keyConfigured ? '· saved securely' : ''}</small></label><input id="lc-key" type="password" maxLength="16384" autoComplete="new-password" placeholder="Enter to save or replace" value={libreChat.key} onChange={(event) => setLibreChat((current) => ({ ...current, key: event.target.value }))} /></div>
                <div className="row"><button className="btn btn-primary" type="submit">Save &amp; test</button>{libreChat.keyConfigured ? <button className="btn btn-danger" type="button" onClick={async () => { try { await saveLibreChat({ libreChatApiKey: '', removeLibreChatApiKey: true }); setLibreChat((current) => ({ ...current, keyConfigured: false })); setStatus('librechat', 'idle', 'Saved key removed'); } catch (error) { say(error.message, 'error'); } }}>Remove key</button> : null}</div>
              </form>
              <StatusLine state={statuses.librechat?.state}>{statuses.librechat?.text || 'Not configured'}</StatusLine>
            </ProviderCard>
          </div>
        </section>
        <section className="section" aria-labelledby="cabins-title">
          <h2 id="cabins-title">Cabins</h2>
          <p>Each cabin is a team with one Chief. Give the Chief a stronger model; it picks cheaper models for easy work to save tokens.</p>
          <form onSubmit={saveDefault}>
            <div className="field"><label htmlFor="default-chief">Default Chief model for new cabins</label><select id="default-chief" value={defaultChiefModel} onChange={(event) => setDefaultChiefModel(event.target.value)}><option value="">Sonnet — best available Sonnet model</option>{data.models.map((model) => <option key={model.id} value={model.id}>{model.name || model.id}</option>)}</select><small>Changing this does not change existing cabins. Check Copilot above to load available models.</small></div>
            <button className="btn" type="submit">Save default model</button>
          </form>
          <div id="cabin-settings">{data.cabins.map((cabin) => <CabinSettings key={cabin.id} cabin={cabin} models={data.models} servers={data.servers} skills={data.skills} onReload={loadCabins} onNotice={say} />)}</div>
          <button className="btn" type="button" onClick={() => void addCabin()}>＋ Add cabin</button>
        </section>
        <section className="section" aria-labelledby="sessions-title">
          <h2 id="sessions-title">Prompts to Android Studio, VS Code and CLI sessions</h2>
          <p>When you send an idle session a prompt, AgenVerse continues a copy of its conversation on a reviewed copy of the project folder. It uses the default Chief model above.</p>
          <label className="check"><input type="checkbox" checked={sessionCommands} onChange={async (event) => {
            const enabled = event.target.checked;
            if (enabled && !window.confirm('Let session follow-ups run commands such as builds and tests?\n\nEach command waits for your approval (on the laptop or phone). Commands run in the staged copy, but an approved command can still reach files and systems outside it.')) return;
            try { const result = await api('/api/session-settings', { method: 'PUT', body: { sessionCommands: enabled } }); setSessionCommands(result.sessionCommands); say(result.sessionCommands ? 'Session follow-ups may now run commands after your approval.' : 'Session follow-ups can no longer run commands.'); }
            catch (error) { say(error.message, 'error'); }
          }} /><span>Allow commands, such as <code>./gradlew test</code>, with approval for each one<small>Applies to the next prompt you send. Without it, the agent says which command you should run.</small></span></label>
        </section>
      </main>
    </>
  );
}

export function HelpPage() {
  return (
    <>
      <PageHeader active="help" />
      <main className="page">
        <h1>Using AgenVerse</h1>
        <section className="section" aria-labelledby="vscode-title"><h2 id="vscode-title">Use AgenVerse in VS Code</h2>
          <p>Watch your cabins work in a 3D office inside the editor, review their changes with the editor&apos;s own diff view, and hand them tasks from Copilot Chat with <code>@agenverse</code>.</p>
          <ol>
            <li>Download the extension: <a href="/downloads/agenverse.vsix" download>agenverse.vsix</a>.</li>
            <li>In VS Code, open the Extensions view, choose <strong>⋯ → Install from VSIX…</strong> and pick the file.</li>
            <li>Keep this AgenVerse running on this computer. The extension connects by itself; click <strong>AgenVerse</strong> in the status bar to check.</li>
          </ol>
          <p className="activity">The extension reads a token that only your Windows user can open, and talks to this computer only. Remove the <code>ide-token</code> file and restart AgenVerse to issue a new one.</p>
        </section>
        <p className="lead">A cabin is a team with a Chief and any agents it delegates work to. Copilot is currently the only provider that can run tasks.</p>
        <section className="section"><h2>Get started</h2><ol>
          <li>In <a href="/settings.html">Settings</a>, check Copilot, choose the Chief model and enable the MCP servers your cabin needs. Select local folders, GitLab, or both under “Where may agents make changes?”. Folders cannot overlap. GitLab also requires an enabled GitLab MCP server.</li>
          <li>Optionally create reusable instructions in <a href="/skills.html">Skills</a>, then select them in the cabin’s settings. For Jira test cases, specify the exact issue type and required fields in a skill. Enable your Jira MCP server too.</li>
          <li>In the <a href="/">Office</a>, choose <strong>New task</strong>, select a cabin and describe the work. A new task starts fresh agents; earlier task logs remain.</li>
          <li>Watch the task in Live, inspect its Chat or Logs, and respond to questions or approvals in Inbox. For a local workspace, review staged changes before applying or rejecting them.</li>
          <li>Use <strong>Message</strong> to add instructions to a running task, or <strong>Continue</strong> to follow up after it finishes or fails. These continue the same requirement rather than starting a new task.</li>
        </ol></section>
        <section className="section"><h2>Office navigation</h2>
          <p>The left <strong>Cabins</strong> panel lists your AgenVerse cabins. Select a cabin card or its name to focus that cabin in the office; its status and available task actions are shown on the card. Use <strong>New task</strong> on an available cabin to start work there. The panel also lists detected sessions from other apps under <strong>Apps on this laptop</strong>, when any are available.</p>
          <p>Use the cabin selector at the top of the right <strong>Activity</strong> panel to see one cabin&apos;s information, or choose <strong>All cabins</strong> for the office-wide view. The main Inbox button also opens the office-wide inbox. Bulk approval actions are available only in the office-wide view.</p>
          <p>The Activity panel is organized by tabs:</p>
          <ul>
            <li><strong>Inbox</strong> collects agent questions and tool approval requests across cabins. Answer or approve them here; an external app’s own session questions must be answered in that app.</li>
            <li><strong>Live</strong> shows active tasks grouped by cabin and the agents working on them, along with recent activity.</li>
            <li><strong>Chat</strong> shows the recorded conversation and process events for a selected task.</li>
            <li><strong>Agent</strong> shows the latest task&apos;s agent hierarchy and the selected agent’s details, with messaging or continuation when available.</li>
            <li><strong>Logs</strong> provides the task event log with agent and event-type filters.</li>
            <li><strong>Sessions</strong> lists Copilot sessions detected in other apps and their recent activity.</li>
          </ul>
        </section>
        <section className="section"><h2>Chat and task process</h2>
          <p>Chat is a view of recorded task events, not a message composer. Choose a task from the selector to inspect its conversation. New events are refreshed while Chat is open. Messages can include your request, agent creation and coordination, tool or MCP activity, results, questions, approvals, errors and review events.</p>
          <p>Select a chat bubble to open the <strong>What happened so far</strong> tab. It shows the delegation/coordination chain and event timeline up to the selected entry. Return to <strong>Conversation</strong> to choose another message. The chain is built from recorded delegation and handoff events, so it may not show every internal step or thought. To send an instruction during a task, select an agent and use <strong>Message</strong>; use <strong>New task</strong> to begin separate work.</p>
        </section>
        <section className="section"><h2>Agent hierarchy</h2>
          <p>The Chief is the lead agent at depth 0. It can delegate work to helper agents, which can delegate further up to three levels below the Chief. The Agent tab shows the recorded parent-child relationships as a tree for the selected cabin. Agents whose parent is unavailable are listed separately. Select an agent to see its task, model, activity, result and log link when available.</p>
          <p>Delegation is created as the Chief plans the task; the hierarchy is not a manually managed org chart. Agents can coordinate through recorded handoffs, but a logged handoff does not prove the recipient read or completed the message. More agents do not guarantee better results.</p>
        </section>
        <section className="section"><h2>Sessions in other apps</h2>
          <p>The Sessions tab and the <strong>Apps on this laptop</strong> cards show detected Copilot sessions from Android Studio, VS Code and the Copilot CLI. Cards identify the project folder, app and session state. Expand a session in Sessions to view recent activity; use <strong>Recent activity</strong> on a cabin card to open that session there.</p>
          <p>If a session is waiting for an answer or approval, respond in its original app. When a session is idle and eligible, its card lets you send a prompt: AgenVerse continues the conversation using a reviewed copy of the folder. This follow-up is handled by AgenVerse and does not appear as a follow-up in the original app. You can monitor its status, review available changes, and stop or clear the follow-up from its card. A follow-up may remain listed while it is working or waiting for changes to be reviewed, even if the original app session closes.</p>
        </section>
        <section className="section"><h2>Agents, history and memory</h2>
          <p>Select an agent to see its work, send a message or delete it from the cabin. Deleting a running agent requests a stop for it and its delegated agents; deleting the Chief stops the task. Task logs remain.</p>
          <p><strong>Clear memory</strong> permanently removes the cabin’s recorded task history, logs and recorded Copilot sessions. Stop the task and resolve pending staged changes first. Cabin settings, skills, project files and external Jira or GitLab changes are not deleted. Only sessions recorded in the retained AgenVerse mission history can be identified; older unrecorded sessions or data held by other tools are not cleared.</p>
          <p>A failed task can be continued if its session is available. If the Chief cannot be resumed, AgenVerse can create a new Chief using the retained mission record; that record may be incomplete.</p>
          <p>For larger tasks the Chief can delegate analysis, implementation, integration, review and testing. Active agents can send each other coordination messages and reserve staged file paths to avoid overlapping normal file edits. Messages show in the mission log; an accepted message is not proof it was read. Reservations do not constrain shell commands or external systems, and review and tests are not guaranteed: check the reported results.</p>
        </section>
        <section className="section"><h2>AgenVerse compared with Copilot Chat</h2>
          <p>AgenVerse uses GitHub Copilot; it is not a separate AI model. Copilot Chat in VS Code and Android Studio is integrated into the editor; agent and tool availability varies by IDE version and account.</p>
          <h3>Where AgenVerse may help</h3><ul>
            <li>It presents a visual office with a Chief and delegated agents, their activity, questions, approvals and logs in one place.</li>
            <li>Each cabin has its own selected MCP servers, skills, workspace and agent model-cost tier. The Chief can delegate to different available models.</li>
            <li>For local folders, agents work on staged copies and you can review changes before applying them to the originals. Multiple folders appear as folder-1, folder-2, and so on, with their original paths shown in the review.</li>
          </ul>
          <h3>Where it may be worse</h3><ul>
            <li>It is a separate application, not an integrated editor. Copilot Chat can be more convenient for working directly with editor selections, diagnostics and native IDE workflows.</li>
            <li>Delegation can take longer and consume more tokens than one direct chat. Cost tiers are selection guidance, not a spending limit or a guarantee of savings; charges depend on your Copilot plan and usage.</li>
            <li>More agents do not guarantee better results. Review their work and run appropriate tests. External integrations depend on access and authentication.</li>
            <li>The staged copy is not an operating-system sandbox. If you allow commands, they can affect files outside it; approved MCP actions can change external systems immediately. Skills are sent to the model and do not bypass approvals. Do not put secrets in them.</li>
            <li>Claude Code and LibreChat can be checked in Settings but cannot yet run cabin tasks. AgenVerse also depends on the Copilot SDK and may encounter session or timeout failures.</li>
          </ul>
        </section>
      </main>
    </>
  );
}
