import { formatDuration, plural, shortModel, STATE_LABEL, STATUS_LABEL } from '../core/format.ts';
import type { MissionStatus, TaskReport } from '../core/types.ts';

export interface ReportInput {
  name: string;
  request: string | null;
  status: MissionStatus;
  summary: string | null;
  report: TaskReport | null;
  error: string | null;
}

// The Chief's text is model-written, so raw HTML in it is defused before it reaches the Markdown preview.
const defuse = (text: string): string => text.replaceAll('<', '&lt;');

/** The finished task as a Markdown document: what was asked, the Chief's report, then who did what and which files changed. */
export function reportMarkdown(input: ReportInput): string {
  const lines: string[] = [`# ${defuse(input.name)}: ${STATUS_LABEL[input.status]}`, ''];
  if (input.request) lines.push(`> ${defuse(input.request).replace(/\n+/g, '\n> ')}`, '');
  const report = input.report;
  if (report) {
    const tokens = report.tokens.input + report.tokens.output;
    const facts = [
      formatDuration(report.durationMs),
      report.agentCount ? plural(report.agentCount, 'helper agent') : 'done by the lead agent',
      report.fileCount ? plural(report.fileCount, 'file') + ' changed' : null,
      report.approvals ? plural(report.approvals, 'approval') : null,
      report.handoffs ? plural(report.handoffs, 'hand-off') : null,
      tokens ? `${tokens.toLocaleString()} tokens` : null,
    ].filter(Boolean);
    lines.push(facts.join(' · '), '');
  }
  if (input.error) lines.push(`**Error:** ${defuse(input.error)}`, '');
  lines.push(input.summary ? defuse(input.summary) : '_The lead agent did not write a report._', '');
  if (report?.agents.length) {
    lines.push('## Who worked on it', '', '| Agent | Model | Result |', '| --- | --- | --- |');
    for (const agent of report.agents) lines.push(`| ${defuse(agent.role)} | ${shortModel(agent.model)} | ${STATE_LABEL[agent.state]}${agent.result ? `: ${defuse(agent.result).replace(/\|/g, '\\|').replace(/\n/g, ' ')}` : ''} |`);
    lines.push('');
  }
  if (report?.files.length) {
    lines.push('## Files changed in the reviewed copy', '', ...report.files.map((file) => `- \`${file.path}\` (${file.status})`));
    if (report.fileCount > report.files.length) lines.push(`- …and ${report.fileCount - report.files.length} more`);
    lines.push('');
  }
  for (const warning of report?.warnings ?? []) lines.push(`> ⚠ ${defuse(warning)}`, '');
  return `${lines.join('\n').trimEnd()}\n`;
}
