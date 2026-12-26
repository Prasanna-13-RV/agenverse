import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { ChatThread } from './ChatThread.jsx';
import { missionsForCabin } from './office-filter.js';

export function Chat({ state, selectedCabin, active, scroller }) {
  const [missions, setMissions] = useState([]);
  const [current, setCurrent] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const atBottom = useRef(true);
  const missionIds = [...state.cabins, ...(state.sessionTasks || [])].map((cabin) => cabin.missionId).join(',');
  useEffect(() => {
    if (!active) return undefined;
    let live = true;
    api('/api/missions').then((list) => {
      if (!live) return;
      const available = missionsForCabin(list, selectedCabin);
      setMissions(available);
      setCurrent((old) => available.some((mission) => mission.id === old) ? old : available[0]?.id || '');
      setError('');
    }).catch((failure) => { if (live) setError(failure.message); });
    return () => { live = false; };
  }, [active, selectedCabin, missionIds]);
  useEffect(() => { setSelected(null); }, [current]);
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
  const visibleData = data?.id === current ? data : null;
  const log = visibleData?.log || [];
  return <div className="chat">
    <div className="log-tools"><select aria-label="Task" value={current} onChange={(event) => { setCurrent(event.target.value); setData(null); setSelected(null); }}>{missions.map((mission) => <option key={mission.id} value={mission.id}>{mission.cabinName} · {mission.status} · {mission.request.slice(0, 40)}</option>)}</select></div>
    {error && <div className="notice" data-tone="error">{error}</div>}
    {!missions.length && !error && <div className="empty">No tasks have run in {selectedCabin ? 'this cabin' : 'the office'} yet. Start one with New task.</div>}
    {visibleData && <ChatThread key={current} log={log} selected={selected} onSelect={setSelected} separateProcess />}
  </div>;
}
