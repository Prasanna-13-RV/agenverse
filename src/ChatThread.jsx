import { useMemo, useState } from 'react';
import { buildChain, CHAT_KINDS, hopOf } from './delegation.js';
import { ChainFlow, colorFor } from './ChainFlow.jsx';

const SHOWN = CHAT_KINDS;
const ICON = { agent: '＋', coordination: '↔', message: '💬', tool: '⚙', result: '✓', mcp: '🔌', question: '?', approval: '🛡', owner: '👤', error: '!', mission: '▶', review: '📄' };

function speaker(entry) {
  if (entry.kind === 'owner' || entry.kind === 'mission') return 'You';
  return entry.role || hopOf(entry)?.[0] || 'System';
}

function Avatar({ role }) {
  return <span className="chat-avatar" style={{ background: colorFor(role) }} aria-hidden="true">{String(role || '?').slice(0, 1).toUpperCase()}</span>;
}

function Process({ entries, selected, close, separate = false }) {
  const upTo = entries.filter((entry) => entry.n <= selected.n);
  const chain = buildChain(upTo);
  return <div className="chat-process" role={separate ? 'region' : 'dialog'} aria-label="What happened so far">
    <div className="chat-process-head"><strong>What happened so far</strong><button className="btn btn-small btn-icon" type="button" aria-label="Close" onClick={close}>×</button></div>
    <ChainFlow chain={chain} />
    <div className="chat-selected"><b>{speaker(selected)}</b><span>{selected.text}</span>{selected.detail && <pre className="detail">{selected.detail}</pre>}</div>
    <ol className="timeline">{upTo.filter((entry) => entry.kind !== 'usage' && entry.kind !== 'thinking').map((entry) => <li key={entry.n} data-current={entry.n === selected.n || undefined}><time dateTime={entry.t}>{new Date(entry.t).toLocaleTimeString([], { hour12: false })}</time> {ICON[entry.kind] || '•'} <b>{speaker(entry)}</b> {entry.text}</li>)}</ol>
  </div>;
}

export function ChatThread({ log, selected, onSelect, showChain = true, separateProcess = false }) {
  const [processTab, setProcessTab] = useState(false);
  const messages = useMemo(() => log.filter((entry) => SHOWN.has(entry.kind)), [log]);
  const chain = useMemo(() => buildChain(log), [log]);
  return <>
    {separateProcess && <div className="chat-tabs" role="tablist" aria-label="Chat details">
      <button type="button" role="tab" aria-selected={!processTab} onClick={() => setProcessTab(false)}>Conversation</button>
      <button type="button" role="tab" aria-selected={processTab} disabled={!selected} onClick={() => setProcessTab(true)}>What happened so far</button>
    </div>}
    <div hidden={separateProcess && processTab}>
    {showChain && log.length > 0 && <div className="chat-chain"><ChainFlow chain={chain} /></div>}
    <ol className="chat-list">{messages.map((entry) => {
      const mine = entry.kind === 'owner' || entry.kind === 'mission';
      const hop = hopOf(entry);
      const who = speaker(entry);
      return <li key={entry.n} className="chat-row" data-mine={mine || undefined} data-kind={entry.kind}>
        {!mine && <Avatar role={who} />}
        <button type="button" className="chat-bubble" aria-label={`${who}: ${entry.text}. Show what happened so far`} data-active={selected?.n === entry.n || undefined} onClick={() => { onSelect(entry); if (separateProcess) setProcessTab(true); }}>
          <span className="chat-name" style={{ color: colorFor(who) }}>{who}{hop && <small> → {hop[1] === who ? hop[0] : hop[1]}</small>}</span>
          <span className="chat-text">{ICON[entry.kind] || ''} {entry.text}</span>
          <time dateTime={entry.t}>{new Date(entry.t).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' })}</time>
        </button>
      </li>;
    })}</ol>
    </div>
    {selected && (!separateProcess || processTab) && <Process entries={log} selected={selected} separate={separateProcess} close={() => { onSelect(null); setProcessTab(false); }} />}
  </>;
}
