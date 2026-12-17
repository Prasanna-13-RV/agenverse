import { useMemo, useState } from 'react';
import { shortModel } from './api.js';
import { compact, DAYS, summarizeUsage } from './usage.js';

function Bars({ rows, label }) {
  const max = Math.max(1, ...rows.map((row) => row.total));
  return <div className="table-wrap"><table className="table usage-table"><caption className="sr-only">{label}</caption>
    <thead><tr><th scope="col">{label}</th><th scope="col">Tokens</th><th scope="col" className="usage-bar-col"><span className="sr-only">Share</span></th></tr></thead>
    <tbody>{rows.map((row) => <tr key={row.name}><td>{row.name}{row.note ? <small className="muted"> · {row.note}</small> : null}</td><td className="usage-num">{row.total.toLocaleString()}</td>
      <td className="usage-bar-col"><span className="usage-hbar" style={{ width: `${Math.max(2, (row.total / max) * 100)}%` }} /></td></tr>)}</tbody></table></div>;
}

export function UsagePanel({ tasks }) {
  const data = useMemo(() => summarizeUsage(tasks), [tasks]);
  const [hover, setHover] = useState(null);
  const max = Math.max(1, ...data.days.map((day) => day.input + day.output));
  if (!data.totals.tasks) return <div className="empty">No token usage recorded yet. Counts appear after tasks report usage.</div>;
  const active = hover === null ? null : data.days[hover];
  return <div className="usage">
    <div className="usage-tiles">
      {[['Today', data.totals.today], ['Last 7 days', data.totals.week], ['Last 30 days', data.totals.month]].map(([label, value]) => <div className="usage-tile" key={label}><span className="eyebrow">{label}</span><strong>{value.toLocaleString()}</strong><small className="muted">tokens</small></div>)}
    </div>
    <figure className="usage-chart">
      <figcaption>Tokens per day, last {DAYS} days</figcaption>
      <div className="usage-plot" onMouseLeave={() => setHover(null)}>
        <span className="usage-axis-max">{compact(max)}</span>
        {data.days.map((day, index) => { const total = day.input + day.output; return <button type="button" key={day.key} className="usage-col" aria-label={`${day.label}: ${total.toLocaleString()} tokens in ${day.tasks} task${day.tasks === 1 ? '' : 's'}`}
          onMouseEnter={() => setHover(index)} onFocus={() => setHover(index)} onBlur={() => setHover(null)}>
          <span className="usage-vbar" data-active={hover === index || undefined} style={{ height: total ? `${Math.max(2, (total / max) * 100)}%` : 0 }} />
        </button>; })}
        {active && <div className="usage-tip" role="status" style={{ left: `${((hover + 0.5) / DAYS) * 100}%` }}><strong>{active.label}</strong>
          <span>{(active.input + active.output).toLocaleString()} tokens</span><small>{active.input.toLocaleString()} in · {active.output.toLocaleString()} out · {active.tasks} task{active.tasks === 1 ? '' : 's'}</small></div>}
      </div>
      <div className="usage-xlabels" aria-hidden="true">{data.days.map((day, index) => <span key={day.key}>{index % 2 === (DAYS - 1) % 2 ? day.label : ''}</span>)}</div>
    </figure>
    <div className="usage-split">
      <Bars label="Cabin" rows={data.cabins.map((cabin) => ({ name: cabin.name, total: cabin.total, note: `${cabin.tasks} task${cabin.tasks === 1 ? '' : 's'}` }))} />
      <Bars label="Model" rows={data.models.map((entry) => ({ name: shortModel(entry.model), total: entry.total, note: `${compact(entry.input)} in / ${compact(entry.output)} out` }))} />
    </div>
    <p className="muted usage-note">Counts come from the provider&apos;s usage events and exclude anything it does not report. Copilot bills by premium requests, so tokens show relative effort, not exact cost.</p>
  </div>;
}
