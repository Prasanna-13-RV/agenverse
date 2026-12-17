// Helpers for the task report: the Chief's final Markdown answer plus counts recorded by the engine.

// Parses the small Markdown subset the Chief is asked to use into blocks: headings, bullet lists and paragraphs.
export function parseReport(text) {
  const blocks = [];
  let list = null;
  let paragraph = null;
  const close = () => { list = null; paragraph = null; };
  for (const raw of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) { close(); continue; }
    const heading = line.match(/^#{1,4}\s+(.+?)\s*#*$/) || line.match(/^\*\*([^*]+?):?\*\*:?$/);
    if (heading) { close(); blocks.push({ type: 'heading', text: heading[1] }); continue; }
    const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (bullet) {
      paragraph = null;
      if (!list) { list = { type: 'list', items: [] }; blocks.push(list); }
      list.items.push(bullet[1]);
      continue;
    }
    list = null;
    if (!paragraph) { paragraph = { type: 'paragraph', text: line }; blocks.push(paragraph); }
    else paragraph.text += ` ${line}`;
  }
  return blocks;
}

// Splits **bold** and `code` so they can be rendered without HTML injection.
export function inlineParts(text) {
  return String(text || '').split(/(\*\*[^*]+\*\*|`[^`]+`)/).filter(Boolean).map((part) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return { type: 'bold', text: part.slice(2, -2) };
    if (/^`[^`]+`$/.test(part)) return { type: 'code', text: part.slice(1, -1) };
    return { type: 'text', text: part };
  });
}

const plain = (text) => inlineParts(text).map((part) => part.text).join('');

// One plain sentence answering "what happened?": the Outcome section, or the first sentence of the report.
export function reportOutcome(text) {
  const blocks = parseReport(text);
  const index = blocks.findIndex((block) => block.type === 'heading' && /outcome|summary|result/i.test(block.text));
  const after = index >= 0 ? blocks.slice(index + 1) : blocks;
  const first = after.find((block) => block.type !== 'heading');
  if (!first) return '';
  const value = first.type === 'list' ? first.items[0] : first.text;
  return plain(value).replace(/\s+/g, ' ').trim().slice(0, 300);
}

// The "Needs your attention" section, unless it says there is nothing.
export function reportAttention(text) {
  const blocks = parseReport(text);
  const index = blocks.findIndex((block) => block.type === 'heading' && /attention|next step|follow.?up|action/i.test(block.text));
  if (index < 0) return [];
  const items = [];
  for (const block of blocks.slice(index + 1)) {
    if (block.type === 'heading') break;
    items.push(...(block.type === 'list' ? block.items : [block.text]));
  }
  return items.map(plain).filter((item) => !/^(nothing|none|n\/a|no action needed)\.?$/i.test(item.trim()));
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min`;
}

// Short facts for chips, e.g. ["12 min", "3 helper agents", "5 files changed"].
export function reportFacts(report) {
  if (!report) return [];
  const tokens = typeof report.tokens === 'number' ? report.tokens : (report.tokens?.input || 0) + (report.tokens?.output || 0);
  const count = (value, one, many = `${one}s`) => `${value} ${value === 1 ? one : many}`;
  return [
    formatDuration(report.durationMs),
    report.agentCount ? count(report.agentCount, 'helper agent') : 'Done by the lead agent',
    report.fileCount ? count(report.fileCount, 'file changed', 'files changed') : null,
    report.approvals ? count(report.approvals, 'approval') : null,
    tokens ? `${tokens.toLocaleString()} tokens` : null,
  ].filter(Boolean);
}

// A cabin task that posts a report to Jira or GitLab through that cabin's MCP servers (writes still ask for approval).
export function sharePrompt(target, mission) {
  const intro = target.kind === 'jira'
    ? `Add the report below as a comment on Jira issue ${target.value} using the Jira MCP tools.`
    : `Add the report below as a note on the GitLab merge request ${target.value} using the GitLab MCP tools.`;
  const head = `${intro} Post it as written (keep the headings and bullets), do nothing else, and reply with a link to the comment.\n\nAgenVerse report for "${mission.request}":\n\n`;
  return head + String(mission.summary || '').slice(0, 3900 - head.length);
}
