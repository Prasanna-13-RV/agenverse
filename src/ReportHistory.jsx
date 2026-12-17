import { useState } from 'react';
import { api, MISSION_LABEL, timeAgo } from './api.js';
import { ReportModal } from './MissionReport.jsx';
import { reportFacts, reportOutcome, sharePrompt } from './report-text.js';

const FINISHED = new Set(['completed', 'review', 'failed', 'stopped', 'interrupted']);
const JIRA_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const MR_URL = /^https:\/\/[^\s/]+\/.+\/-\/merge_requests\/\d+\/?$/;

function ShareForm({ mission, cabins, close }) {
  const [kind, setKind] = useState('jira');
  const [value, setValue] = useState('');
  const needs = kind === 'jira' ? /jira/i : /gitlab/i;
  const usable = cabins.filter((cabin) => cabin.provider === 'copilot');
  const [cabinId, setCabinId] = useState(() => (usable.find((cabin) => cabin.mcpServers?.some((server) => needs.test(server))) || usable[0])?.id || '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const cabin = usable.find((entry) => entry.id === cabinId);
  const target = value.trim();
  const valid = kind === 'jira' ? JIRA_KEY.test(target) : MR_URL.test(target);
  const warning = cabin && !cabin.mcpServers?.some((server) => needs.test(server)) ? `${cabin.name} has no ${kind === 'jira' ? 'Jira' : 'GitLab'} MCP server enabled; enable one in Settings first.`
    : cabin && (['starting', 'running', 'review'].includes(cabin.status) || cabin.changes > 0) ? `${cabin.name} is busy. Pick another cabin or wait.` : '';
  const submit = async (event) => {
    event.preventDefault();
    if (!valid || !cabin || warning || busy) return;
    setBusy(true); setNote('');
    try {
      await api(`/api/cabins/${encodeURIComponent(cabin.id)}/missions`, { method: 'POST', body: { request: sharePrompt({ kind, value: target }, mission) } });
      setNote(`${cabin.name} is posting the report. Approve the ${kind === 'jira' ? 'Jira comment' : 'GitLab note'} when it asks.`);
    } catch (error) { setNote(error.message); } finally { setBusy(false); }
  };
  return <form className="share-form" onSubmit={submit}>
    <div className="row">
      <select aria-label="Where to post" value={kind} onChange={(event) => { setKind(event.target.value); setValue(''); }}><option value="jira">Jira issue comment</option><option value="gitlab">GitLab merge request note</option></select>
      <input type="text" aria-label={kind === 'jira' ? 'Jira issue key' : 'Merge request URL'} placeholder={kind === 'jira' ? 'ABC-123' : 'https://gitlab…/group/project/-/merge_requests/42'} value={value} onChange={(event) => setValue(event.target.value)} />
      <select aria-label="Cabin that posts it" value={cabinId} onChange={(event) => setCabinId(event.target.value)}>{usable.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select>
      <button className="btn btn-primary btn-small" type="submit" disabled={!valid || !cabin || Boolean(warning) || busy}>{busy ? 'Starting…' : 'Post'}</button>
      <button className="btn btn-small" type="button" onClick={close}>Cancel</button>
    </div>
    <small className="muted">{warning || note || (target && !valid ? (kind === 'jira' ? 'Use an issue key such as ABC-123.' : 'Paste the full merge request URL.') : 'Starts a short task in that cabin; its current finished task is moved to history.')}</small>
  </form>;
}

export function ReportHistory({ missions, cabins, error }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(null);
  const [sharing, setSharing] = useState(null);
  const reports = missions.filter((mission) => FINISHED.has(mission.status) && (mission.summary || mission.report));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const visible = reports.filter((mission) => words.every((word) => `${mission.cabinName} ${mission.request} ${mission.summary || ''}`.toLowerCase().includes(word)));
  if (error) return <div className="notice" data-tone="error">{error}</div>;
  return <>
    <div className="toolbar"><input type="search" aria-label="Search reports" placeholder="Search reports, requests or cabins…" value={query} onChange={(event) => setQuery(event.target.value)} style={{ maxWidth: 420 }} />
      <span className="chip">{visible.length} of {reports.length}</span></div>
    {!visible.length ? <div className="empty">{reports.length ? 'No reports match your search.' : 'Reports appear here when tasks finish.'}</div>
      : <div className="history-cards report-history">{visible.map((mission) => <article key={mission.id} className="history-card">
        <div className="history-card-top"><strong>{mission.cabinName}</strong><span className="chip" data-state={mission.status}><span className="dot" />{MISSION_LABEL[mission.status] || mission.status}</span></div>
        <p className="activity"><time dateTime={mission.createdAt} title={new Date(mission.createdAt).toLocaleString()}>{timeAgo(mission.createdAt)}</time> · {mission.request}</p>
        <p className="report-outcome">{reportOutcome(mission.summary) || mission.error || 'No outcome given.'}</p>
        <div className="report-facts">{reportFacts(mission.report).map((fact) => <span key={fact} className="chip">{fact}</span>)}</div>
        <div className="report-actions"><button className="btn btn-small" type="button" onClick={() => setOpen(mission)}>Read full report</button>
          {mission.summary && <button className="btn btn-small" type="button" onClick={() => setSharing(sharing === mission.id ? null : mission.id)}>Post to Jira / GitLab</button>}</div>
        {sharing === mission.id && <ShareForm mission={mission} cabins={cabins} close={() => setSharing(null)} />}
      </article>)}</div>}
    {open && <ReportModal task={{ ...open, name: open.cabinName, changes: open.pendingChanges }} close={() => setOpen(null)} />}
  </>;
}
