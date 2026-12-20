import { useEffect, useMemo, useState } from 'react';
import { OfficeShell } from '../../../src/Office.jsx';
import { host } from './host.js';

const EMPTY_SNAPSHOT = { cabins: [], sessionTasks: [], questions: [], approvals: [], activity: [] };
const CONNECTING = { phase: 'connecting', message: 'Connecting to AgenVerse…' };

function ConnectionNotice({ connection }) {
  const busy = connection.phase === 'connecting' || connection.phase === 'reconnecting';
  return <div className="connection-card" role="status">
    <span className="connection-icon" aria-hidden="true">{busy ? '⟳' : '⏻'}</span>
    <h2>{busy ? connection.message : 'AgenVerse is not connected'}</h2>
    {!busy && <p>{connection.message}</p>}
    {connection.hint && <p className="hint">{connection.hint}</p>}
    {!busy && <div className="row"><button className="btn btn-primary" type="button" onClick={() => host.command('reconnect')}>Reconnect</button></div>}
  </div>;
}

// The office inside the editor: the same React office as the browser, fed by the extension host instead of the server.
export function ExtensionOffice() {
  const [state, setState] = useState({ connection: CONNECTING, snapshot: null, sessions: [] });
  const [incoming, setIncoming] = useState(null);
  useEffect(() => host.on((message) => {
    if (message.type === 'state') setState(message.state);
    else if (message.type === 'focus' || message.type === 'new-task') setIncoming({ ...message, key: Date.now() });
  }), []);
  useEffect(() => { host.ready(); }, []);
  const snapshot = useMemo(() => state.snapshot ?? EMPTY_SNAPSHOT, [state.snapshot]);
  const connected = state.connection.phase === 'connected';
  useEffect(() => { document.body.classList.toggle('disconnected', !connected && !state.snapshot); }, [connected, state.snapshot]);
  return <OfficeShell
    state={snapshot}
    connection={connected ? 'live' : 'reconnecting'}
    sessions={state.sessions}
    incoming={incoming}
    onReview={(cabin) => host.command('review', { missionId: cabin.missionId })}
    connectionNotice={connected ? null : <ConnectionNotice connection={state.connection} />}
  />;
}
