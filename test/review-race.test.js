import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CabinEngine } from '../server/cabin-engine.mjs';

// Two decisions for the same task at the same moment (website + editor) must not both act on the same files.
test('concurrent decisions on one task are serialised: the second one sees the first one\'s result', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'agenverse-race-'));
  const stageRoot = await mkdtemp(join(tmpdir(), 'agenverse-race-stages-'));
  context.after(() => rm(stageRoot, { recursive: true, force: true }));
  context.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'a.txt'), 'original\n');
  const config = { id: 'c1', name: 'C', index: 0, color: '#fff', provider: 'copilot', chiefModel: null, maxCost: 'high', mcpServers: [], skillIds: [], autoApproveReadOnlyMcp: false, autoMode: false, allowShell: false, chiefMode: 'hands-on', workspace: { mode: 'local', path: folder, paths: [folder] } };
  const engine = new CabinEngine({
    cabinStore: { list: () => [config], get: (id) => (id === 'c1' ? structuredClone(config) : null), getDefaultChiefModel: () => null, resolveSkills: () => [] },
    createClient: () => ({ async start() {}, async stop() {}, async createSession() { throw new Error('not used'); }, async getSessionMetadata() { return undefined; }, async deleteSession() {} }),
    getCatalog: async () => ({ connected: true, models: [{ id: 'sonnet', name: 'Sonnet', costTier: 'medium' }] }),
    stageRoot, discoverServers: async () => [], persist: false,
  });
  const { createStage } = await import('../server/workspace-stage.mjs');
  const stage = await createStage({ sources: [folder], stageRoot });
  await writeFile(join(stage.root, 'a.txt'), 'agent\n');
  const id = 'race-mission';
  engine.missions.push({ id, cabinId: 'c1', cabinName: 'C', request: 'x', status: 'review', provider: 'copilot', chiefModel: 'sonnet', device: 'desktop', workspace: { mode: 'local', folder, folders: [folder], gitlab: false, stageId: stage.id }, createdAt: new Date().toISOString(), updatedAt: '', endedAt: '', dismissed: false, agents: [], log: [], summary: null, error: null, autoApprovals: 0, warnings: [], images: [], changes: { state: 'pending', count: 1, applied: [], conflicts: [], decidedAt: null } });
  const results = await Promise.allSettled([engine.decideChanges(id, { decision: 'approve' }), engine.decideChanges(id, { decision: 'approve' })]);
  assert.equal(await readFile(join(folder, 'a.txt'), 'utf8'), 'agent\n');
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'exactly one decision is applied');
  const refused = results.find((r) => r.status === 'rejected');
  assert.match(refused.reason.message, /no pending changes/, 'the second decision is told there is nothing left to decide');
});
