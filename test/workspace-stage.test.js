import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyChanges, createStage, discardStage, isInside, listChanges, loadStage, unifiedDiff, validateWorkspaceFolder, validateWorkspaceFolders } from '../server/workspace-stage.mjs';

async function project(context) {
  const base = await mkdtemp(join(tmpdir(), 'agenverse-stage-'));
  context.after(() => rm(base, { recursive: true, force: true }));
  const source = join(base, 'project');
  await mkdir(join(source, 'src'), { recursive: true });
  await mkdir(join(source, 'node_modules', 'dep'), { recursive: true });
  await writeFile(join(source, 'src', 'app.js'), 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n');
  await writeFile(join(source, 'README.md'), '# Project\n');
  await writeFile(join(source, '.env'), 'TOKEN=super-secret');
  await writeFile(join(source, 'node_modules', 'dep', 'index.js'), 'ignored');
  return { base, source, stageRoot: join(base, 'stages') };
}

test('staging copies project files, skips secrets and dependencies, and never touches the original', async (context) => {
  const { source, stageRoot } = await project(context);
  const stage = await createStage({ source, stageRoot });
  assert.deepEqual(Object.keys(stage.manifest).sort(), ['README.md', 'src/app.js']);
  assert.equal(stage.totals.skippedSecrets, 1);
  await assert.rejects(stat(join(stage.root, '.env')));
  await writeFile(join(stage.root, 'src', 'app.js'), 'one\ntwo\nTHREE\nfour\nfive\nsix\nseven\n');
  await writeFile(join(stage.root, 'NEW.md'), 'new');
  await writeFile(join(stage.root, '.env'), 'AGENT=wrote-a-secret-file');
  await rm(join(stage.root, 'README.md'));
  const changes = await listChanges(stage);
  assert.deepEqual(changes.map((change) => `${change.status}:${change.path}`), ['added:NEW.md', 'deleted:README.md', 'modified:src/app.js']);
  assert.match(changes[2].diff, /-three\n\+THREE/);
  assert.equal(await readFile(join(source, 'src', 'app.js'), 'utf8'), 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n');
});

test('approving applies only selected changes and refuses to overwrite files edited after the snapshot', async (context) => {
  const { source, stageRoot } = await project(context);
  const stage = await createStage({ source, stageRoot });
  await writeFile(join(stage.root, 'src', 'app.js'), 'changed\n');
  await writeFile(join(stage.root, 'NEW.md'), 'new');
  await writeFile(join(source, 'src', 'app.js'), 'edited by the owner meanwhile');
  const result = await applyChanges(stage, ['src/app.js', 'NEW.md', '../escape.txt', 'README.md']);
  assert.deepEqual(result.applied, ['NEW.md']);
  assert.deepEqual(result.conflicts.map((entry) => entry.path), ['src/app.js']);
  assert.deepEqual(result.skipped.map((entry) => entry.path).sort(), ['../escape.txt', 'README.md']);
  assert.equal(await readFile(join(source, 'src', 'app.js'), 'utf8'), 'edited by the owner meanwhile');
  assert.equal(await readFile(join(source, 'NEW.md'), 'utf8'), 'new');
  await discardStage(stage, stageRoot);
  await assert.rejects(stat(stage.base));
  await assert.rejects(discardStage({ base: source }, stageRoot), /outside the staging area/);
});

test('workspace validation rejects roots, relative paths and files', async (context) => {
  const { base, source } = await project(context);
  await assert.rejects(validateWorkspaceFolder('relative/path'), /absolute/);
  await assert.rejects(validateWorkspaceFolder(join(base, 'missing')), /does not exist/);
  await assert.rejects(validateWorkspaceFolder(join(source, 'README.md')), /does not exist/);
  await assert.rejects(validateWorkspaceFolder(base, { forbidden: [join(base, 'project')] }), /overlaps/);
  assert.equal(await validateWorkspaceFolder(source), source);
  assert.equal(isInside(source, join(source, 'src')), true);
  assert.equal(isInside(source, join(source, '..', 'other')), false);
});

test('multiple folders are staged separately, reloaded and applied to the correct sources', async (context) => {
  const { base, source, stageRoot } = await project(context);
  const second = join(base, 'second');
  await mkdir(second);
  await writeFile(join(second, 'README.md'), 'second original');
  const stage = await createStage({ sources: [source, second], stageRoot });
  await writeFile(join(stage.root, 'folder-1', 'README.md'), 'first changed');
  await writeFile(join(stage.root, 'folder-2', 'README.md'), 'second changed');
  const loaded = await loadStage(stage.base);
  const changes = await listChanges(loaded);
  assert.deepEqual(changes.map((change) => change.path), ['folder-1/README.md', 'folder-2/README.md']);
  assert.match(changes[1].diff, /--- a\/folder-2\/README.md/);
  await writeFile(join(second, 'README.md'), 'owner edit');
  const result = await applyChanges(loaded, changes.map((change) => change.path));
  assert.deepEqual(result.applied, ['folder-1/README.md']);
  assert.deepEqual(result.conflicts.map((item) => item.path), ['folder-2/README.md']);
  assert.equal(await readFile(join(source, 'README.md'), 'utf8'), 'first changed');
  assert.equal(await readFile(join(second, 'README.md'), 'utf8'), 'owner edit');
  assert.deepEqual((await listChanges(await loadStage(stage.base))).map((change) => change.path), ['folder-2/README.md']);
  await discardStage(stage, stageRoot);
});

test('workspace folders cannot repeat or overlap', async (context) => {
  const { source } = await project(context);
  await assert.rejects(validateWorkspaceFolders([source, source]), /overlap or repeat/);
  await assert.rejects(validateWorkspaceFolders([source, join(source, 'src')]), /overlap or repeat/);
});

test('previous single-folder stage manifests remain readable', async (context) => {
  const { source, stageRoot } = await project(context);
  const stage = await createStage({ source, stageRoot });
  await writeFile(join(stage.base, 'manifest.json'), JSON.stringify({ source, manifest: stage.manifest, totals: stage.totals }));
  await writeFile(join(stage.root, 'README.md'), 'updated');
  const loaded = await loadStage(stage.base);
  assert.deepEqual((await listChanges(loaded)).map((item) => item.path), ['README.md']);
  assert.deepEqual((await applyChanges(loaded, ['README.md'])).applied, ['README.md']);
  assert.equal(await readFile(join(source, 'README.md'), 'utf8'), 'updated');
});

test('unified diff groups hunks with context and handles additions and removals', () => {
  assert.equal(unifiedDiff('a\nb\n', 'a\nb\n', 'x'), '');
  const diff = unifiedDiff('a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n', 'a\nB\nc\nd\ne\nf\ng\nh\ni\nj\nk\n', 'file.txt');
  assert.match(diff, /^--- a\/file.txt\n\+\+\+ b\/file.txt\n@@ /);
  assert.match(diff, /-b\n\+B/);
  assert.match(diff, /\+k/);
  assert.equal((diff.match(/^@@/gm) || []).length, 2);
});
