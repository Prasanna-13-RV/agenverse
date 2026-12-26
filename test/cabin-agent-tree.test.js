import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildCabinAgentForest, CabinAgentTree } from '../src/CabinAgentTree.js';

const chief = { id: 'chief', role: 'Chief', isChief: true, parentId: null, state: 'working' };
const worker = { id: 'worker', role: 'Worker', parentId: 'chief', depth: 1 };
const helper = { id: 'helper', role: 'Helper', parentId: 'worker', depth: 2 };

test('builds and renders nested real relationships regardless of input order', () => {
  const agents = [helper, chief, worker];
  const forest = buildCabinAgentForest(agents);
  assert.equal(forest.chiefs[0].agent, chief);
  assert.equal(forest.chiefs[0].children[0].agent, worker);
  assert.equal(forest.chiefs[0].children[0].children[0].agent, helper);
  assert.equal(forest.others.length, 0);
  const html = renderToStaticMarkup(createElement(CabinAgentTree, { agents, onSelectAgent() {}, selectedAgentId: 'worker' }));
  assert.match(html, /Chief<\/strong> · working.*<ul[^>]*>.*aria-current="true".*Worker.*<ul[^>]*>.*Helper/);
});

test('selecting an agent passes its ID and does not trigger a surrounding cabin card', () => {
  let selected;
  let stopped = false;
  const tree = CabinAgentTree({ agents: [chief], onSelectAgent: (id) => { selected = id; } });
  const branch = tree.props.children[2].props.children[0];
  const row = branch.type(branch.props);
  row.props.children[0].props.onClick({ stopPropagation() { stopped = true; } });
  assert.equal(selected, 'chief');
  assert.equal(stopped, true);
});

test('keeps missing, ambiguous and cyclic parents separate without losing descendants', () => {
  const agents = [
    chief, { id: 'orphan', role: 'Orphan', parentId: 'missing', depth: 1 },
    { id: 'child', role: 'Child', parentId: 'orphan' },
    { id: 'a', role: 'A', parentId: 'b' }, { id: 'b', role: 'B', parentId: 'a' },
    { id: 'self', role: 'Self', parentId: 'self' },
    { id: 'duplicate', role: 'Duplicate 1', parentId: 'chief' },
    { id: 'duplicate', role: 'Duplicate 2', parentId: 'chief' },
    { id: 'ambiguous', role: 'Ambiguous', parentId: 'duplicate' },
    { id: 'unknown', role: 'Unknown', depth: 1 },
  ];
  const { chiefs, others } = buildCabinAgentForest(agents);
  assert.equal(chiefs[0].children.length, 0);
  assert.deepEqual(others.map(({ agent }) => agent.role), ['Orphan', 'A', 'B', 'Self', 'Duplicate 1', 'Duplicate 2', 'Ambiguous', 'Unknown']);
  assert.equal(others[0].children[0].agent.role, 'Child');
  const html = renderToStaticMarkup(createElement(CabinAgentTree, { agents }));
  assert.match(html, /Other agents \(parent not shown\)/);
  for (const { role } of agents) assert.match(html, new RegExp(`>${role}<`));
});

test('handles empty and parentless non-chief agents without inventing a chief', () => {
  assert.match(renderToStaticMarkup(createElement(CabinAgentTree)), /No agents to show/);
  const html = renderToStaticMarkup(createElement(CabinAgentTree, {
    agents: [{ id: 'external', role: 'External Copilot', depth: 0 }, { id: 'helper', role: 'Helper', depth: 1 }],
  }));
  assert.match(html, /Other agents \(parent not shown\)/);
  assert.match(html, /External Copilot/);
  assert.match(html, /Helper/);
  assert.doesNotMatch(html, />Chief</);
});
