import { createElement as h } from 'react';

// Only explicit, unambiguous parent IDs are edges; depth and list order do not imply delegation.
export function buildCabinAgentForest(agents = []) {
  const entries = (Array.isArray(agents) ? agents : []).filter((agent) => agent && typeof agent === 'object')
    .map((agent, index) => ({ agent, index, children: [], parent: null }));
  const counts = new Map();
  for (const { agent } of entries) {
    if (typeof agent.id === 'string' && agent.id) counts.set(agent.id, (counts.get(agent.id) || 0) + 1);
  }
  const byId = new Map(entries.filter(({ agent }) => counts.get(agent.id) === 1).map((entry) => [entry.agent.id, entry]));
  for (const entry of entries) {
    const { id, parentId } = entry.agent;
    if (counts.get(id) === 1 && typeof parentId === 'string' && parentId) entry.parent = byId.get(parentId) || null;
  }

  const visited = new Set();
  const cyclic = new Set();
  for (const entry of entries) {
    const path = [];
    const positions = new Map();
    let node = entry;
    while (node && !visited.has(node) && !positions.has(node)) {
      positions.set(node, path.length);
      path.push(node);
      node = node.parent;
    }
    if (node && positions.has(node)) for (const member of path.slice(positions.get(node))) cyclic.add(member);
    for (const member of path) visited.add(member);
  }
  for (const entry of entries) {
    if (cyclic.has(entry)) entry.parent = null;
    if (entry.parent) entry.parent.children.push(entry);
  }
  const roots = entries.filter((entry) => !entry.parent);
  return {
    chiefs: roots.filter(({ agent }) => agent.isChief === true && !agent.parentId && counts.get(agent.id) === 1),
    others: roots.filter(({ agent }) => !(agent.isChief === true && !agent.parentId && counts.get(agent.id) === 1)),
    counts,
  };
}

const listStyle = { listStyle: 'none', margin: 0, paddingLeft: 14, borderLeft: '1px solid var(--line)' };
const itemStyle = { margin: '6px 0', paddingLeft: 8 };

function Branch({ entry, counts, onSelectAgent, selectedAgentId }) {
  const { agent, children } = entry;
  const name = agent.role || agent.name || 'Agent';
  const selectable = onSelectAgent && counts.get(agent.id) === 1;
  const label = h('span', null,
    h('strong', null, name),
    agent.isChief && name !== 'Chief' ? ' · Chief' : null,
    agent.state ? ` · ${agent.state}` : null,
    agent.model ? ` · ${agent.model}` : null);
  return h('li', { style: itemStyle },
    selectable ? h('button', {
      type: 'button', 'aria-current': agent.id === selectedAgentId ? 'true' : undefined,
      onClick: (event) => { event.stopPropagation(); onSelectAgent(agent.id); },
      className: 'agent-tree-node',
    }, label) : label,
    agent.activity ? h('div', { style: { fontSize: '0.9em', opacity: 0.8, overflowWrap: 'anywhere' } }, agent.activity) : null,
    children.length ? h('ul', { style: listStyle }, children.map((child) =>
      h(Branch, { key: child.index, entry: child, counts, onSelectAgent, selectedAgentId }))) : null);
}

// Pass cabin.agents from /api/cabins/state (or a sessionTask.agents array).
export function CabinAgentTree({ agents, onSelectAgent, selectedAgentId }) {
  const { chiefs, others, counts } = buildCabinAgentForest(agents);
  const branches = (entries) => h('ul', { style: listStyle }, entries.map((entry) =>
    h(Branch, { key: entry.index, entry, counts, onSelectAgent, selectedAgentId })));
  return h('section', { className: 'agent-tree', 'aria-label': 'Cabin agent hierarchy', onClick: (event) => event.stopPropagation() },
    h('h4', null, 'Agent hierarchy'),
    !chiefs.length && !others.length ? h('p', null, 'No agents to show.') : null,
    chiefs.length ? branches(chiefs) : null,
    others.length ? h('div', null,
      h('p', null, 'Other agents (parent not shown)'),
      branches(others)) : null);
}
