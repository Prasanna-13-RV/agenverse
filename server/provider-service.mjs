import { spawnSync } from 'node:child_process';
import { CopilotClient } from '@microsoft/copilot-sdk';

function commandResult(command, args) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  if (result.error) {
    return { connected: false, message: result.error.code === 'ENOENT' ? 'CLI not found on PATH.' : 'The CLI check could not complete.' };
  }
  return { result, stdout: result.stdout || '' };
}

export async function checkClaudeCli() {
  const check = commandResult('claude', ['auth', 'status', '--json']);
  if (!check.result) return check;
  if (check.result.status !== 0) return { connected: false, message: 'Claude CLI authentication could not be verified.' };

  try {
    const status = JSON.parse(check.stdout);
    const connected = status.loggedIn === true || status.authenticated === true;
    return { connected, message: connected ? 'Claude CLI is authenticated.' : 'Claude CLI is installed but not authenticated.' };
  } catch {
    return { connected: false, message: 'Claude CLI returned an unreadable authentication status.' };
  }
}

export async function checkCopilot() {
  const client = new CopilotClient({
    mode: 'coding-agent',
    github: { useLoggedInUser: true },
    observability: { logLevel: 'error' },
  });
  let started = false;
  try {
    await client.start();
    started = true;
    const auth = await client.getAuthStatus();
    if (!auth.isAuthenticated) {
      return { connected: false, message: 'Copilot is not authenticated.' };
    }
    const models = await client.listModels();
    return {
      connected: true,
      message: 'Copilot is authenticated and its model catalog is available.',
      models: models.map(({ id, name, vendor, capabilities, modelPickerPriceCategory, supportedReasoningEfforts }) => ({
        id,
        name,
        vendor: vendor || null,
        contextWindow: capabilities?.limits?.max_context_window_tokens ?? null,
        reasoningEfforts: supportedReasoningEfforts || [],
        costTier: modelPickerPriceCategory || null,
      })),
    };
  } catch (error) {
    return {
      connected: false,
      message: 'Copilot authentication or model discovery failed.',
    };
  } finally {
    if (started) await client.stop();
  }
}

export async function checkLibreChat({ endpoint, agentName, apiKey }) {
  let base;
  try {
    base = new URL(endpoint);
  } catch {
    return { connected: false, message: 'Enter a valid LibreChat URL.' };
  }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) {
    return { connected: false, message: 'Use an HTTP(S) URL without embedded credentials.' };
  }
  if (!agentName.trim() || !apiKey) {
    return { connected: false, message: 'An agent name and API key are required.' };
  }

  const target = new URL('/api/agents', base);
  try {
    const response = await fetch(target, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    });
    if (response.status === 401 || response.status === 403) {
      return { connected: false, message: 'LibreChat rejected the supplied API key.' };
    }
    if (!response.ok) {
      return { connected: false, message: `LibreChat returned HTTP ${response.status} for its agents endpoint.` };
    }
    const payload = await response.json();
    const agents = Array.isArray(payload) ? payload : payload?.agents;
    if (!Array.isArray(agents)) {
      return { connected: false, message: 'LibreChat responded, but its agents endpoint returned an unexpected format.' };
    }
    const agent = agents.find((item) => item?.name === agentName || item?.id === agentName);
    if (!agent) return { connected: false, message: 'The API key is accepted, but the configured agent was not found.' };
    return { connected: true, message: 'LibreChat is authenticated and the configured agent is available.' };
  } catch (error) {
    return { connected: false, message: error.name === 'TimeoutError' ? 'LibreChat connection timed out.' : 'Unable to reach the LibreChat agents endpoint.' };
  }
}

export function normalizeProviderConfig(input) {
  const endpoint = typeof input.libreChatEndpoint === 'string' ? input.libreChatEndpoint.trim() : '';
  const agentName = typeof input.libreChatAgentName === 'string' ? input.libreChatAgentName.trim() : '';
  if (endpoint.length > 2048 || agentName.length > 120) throw new Error('LibreChat settings exceed the allowed length.');
  if (endpoint) {
    const parsed = new URL(endpoint);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error('LibreChat URL must use HTTP(S) and must not contain embedded credentials.');
    }
  }
  return { libreChatEndpoint: endpoint, libreChatAgentName: agentName };
}
