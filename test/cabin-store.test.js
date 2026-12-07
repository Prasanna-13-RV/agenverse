import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CabinStore } from '../server/cabin-store.mjs';

test('skills, cabin selection and the default Chief model persist without changing existing cabins', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-cabins-'));
  const previous = process.env.AGENVERSE_DATA_DIR;
  process.env.AGENVERSE_DATA_DIR = directory;
  context.after(async () => {
    if (previous === undefined) delete process.env.AGENVERSE_DATA_DIR;
    else process.env.AGENVERSE_DATA_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  });

  const store = await CabinStore.open();
  const existing = store.list()[0];
  assert.equal(store.list().length, 1);
  assert.equal(existing.chiefModel, null);
  await store.setDefaultChiefModel('claude-sonnet-5.5');
  const created = await store.add();
  assert.equal(created.chiefModel, 'claude-sonnet-5.5');
  assert.equal(store.get(existing.id).chiefModel, null);

  const first = await store.saveSkill(null, { name: 'Jira', content: '  # Types\nUse Test Case.\n' });
  const second = await store.saveSkill(null, { name: 'Format', content: 'Add expected results.' });
  await store.update(created.id, { skillIds: [first.id, second.id] });
  await assert.rejects(store.removeSkill(first.id), /Remove this skill from/);
  await assert.rejects(store.update(existing.id, { skillIds: ['skill-aaa'] }), /not found/);
  await assert.rejects(store.saveSkill(null, { name: 'empty', content: ' ' }), /Skill content/);

  const reloaded = await CabinStore.open();
  assert.equal(reloaded.getDefaultChiefModel(), 'claude-sonnet-5.5');
  assert.equal(reloaded.listSkills()[0].content, '  # Types\nUse Test Case.\n');
  assert.deepEqual(reloaded.resolveSkills(reloaded.get(created.id).skillIds).map((skill) => skill.name), ['Jira', 'Format']);
  await reloaded.saveSkill(first.id, { name: 'Jira', content: 'Updated.' });
  assert.equal(reloaded.resolveSkills([first.id])[0].content, 'Updated.');
});

test('opening existing cabin data preserves all cabins', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'agenverse-cabins-old-'));
  const previous = process.env.AGENVERSE_DATA_DIR;
  process.env.AGENVERSE_DATA_DIR = directory;
  context.after(async () => {
    if (previous === undefined) delete process.env.AGENVERSE_DATA_DIR;
    else process.env.AGENVERSE_DATA_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  });
  await writeFile(join(directory, 'cabins.json'), JSON.stringify({ version: 1, cabins: [{ id: 'existing-1' }, { id: 'existing-2' }] }));
  const store = await CabinStore.open();
  assert.deepEqual(store.list().map((entry) => entry.id), ['existing-1', 'existing-2']);
  assert.deepEqual(store.listSkills(), []);
});
