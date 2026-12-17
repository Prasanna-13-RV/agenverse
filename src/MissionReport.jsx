import { useEffect } from 'react';
import { inlineParts, parseReport, reportAttention, reportFacts, reportOutcome } from './report-text.js';
import { shortModel, STATE_LABEL } from './api.js';

function Inline({ text }) {
  return inlineParts(text).map((part, index) => part.type === 'bold' ? <strong key={index}>{part.text}</strong>
    : part.type === 'code' ? <code key={index}>{part.text}</code> : <span key={index}>{part.text}</span>);
}

// Renders the Chief's Markdown report as React elements (never as HTML).
export function SummaryText({ text, className = 'report-text' }) {
  return <div className={className}>{parseReport(text).map((block, index) => block.type === 'heading' ? <h4 key={index}><Inline text={block.text} /></h4>
    : block.type === 'list' ? <ul key={index}>{block.items.map((item, itemIndex) => <li key={itemIndex}><Inline text={item} /></li>)}</ul>
      : <p key={index}><Inline text={block.text} /></p>)}</div>;
}

const HEADLINE = {
  completed: ['✓', 'Task complete'], review: ['📄', 'Done: changes ready to review'], failed: ['!', 'Task failed'],
  stopped: ['■', 'Stopped by you'], interrupted: ['!', 'Interrupted'],
};

// Compact "what happened" card for a finished task: outcome sentence, facts and attention items.
export function ReportCard({ status, summary, report, error, onOpen, onReview }) {
  const [icon, label] = HEADLINE[status] || ['•', 'Finished'];
  const outcome = reportOutcome(summary) || (status === 'failed' ? error : '') || '';
  const attention = reportAttention(summary);
  const facts = reportFacts(report);
  return <section className="report-card" data-status={status} onClick={(event) => event.stopPropagation()}>
    <header><span className="report-icon" aria-hidden="true">{icon}</span><strong>{label}</strong></header>
    {outcome && <p className="report-outcome">{outcome}</p>}
    {attention.length > 0 && <p className="report-attention">⚑ {attention[0]}{attention.length > 1 ? ` (+${attention.length - 1} more)` : ''}</p>}
    {facts.length > 0 && <div className="report-facts">{facts.map((fact) => <span key={fact} className="chip">{fact}</span>)}</div>}
    <div className="report-actions">
      {(summary || report) && <button type="button" className="btn btn-small" onClick={onOpen}>Read full report</button>}
      {onReview && <button type="button" className="btn btn-small btn-primary" onClick={onReview}>Review changes</button>}
    </div>
  </section>;
}

export function ReportModal({ task, close, onReview }) {
  useEffect(() => {
    const handler = (event) => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  }, [close]);
  const report = task.report || {};
  const [icon, label] = HEADLINE[task.status] || ['•', 'Finished'];
  return <div className="modal" role="dialog" aria-modal="true" aria-labelledby="report-title" onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div className="sheet report-sheet">
      <header><div><div className="eyebrow">{task.name}</div><h2 id="report-title"><span aria-hidden="true">{icon}</span> {label}</h2></div>
        <button className="btn btn-small btn-icon" type="button" aria-label="Close report" onClick={close}>×</button></header>
      <div className="report-body">
        {task.request && <p className="report-request"><span className="eyebrow">You asked</span>{task.request}</p>}
        <div className="report-facts">{reportFacts(report).map((fact) => <span key={fact} className="chip">{fact}</span>)}</div>
        {task.error && <div className="notice" data-tone="error">{task.error}</div>}
        {task.summary ? <SummaryText text={task.summary} /> : <p className="activity">The lead agent did not write a report.</p>}
        {report.agents?.length > 0 && <><h4 className="report-section">Who worked on it</h4><ul className="report-agents">{report.agents.map((agent, index) => <li key={index}>
          <span className="dot" data-state={agent.state} /><strong>{agent.role}</strong><span className="chip">{shortModel(agent.model)}</span><span className="chip">{STATE_LABEL[agent.state] || agent.state}</span>
          {agent.result && <small>{agent.result}</small>}</li>)}</ul></>}
        {report.files?.length > 0 && <><h4 className="report-section">Files changed in the reviewed copy</h4><ul className="report-files">{report.files.map((file) => <li key={file.path}>
          <span className="badge" data-kind={file.status}>{file.status}</span><span>{file.path}</span></li>)}
          {report.fileCount > report.files.length && <li className="activity">…and {report.fileCount - report.files.length} more</li>}</ul></>}
        {report.warnings?.length > 0 && report.warnings.map((warning) => <div key={warning} className="notice" data-tone="warn">⚠ {warning}</div>)}
      </div>
      <footer><span className="notice">{task.status === 'review' ? 'Nothing reaches your project folder until you apply the changes.' : 'Full details are in the Logs tab.'}</span>
        <span style={{ display: 'flex', gap: 8 }}>{onReview && task.changes > 0 && <button className="btn btn-primary" type="button" onClick={onReview}>Review changes</button>}<button className="btn" type="button" onClick={close}>Close</button></span></footer>
    </div>
  </div>;
}
