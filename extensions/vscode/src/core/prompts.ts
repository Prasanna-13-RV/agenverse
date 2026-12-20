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
