import { useEffect, useRef, useState } from 'react';
import { sendCommand } from './remote-commands.js';

const diffClass = (line) => (line.startsWith('@@') ? 'hunk' : line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : undefined);

// Review and apply a finished task's staged changes from the phone (laptop has AGENVERSE_REMOTE_REVIEW=1).
export function RemoteChanges({ db, officeId, user, online, review }) {
  const [selected, setSelected] = useState(() => review.files.map((file) => file.path));
  const [confirming, setConfirming] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const timer = useRef(null);
  useEffect(() => { setSelected(review.files.map((file) => file.path)); }, [review.missionId, review.files.map((file) => file.path).join('\n')]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const all = !review.truncated && selected.length === review.files.length;
  async function run(action) {
    if (confirming !== action) {
      setConfirming(action);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setConfirming(''), 5000);
      return;
    }
    clearTimeout(timer.current);
    setConfirming(''); setBusy(action); setError(''); setNote('');
    try {
      const text = action === 'apply-changes' && !all ? JSON.stringify(selected) : undefined;
      setNote(await sendCommand({ db, officeId, user, action, targetId: review.missionId, text }) || 'Done.');
    } catch (failure) { setError(failure.message); } finally { setBusy(''); }
  }
  return <div className="remote-changes">
    <p className="remote-report-head">📄 {review.count} file{review.count === 1 ? '' : 's'} to review</p>
    <ul className="change-list">{review.files.map((file) => <li key={file.path}>
      <label className="change-pick"><input type="checkbox" checked={selected.includes(file.path)} disabled={Boolean(busy)}
        onChange={(event) => setSelected((old) => event.target.checked ? [...old, file.path] : old.filter((path) => path !== file.path))} />
        <b className="change-status" data-kind={file.status}>{file.status}</b><span className="change-path">{file.path}</span></label>
      {file.diff ? <details><summary>Show changes</summary><pre className="change-diff">{file.diff.split('\n').map((line, index) => <span key={index} className={diffClass(line)}>{line || ' '}{'\n'}</span>)}</pre></details>
        : <small className="hint">{file.binary ? 'Binary file' : file.status === 'deleted' ? 'This file would be deleted' : file.omitted ? 'Diff too large for the phone; check it on the laptop' : 'No text diff'}</small>}
    </li>)}</ul>
    {review.truncated && <p className="hint">Only the first {review.files.length} files are shown. Applying from here applies the files you selected; review the rest on the laptop.</p>}
    <div className="row">
      <button className="btn btn-primary" type="button" disabled={!online || Boolean(busy) || !selected.length} onClick={() => run('apply-changes')}>
        {busy === 'apply-changes' ? 'Applying…' : confirming === 'apply-changes' ? `Tap again to apply ${selected.length}` : all ? `Apply all ${review.count}` : `Apply ${selected.length} selected`}</button>
      <button className="btn btn-danger" type="button" disabled={!online || Boolean(busy)} onClick={() => run('reject-changes')}>
        {busy === 'reject-changes' ? 'Discarding…' : confirming === 'reject-changes' ? 'Tap again to discard' : 'Discard all'}</button>
    </div>
    <p className="hint">Applying writes these files into the real project folder on the laptop. Files edited there since the task started are kept back.</p>
    {note && <p role="status" className="banner" data-tone="ok">{note}</p>}
    {error && <p role="alert" className="banner" data-tone="error">{error}</p>}
  </div>;
}
