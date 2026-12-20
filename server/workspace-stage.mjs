import { createHash, randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

export const STAGE_LIMITS = { files: 5000, bytes: 150 * 1024 * 1024, fileBytes: 10 * 1024 * 1024, diffBytes: 1024 * 1024 };
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', '.next', 'target', 'obj', '.gradle', '.idea', '.vs', 'coverage']);
const SECRET_FILE = /^(\.env(\..*)?|.*\.(pem|pfx|p12|key|keystore|jks)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.npmrc|\.netrc|credentials(\.json)?|secrets?\.(json|ya?ml))$/i;

function failure(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function isInside(root, candidate) {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

const sameDir = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

export async function validateWorkspaceFolder(input, { forbidden = [] } = {}) {
  if (typeof input !== 'string' || input.length > 1024 || !isAbsolute(input)) throw failure('Choose an absolute folder path.');
  let real;
  try {
    real = await realpath(input);
    if (!(await stat(real)).isDirectory()) throw new Error('not a directory');
  } catch {
    throw failure('That folder does not exist or is not accessible.');
  }
  if (parse(real).root === real) throw failure('Choose a project folder, not a drive root.');
  const system = [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  if (system.some((dir) => isInside(dir, real)) || sameDir(real, homedir())) {
    throw failure('That location is protected. Choose a specific project folder.');
  }
  if (forbidden.some((dir) => isInside(dir, real) || isInside(real, dir))) throw failure('That folder overlaps AgenVerse data.');
  return real;
}

export async function validateWorkspaceFolders(inputs, options = {}) {
  const paths = [];
  for (const input of inputs) {
    const path = await validateWorkspaceFolder(input, options);
    if (paths.some((other) => isInside(other, path) || isInside(path, other))) {
      throw failure('Workspace folders must not overlap or repeat.');
    }
    paths.push(path);
  }
  return paths;
}

const hashBuffer = (buffer) => createHash('sha256').update(buffer).digest('hex');

async function walk(root, visit, limits = null) {
  const totals = { files: 0, bytes: 0, skippedDirs: 0, skippedSecrets: 0, skippedLinks: 0 };
  async function recurse(dir, prefix) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch (error) {
      if (dir === root && error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const absolute = join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) { totals.skippedLinks += 1; continue; }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) { totals.skippedDirs += 1; continue; }
        await recurse(absolute, rel);
      } else if (entry.isFile()) {
        if (SECRET_FILE.test(entry.name)) { totals.skippedSecrets += 1; continue; }
        const size = (await lstat(absolute)).size;
        totals.files += 1;
        totals.bytes += size;
        if (limits) {
          if (size > limits.fileBytes) throw failure(`"${rel}" is larger than ${Math.round(limits.fileBytes / 1048576)} MB. Choose a smaller folder.`);
          if (totals.files > limits.files || totals.bytes > limits.bytes) {
            throw failure('That folder is too large to stage safely. Choose a smaller project folder.');
          }
        }
        await visit(absolute, rel, size);
      }
    }
  }
  await recurse(root, '');
  return totals;
}

export async function createStage({ source, sources = source ? [source] : [], stageRoot, id = randomUUID() }) {
  if (!Array.isArray(sources) || !sources.length) throw failure('Choose at least one workspace folder.');
  const base = join(stageRoot, id);
  const files = join(base, 'files');
  await mkdir(files, { recursive: true });
  try {
    const folders = [];
    const totals = { files: 0, bytes: 0, skippedDirs: 0, skippedSecrets: 0, skippedLinks: 0 };
    for (const [index, folderSource] of sources.entries()) {
      const prefix = sources.length === 1 ? '' : `folder-${index + 1}`;
      const root = prefix ? join(files, prefix) : files;
      await mkdir(root, { recursive: true });
      const manifest = {};
      const folderTotals = await walk(folderSource, async (absolute, rel, size) => {
        const buffer = await readFile(absolute);
        manifest[rel] = { sha256: hashBuffer(buffer), size };
        const target = join(root, ...rel.split('/'));
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, buffer);
      }, STAGE_LIMITS);
      for (const key of Object.keys(totals)) totals[key] += folderTotals[key];
      if (totals.files > STAGE_LIMITS.files || totals.bytes > STAGE_LIMITS.bytes) throw failure('The combined folders are too large to stage safely. Choose smaller project folders.');
      folders.push({ source: folderSource, prefix, manifest, totals: folderTotals });
    }
    const stage = { id, base, root: files, folders, totals };
    if (folders.length === 1) Object.assign(stage, { source: folders[0].source, manifest: folders[0].manifest });
    await writeFile(join(base, 'manifest.json'), JSON.stringify({ folders, totals }), 'utf8');
    return stage;
  } catch (error) {
    await rm(base, { recursive: true, force: true });
    throw error;
  }
}

