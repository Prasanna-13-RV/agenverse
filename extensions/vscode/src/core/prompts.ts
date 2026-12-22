import type { Cabin } from './types.ts';

/** What the server accepts for one task. */
export const MAX_PROMPT = 4000;

/** Joins a request with code context without going over what the server accepts. */
export function fitPrompt(prompt: string, context: string): string {
  const head = prompt.trim();
  if (!context) return head.slice(0, MAX_PROMPT);
  const room = MAX_PROMPT - head.length - 2;
  if (room < 200) return head.slice(0, MAX_PROMPT);
  return `${head}\n\n${context.length > room ? `${context.slice(0, room - 40)}\n… (shortened)` : context}`;
}

/** Splits "Payments: fix the refund bug" into a cabin and a task, when the text before the colon names a cabin. */
export function parseTarget<T extends Pick<Cabin, 'id' | 'name'>>(prompt: string, cabins: readonly T[]): { cabin?: T; task: string } {
  const colon = prompt.indexOf(':');
  if (colon > 0 && colon < 60) {
    const name = prompt.slice(0, colon).trim().toLowerCase();
    const cabin = cabins.find((entry) => entry.name.toLowerCase() === name || entry.id.toLowerCase() === name);
    if (cabin) return { cabin, task: prompt.slice(colon + 1).trim() };
  }
  return { task: prompt.trim() };
}

/**
 * The path of `file` relative to `folder`, using forward slashes, or null when the file is not inside the folder.
 * Comparison ignores case and slash direction, as Windows paths are case-insensitive.
 */
export function relativeInside(folder: string, file: string): string | null {
  const normalize = (value: string) => value.replaceAll('\\', '/').replace(/\/+$/, '');
  const base = normalize(folder);
  const target = normalize(file);
  if (!base || !target.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return null;
  const rest = target.slice(base.length + 1);
  return rest && !rest.split('/').includes('..') ? rest : null;
}

/**
 * The task sent for "Review, refactor and document this file". The file itself is not pasted here: the cabin works on a
 * copy of the project folder and reads the whole file from there, so the request stays well inside the prompt limit.
 */
export function refactorPrompt(relativePath: string, folderName: string): string {
  return [
    `Review, refactor and document the file "${relativePath}" in the project folder "${folderName}".`,
    '',
    'Work only on that file unless a change cannot be made without another file, and say which file and why.',
    '',
    '1. Read the whole file first (in parts if it is long). Do not skim.',
    '2. Review it for bugs, unclear logic, duplication and risky patterns. Fix real bugs and name each fix.',
    '3. Refactor for readability and structure without changing behaviour or any public name, signature or output. Keep the language, style and formatting of the file.',
    '4. Document it: a short doc comment for every exported or public item and for logic that is not obvious. Do not add comments that only repeat the code.',
    '5. Do not run commands unless the owner allows them. Say which tests should be run afterwards.',
    '',
    'Finish with a report: what you changed and why, what you deliberately left alone, and the risks the owner should check in the diff.',
  ].join('\n');
}
