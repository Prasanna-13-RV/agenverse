// Packages the VS Code extension and places the .vsix where the website serves it (/downloads/agenverse.vsix).
// Runs on Windows, in Docker and on Vercel, so it avoids shell-specific commands.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const extension = join(root, 'extensions', 'vscode');
// On Windows npm is a .cmd file, which Node only starts through the shell.
const run = (args, cwd) => execFileSync('npm', args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });

if (!existsSync(join(extension, 'node_modules'))) run(['ci', '--no-audit', '--no-fund'], extension);
run(['run', 'package'], extension);

const built = readdirSync(extension).filter((name) => /^agenverse-.*\.vsix$/.test(name));
if (built.length !== 1) throw new Error(`Expected one packaged extension, found ${built.length}.`);
const downloads = join(root, 'public', 'downloads');
mkdirSync(downloads, { recursive: true });
for (const name of readdirSync(downloads)) if (name.endsWith('.vsix')) rmSync(join(downloads, name));
copyFileSync(join(extension, built[0]), join(downloads, 'agenverse.vsix'));
console.log(`Website download ready: public/downloads/agenverse.vsix (from ${built[0]})`);