export async function loadStage(base) {
  const saved = JSON.parse(await readFile(join(base, 'manifest.json'), 'utf8'));
  const folders = saved.folders || [{ source: saved.source, prefix: '', manifest: saved.manifest, totals: saved.totals }];
  const stage = { id: parse(base).base, base, root: join(base, 'files'), folders, totals: saved.totals };
  if (folders.length === 1) Object.assign(stage, { source: folders[0].source, manifest: folders[0].manifest });
  return stage;
}

export async function discardStage(stage, stageRoot) {
  if (!isInside(stageRoot, stage.base) || sameDir(stageRoot, stage.base)) throw failure('Refusing to delete outside the staging area.', 500);
  await rm(stage.base, { recursive: true, force: true });
}

function lineDiff(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  const A = a.slice(start, endA);
  const B = b.slice(start, endB);
  const middle = [];
  if (A.length * B.length > 4_000_000) {
    A.forEach((line) => middle.push(['-', line]));
    B.forEach((line) => middle.push(['+', line]));
  } else {
    const width = B.length + 1;
    const table = new Uint32Array((A.length + 1) * width);
    for (let i = A.length - 1; i >= 0; i -= 1) {
      for (let j = B.length - 1; j >= 0; j -= 1) {
        table[i * width + j] = A[i] === B[j] ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < A.length && j < B.length) {
      if (A[i] === B[j]) { middle.push([' ', A[i]]); i += 1; j += 1; }
      else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) { middle.push(['-', A[i]]); i += 1; }
      else { middle.push(['+', B[j]]); j += 1; }
    }
    for (; i < A.length; i += 1) middle.push(['-', A[i]]);
    for (; j < B.length; j += 1) middle.push(['+', B[j]]);
  }
  return [...a.slice(0, start).map((line) => [' ', line]), ...middle, ...a.slice(endA).map((line) => [' ', line])];
}

export function unifiedDiff(oldText, newText, label, context = 3) {
  const split = (text) => (text === '' ? [] : text.replace(/\r\n/g, '\n').split('\n'));
  const ops = lineDiff(split(oldText), split(newText));
  const oldAt = [];
  const newAt = [];
  let o = 1;
  let n = 1;
  for (const [kind] of ops) {
    oldAt.push(o);
    newAt.push(n);
    if (kind !== '+') o += 1;
    if (kind !== '-') n += 1;
  }
  const changed = ops.map(([kind], index) => (kind === ' ' ? -1 : index)).filter((index) => index >= 0);
  if (!changed.length) return '';
  const out = [`--- a/${label}`, `+++ b/${label}`];
  let group = [changed[0], changed[0]];
  const groups = [];
  for (const index of changed.slice(1)) {
    if (index - group[1] <= context * 2) group[1] = index;
    else { groups.push(group); group = [index, index]; }
  }
  groups.push(group);
  for (const [first, last] of groups) {
    const from = Math.max(0, first - context);
    const to = Math.min(ops.length - 1, last + context);
    const slice = ops.slice(from, to + 1);
    const oldCount = slice.filter(([kind]) => kind !== '+').length;
    const newCount = slice.filter(([kind]) => kind !== '-').length;
    out.push(`@@ -${oldCount ? oldAt[from] : oldAt[from] - 1},${oldCount} +${newCount ? newAt[from] : newAt[from] - 1},${newCount} @@`);
    slice.forEach(([kind, line]) => out.push(`${kind}${line}`));
  }
  return out.join('\n');
}

const looksBinary = (buffer) => buffer.subarray(0, 8000).includes(0);

