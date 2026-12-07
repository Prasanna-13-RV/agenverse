import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const maximumBytes = 128 * 1024;
const chunks = [];
let byteLength = 0;

for await (const chunk of process.stdin) {
  byteLength += chunk.length;
  if (byteLength > maximumBytes) {
    console.error('AgenVerse Claude hook payload exceeded the allowed size.');
    process.exitCode = 0;
    break;
  }
  chunks.push(chunk);
}

if (byteLength <= maximumBytes) {
  try {
    const tokenPath = fileURLToPath(new URL('../data/.claude-hook-token', import.meta.url));
    const token = (await readFile(tokenPath, 'utf8')).trim();
    const port = Number(process.env.PORT || 4173);
    const response = await fetch(`http://127.0.0.1:${port}/api/providers/hooks/claude`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AgenVerse-Hook-Token': token,
      },
      body: Buffer.concat(chunks).toString('utf8'),
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) console.error(`AgenVerse did not accept the Claude event (HTTP ${response.status}).`);
  } catch (error) {
    console.error(`AgenVerse could not record the Claude event: ${error.message}`);
  }
}
