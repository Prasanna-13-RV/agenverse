import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function copilotConfigPath() {
  return join(process.env.COPILOT_HOME || join(homedir(), '.copilot'), 'mcp-config.json');
}

// Only names, transport and host are returned. Headers, URLs with credentials and tokens never leave this function.
export async function discoverMcpServers(path = copilotConfigPath()) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new Error('The Copilot MCP configuration could not be read.');
  }
  const servers = parsed?.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : {};
  return Object.entries(servers).map(([name, config]) => {
    let host = null;
    try {
      host = typeof config?.url === 'string' ? new URL(config.url).hostname : null;
    } catch {
      host = null;
    }
    return {
      name: String(name).slice(0, 120),
      type: typeof config?.type === 'string' ? config.type.slice(0, 20) : 'stdio',
      host,
      hasCredentials: Boolean(config?.headers && Object.keys(config.headers).length),
    };
  });
}