export async function listChanges(stage) {
  if (stage.folders?.length > 1) {
    const entries = await readdir(stage.root, { withFileTypes: true });
    if (entries.some((entry) => !entry.isDirectory() || !stage.folders.some((folder) => folder.prefix === entry.name))) {
      throw failure('Files outside the staged folder directories cannot be reviewed.');
    }
    const changes = [];
    for (const folder of stage.folders) {
      const child = { ...folder, root: join(stage.root, folder.prefix) };
      for (const change of await listChanges(child)) {
        const path = `${folder.prefix}/${change.path}`;
        const diff = change.diff?.replace(`--- a/${change.path}\n+++ b/${change.path}`, `--- a/${path}\n+++ b/${path}`) || null;
        changes.push({ ...change, path, diff, folder: folder.source });
      }
    }
    return changes.sort((a, b) => a.path.localeCompare(b.path));
  }
  const seen = new Set();
  const changes = [];
  await walk(stage.root, async (absolute, rel, size) => {
    seen.add(rel);
    const before = stage.manifest[rel];
    const buffer = await readFile(absolute);
    const hash = hashBuffer(buffer);
    if (before && before.sha256 === hash) return;
    const binary = looksBinary(buffer);
    let diff = null;
    if (!binary && buffer.length <= STAGE_LIMITS.diffBytes) {
      const original = before ? await readFile(join(stage.source, ...rel.split('/'))).catch(() => null) : Buffer.alloc(0);
      if (original && !looksBinary(original) && original.length <= STAGE_LIMITS.diffBytes) {
        diff = unifiedDiff(original.toString('utf8'), buffer.toString('utf8'), rel);
      }
    }
    changes.push({ path: rel, status: before ? 'modified' : 'added', binary, size, diff });
  });
  for (const rel of Object.keys(stage.manifest)) {
    if (!seen.has(rel)) changes.push({ path: rel, status: 'deleted', binary: false, size: 0, diff: null });
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

async function assertNoLinkedParents(source, target) {
  let current = resolve(source);
  for (const segment of relative(current, dirname(target)).split(sep).filter(Boolean)) {
    current = join(current, segment);
    try {
      if ((await lstat(current)).isSymbolicLink()) throw failure('A parent folder is a link; refusing to write through it.');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
  }
}

export async function applyChanges(stage, selectedPaths) {
  if (stage.folders?.length > 1) {
    const pending = new Set((await listChanges(stage)).map((change) => change.path));
    const result = { applied: [], conflicts: [], skipped: [] };
    const groups = new Map(stage.folders.map((folder) => [folder, []]));
    for (const path of selectedPaths) {
      if (!pending.has(path)) { result.skipped.push({ path, reason: 'Not a pending change.' }); continue; }
      const folder = stage.folders.find((entry) => path.startsWith(`${entry.prefix}/`));
      groups.get(folder).push(path.slice(folder.prefix.length + 1));
      pending.delete(path);
    }
    for (const [folder, paths] of groups) {
      if (!paths.length) continue;
      const child = { ...folder, root: join(stage.root, folder.prefix) };
      const applied = await applyChanges(child, paths);
      result.applied.push(...applied.applied.map((entry) => `${folder.prefix}/${entry}`));
      result.conflicts.push(...applied.conflicts.map((entry) => ({ ...entry, path: `${folder.prefix}/${entry.path}` })));
      result.skipped.push(...applied.skipped.map((entry) => ({ ...entry, path: `${folder.prefix}/${entry.path}` })));
    }
    if (result.applied.length) await writeFile(join(stage.base, 'manifest.json'), JSON.stringify({ folders: stage.folders, totals: stage.totals }), 'utf8');
    return result;
  }
  const pending = new Map((await listChanges(stage)).map((change) => [change.path, change]));
  const result = { applied: [], conflicts: [], skipped: [] };
  for (const rel of selectedPaths) {
    const change = pending.get(rel);
    if (!change) { result.skipped.push({ path: rel, reason: 'Not a pending change.' }); continue; }
    const target = resolve(stage.source, ...rel.split('/'));
    if (!isInside(stage.source, target) || sameDir(stage.source, target)) { result.skipped.push({ path: rel, reason: 'Outside the project folder.' }); continue; }
    try {
      await assertNoLinkedParents(stage.source, target);
      const current = await readFile(target).catch((error) => (error.code === 'ENOENT' ? null : Promise.reject(error)));
      const before = stage.manifest[rel];
      if (change.status === 'added' && current) { result.conflicts.push({ path: rel, reason: 'A file now exists at this path.' }); continue; }
      if (change.status !== 'added' && (!current || hashBuffer(current) !== before.sha256)) {
        result.conflicts.push({ path: rel, reason: 'The original file changed after the snapshot.' });
        continue;
      }
      if (change.status === 'deleted') {
        await rm(target, { force: true });
        delete stage.manifest[rel];
      } else {
        await mkdir(dirname(target), { recursive: true });
        const temporary = `${target}.agenverse-${randomUUID().slice(0, 8)}.tmp`;
        const buffer = await readFile(join(stage.root, ...rel.split('/')));
        await copyFile(join(stage.root, ...rel.split('/')), temporary);
        await rename(temporary, target);
        stage.manifest[rel] = { sha256: hashBuffer(buffer), size: buffer.length };
      }
      result.applied.push(rel);
    } catch (error) {
      result.skipped.push({ path: rel, reason: error.status ? error.message : 'The file could not be written.' });
    }
  }
  if (result.applied.length && stage.base) {
    const folders = stage.folders || [{ source: stage.source, prefix: '', manifest: stage.manifest, totals: stage.totals }];
    await writeFile(join(stage.base, 'manifest.json'), JSON.stringify({ folders, totals: stage.totals }), 'utf8');
  }
  return result;
}

// ----- reviewing one file at a time (editor extensions) -----

function splitFolder(stage, path) {
  if (!stage.folders || stage.folders.length <= 1) return { child: stage, rel: path };
  const folder = stage.folders.find((entry) => path.startsWith(`${entry.prefix}/`));
  if (!folder) throw failure('That file is not part of the staged folders.', 404);
  return { child: { ...folder, root: join(stage.root, folder.prefix) }, rel: path.slice(folder.prefix.length + 1), folder };
}

async function persistManifest(stage) {
  if (!stage.base) return;
  const folders = stage.folders || [{ source: stage.source, prefix: '', manifest: stage.manifest, totals: stage.totals }];
  await writeFile(join(stage.base, 'manifest.json'), JSON.stringify({ folders, totals: stage.totals }), 'utf8');
}

const FILE_VIEW_BYTES = 1_000_000;

// Before and after text of one changed file, for a side-by-side editor. `original` is what is on disk now (what Apply
// compares against), `staged` is the agents' version. Binary or very large files come back without text.
export async function readChangeFiles(stage, path) {
  const { child, rel } = splitFolder(stage, path);
  const staged = resolve(child.root, ...rel.split('/'));
  const original = resolve(child.source, ...rel.split('/'));
  if (!isInside(child.root, staged) || !isInside(child.source, original)) throw failure('That path is outside the staged folder.');
  const [after, before] = await Promise.all([
    readFile(staged).catch((error) => (error.code === 'ENOENT' ? null : Promise.reject(error))),
    readFile(original).catch((error) => (error.code === 'ENOENT' ? null : Promise.reject(error))),
  ]);
  const known = child.manifest?.[rel];
  const status = !after ? 'deleted' : known ? 'modified' : 'added';
  const binary = Boolean((after && looksBinary(after)) || (before && looksBinary(before)));
  const tooLarge = Boolean((after && after.length > FILE_VIEW_BYTES) || (before && before.length > FILE_VIEW_BYTES));
  const text = binary || tooLarge ? { original: null, staged: null } : { original: before ? before.toString('utf8') : null, staged: after ? after.toString('utf8') : null };
  return { path, status, binary, tooLarge, ...text };
}

// Rejects individual files: the staged copy goes back to what is on disk now, so the file stops being a change.
// Reverting adopts the current disk state as the new baseline; a later Apply cannot overwrite your own edits.
export async function revertChanges(stage, selectedPaths) {
  const result = { reverted: [], skipped: [] };
  const pending = new Set((await listChanges(stage)).map((change) => change.path));
  for (const path of selectedPaths) {
    if (!pending.has(path)) { result.skipped.push({ path, reason: 'Not a pending change.' }); continue; }
    try {
      const { child, rel } = splitFolder(stage, path);
      const staged = resolve(child.root, ...rel.split('/'));
      const original = resolve(child.source, ...rel.split('/'));
      if (!isInside(child.root, staged) || !isInside(child.source, original)) throw failure('That path is outside the staged folder.');
      await assertNoLinkedParents(child.source, original);
      const current = await readFile(original).catch((error) => (error.code === 'ENOENT' ? null : Promise.reject(error)));
      if (current) {
        await mkdir(dirname(staged), { recursive: true });
        await writeFile(staged, current);
        child.manifest[rel] = { sha256: hashBuffer(current), size: current.length };
      } else {
        await rm(staged, { force: true });
        delete child.manifest[rel];
      }
      result.reverted.push(path);
    } catch (error) {
      result.skipped.push({ path, reason: error.status ? error.message : 'The file could not be restored.' });
    }
  }
  if (result.reverted.length) await persistManifest(stage);
  return result;
}
