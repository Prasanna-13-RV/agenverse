const CREATED = /^Created (.+?) using /;
const HANDOFF = /^(.+?) → (.+?):/;

export const CHAT_KINDS = new Set(['mission', 'agent', 'coordination', 'message', 'result', 'question', 'approval', 'owner', 'error', 'review', 'tool', 'mcp']);

export function hopOf(entry) {
  if (!entry?.text) return null;
  if (entry.kind === 'agent') {
    const created = CREATED.exec(entry.text);
    return created && entry.role ? [entry.role, created[1]] : null;
  }
  if (entry.kind === 'coordination') {
    const handoff = HANDOFF.exec(entry.text);
    return handoff ? [handoff[1], handoff[2]] : null;
  }
  return null;
}

// Builds the order in which work moved between agents, e.g. Chief → Jira → Chief → Analytics.
export function buildChain(log, limit = 40) {
  const chain = [];
  const push = (role) => { if (chain[chain.length - 1] !== role) chain.push(role); };
  for (const entry of log || []) {
    const hop = hopOf(entry);
    if (!hop) continue;
    push(hop[0]);
    push(hop[1]);
  }
  return chain.length > limit ? chain.slice(-limit) : chain;
}
