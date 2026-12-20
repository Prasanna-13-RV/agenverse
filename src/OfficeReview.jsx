import { useEffect, useState } from 'react';
import { api } from './api.js';
import { confirmAction } from './dialogs.js';

export function Review({ cabin, close, toast }) {
  const [changes, setChanges] = useState([]);
  const [selected, setSelected] = useState([]);
  const [current, setCurrent] = useState(null);
  const [note, setNote] = useState('Your original folders are untouched until you apply changes.');
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const load = async () => {
    setLoading(true); setError('');
    try {
      const result = await api(`/api/missions/${encodeURIComponent(cabin.missionId)}/changes`);
      setChanges(result); setSelected(result.map((change) => change.path)); setCurrent(result[0]?.path || null);
      setNote(result.length ? 'Your original folders are untouched until you apply changes.' : 'There are no pending changes.');
    } catch (failure) { setError(failure.message); } finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [cabin.missionId]);
  useEffect(() => {
    const handler = (event) => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  }, [close]);
  const decide = async (decision) => {
    if (decision === 'reject' && !await confirmAction('Discard all staged changes? Your project folder will not be modified.')) return;
    if (decision === 'approve' && !await confirmAction(`Apply ${selected.length} file change${selected.length === 1 ? '' : 's'} to the original project folder(s)?`)) return;
    setPending(true);
    try {
      const result = await api(`/api/missions/${encodeURIComponent(cabin.missionId)}/changes`, { method: 'POST', body: decision === 'approve' ? { decision, paths: selected } : { decision } });
      if (result.conflicts?.length || result.skipped?.length) {
        toast(`${result.applied.length} applied. ${(result.conflicts || []).length} conflict(s), ${(result.skipped || []).length} skipped; those changes remain for review.`, 'error');
        await load();
      } else {
        toast(decision === 'approve' ? `Applied ${result.applied.length} file${result.applied.length === 1 ? '' : 's'} to your project folder.` : 'Changes rejected. Your folder was not modified.');
        close();
      }
    } catch (failure) { toast(failure.message, 'error'); } finally { setPending(false); }
  };
  const change = changes.find((entry) => entry.path === current);
  let content;
  if (loading) content = 'Loading changes…';
  else if (error) content = error;
  else if (!change) content = 'Choose a file to see what changed.';
  else if (change.binary) content = `Binary file (${change.size.toLocaleString()} bytes). Approve or reject it as a whole.`;
  else if (change.status === 'deleted') content = 'This file would be deleted.';
  else if (!change.diff) content = change.diffOmitted ? 'The diff is too large to show here. You can still approve or reject this file.' : 'No text diff is available for this file.';
  return <div className="modal" id="review" role="dialog" aria-modal="true" aria-labelledby="review-title" onClick={(event) => { if (event.target === event.currentTarget) close(); }}><div className="sheet">
    <header><div><div className="eyebrow">{cabin.name}</div><h2 id="review-title">Review changes</h2></div><button className="btn btn-small btn-icon" type="button" aria-label="Close review" onClick={close}>×</button></header>
    <div className="review-body"><div className="file-list" role="listbox" aria-label="Changed files">{changes.map((entry) => <div key={entry.path} className="file-item" role="option" tabIndex={0} aria-selected={current === entry.path} aria-current={String(current === entry.path)} onClick={() => setCurrent(entry.path)} onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setCurrent(entry.path); } }}>
      <input type="checkbox" aria-label={`Apply ${entry.path}`} checked={selected.includes(entry.path)} onClick={(event) => event.stopPropagation()} onChange={(event) => setSelected((old) => event.target.checked ? [...old, entry.path] : old.filter((path) => path !== entry.path))} /><button type="button" className="badge" data-kind={entry.status} onClick={() => setCurrent(entry.path)}>{entry.status}</button><span className="path" title={entry.folder ? `${entry.folder}\n${entry.path}` : entry.path}>‎{entry.path}{entry.folder ? ` · ${entry.folder}` : ''}</span>
    </div>)}</div><div id="review-diff">{content ? <div className="review-empty">{content}</div> : <pre className="diff" tabIndex={0} aria-label={`Changes in ${change.path}`}>{change.diff.split('\n').map((line, index) => <div key={index} className={line.startsWith('@@') ? 'hunk' : line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : ''}>{line || ' '}</div>)}</pre>}</div></div>
    <footer><span className="notice">{note}</span><span style={{ display: 'flex', gap: 8 }}><button className="btn btn-danger" type="button" disabled={pending || loading} onClick={() => decide('reject')}>Reject all</button><button className="btn btn-primary" type="button" disabled={pending || loading || !selected.length} onClick={() => decide('approve')}>{selected.length === changes.length ? `Apply all ${changes.length}` : `Apply selected (${selected.length})`}</button></span></footer>
  </div></div>;
}
