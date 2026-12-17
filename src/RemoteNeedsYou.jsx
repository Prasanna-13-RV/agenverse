import { useState } from 'react';
import { sendCommand } from './remote-commands.js';

const riskLabel = { high: 'High risk', medium: 'Medium risk', low: 'Low risk' };

function PendingItem({ item, cabin, send, online }) {
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  async function run(action, text) {
    if (busy) return;
    setBusy(action); setError('');
    try { await send({ action, targetId: item.id, text }); }
    catch (failure) { setError(failure.message); setBusy(''); }
  }
  return <article className="need-item" data-type={item.type} data-risk={item.risk || undefined}>
    <p className="need-meta"><span className="swatch" style={{ background: cabin?.color }} />{cabin?.name || item.cabinName || 'Cabin'} · {item.role || 'Agent'}
      {item.type === 'approval' && item.risk && <b className="risk">{riskLabel[item.risk] || item.risk}</b>}</p>
    {item.type === 'approval' ? <>
      <h3>{item.title || 'Permission requested'}</h3>
      {item.detail && <pre className="need-detail">{item.detail}</pre>}
      <div className="row">
        <button className="btn btn-primary" type="button" disabled={!online || Boolean(busy)} onClick={() => run('approve')}>{busy === 'approve' ? 'Approving…' : '✓ Approve'}</button>
        <button className="btn btn-danger" type="button" disabled={!online || Boolean(busy)} onClick={() => run('reject')}>{busy === 'reject' ? 'Rejecting…' : '✕ Reject'}</button>
      </div>
    </> : <>
      <h3>{item.question}</h3>
      {item.choices?.length > 0 && <div className="choice-list">{item.choices.map((choice) => <button key={choice} className="btn" type="button" disabled={!online || Boolean(busy)} onClick={() => run('answer', choice)}>{choice}</button>)}</div>}
      <form className="row" onSubmit={(event) => { event.preventDefault(); if (answer.trim()) void run('answer', answer.trim()); }}>
        <input type="text" aria-label="Your answer" value={answer} maxLength={4000} placeholder="Type an answer…" onChange={(event) => setAnswer(event.target.value)} disabled={!online || Boolean(busy)} />
        <button className="btn btn-primary" disabled={!online || Boolean(busy) || !answer.trim()}>{busy === 'answer' ? '…' : 'Reply'}</button>
      </form>
    </>}
    {error && <p role="alert" className="banner" data-tone="error">{error}</p>}
  </article>;
}

// Approvals and questions from agents, answered from the phone instead of walking to the laptop.
export function RemoteNeedsYou({ db, officeId, user, pending, cabins, online }) {
  const send = (command) => sendCommand({ db, officeId, user, ...command });
  if (!pending?.length) return null;
  return <section className="card needs-card" id="needs-you">
    <h2>Needs you <small>{pending.length}</small></h2>
    <p className="hint">Agents are paused until you answer.</p>
    {pending.map((item) => <PendingItem key={item.id} item={item} cabin={cabins.find((cabin) => cabin.id === item.cabinId)} send={send} online={online} />)}
  </section>;
}
