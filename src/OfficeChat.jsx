import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { ChatThread } from './ChatThread.jsx';

export function Chat({ state, selectedCabin, active, scroller }) {
  const [missions, setMissions] = useState([]);
  const [current, setCurrent] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const atBottom = useRef(true);
  useEffect(() => {
    if (!active) return undefined;
    let live = true;
    api('/api/missions').then((list) => {
      if (!live) return;
      setMissions(list);
      setCurrent((old) => old || state.cabins.find((cabin) => cabin.id === selectedCabin)?.missionId || state.cabins.find((cabin) => cabin.missionId)?.missionId || list[0]?.id || '');
    }).catch((failure) => { if (live) setError(failure.message); });
    return () => { live = false; };
  }, [active]);
  useEffect(() => {
    const mission = state.cabins.find((cabin) => cabin.id === selectedCabin)?.missionId;
    if (mission) { setCurrent(mission); setData(null); setSelected(null); }
  }, [selectedCabin]);
  useEffect(() => {
    if (!current || !active) return undefined;
    let live = true;
    const load = async () => {
      try {
        const result = await api(`/api/missions/${encodeURIComponent(current)}/log`);
        if (!live) return;
        const node = scroller.current;
        atBottom.current = !node || node.scrollHeight - node.scrollTop - node.clientHeight < 60;
        setData(result); setError('');
      } catch (failure) { if (live) setError(failure.message); }
    };
    void load();
    const timer = setInterval(load, 1500);
    return () => { live = false; clearInterval(timer); };
  }, [current, active, scroller]);
  useLayoutEffect(() => { if (atBottom.current && scroller.current && !selected) scroller.current.scrollTop = scroller.current.scrollHeight; }, [data, selected, scroller]);
  const log = data?.log || [];
  return <div className="chat">
    <div className="log-tools"><select aria-label="Task" value={current} onChange={(event) => { setCurrent(event.target.value); setData(null); setSelected(null); }}>{missions.map((mission) => <option key={mission.id} value={mission.id}>{mission.cabinName} · {mission.status} · {mission.request.slice(0, 40)}</option>)}</select></div>
    {error && <div className="notice" data-tone="error">{error}</div>}
    {!missions.length && !error && <div className="empty">No tasks have run yet. Start one with New task.</div>}
    {data && <ChatThread log={log} selected={selected} onSelect={setSelected} />}
  </div>;
}
