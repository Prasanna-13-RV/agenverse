import { createHash, randomUUID } from 'node:crypto';
import { relative, resolve, sep } from 'node:path';

const SECRET_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\b(?:sk-ant-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b/g,
  /\b(?:api[_-]?key|(?:access|refresh|id)[_-]?token|token|password|passwd|secret|credential|authorization|client[_-]?secret)\s*[:=]\s*(['"]?)[^\s,;'"`]+/gi,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
  /\b\d{3}[-.\s]\d{2}[-.\s]\d{4}\b/g,
  /\b(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g,
];

export function sanitizeText(value, maximum = 240) {
  if (typeof value !== 'string') return '';
  return SECRET_PATTERNS.reduce((text, pattern) => text.replace(pattern, '[redacted]'), value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maximum);
}

// Redacts secret-like values but keeps line breaks and indentation, for owner-facing diffs and approval details.
export function sanitizeMultiline(value, maximum = 3000) {
  if (typeof value !== 'string') return '';
  return SECRET_PATTERNS.reduce((text, pattern) => text.replace(pattern, '[redacted]'), value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .slice(0, maximum);
}

export function safeRelativePath(value, workspaceRoot) {
  if (typeof value !== 'string' || value.length > 4096 || typeof workspaceRoot !== 'string' || !workspaceRoot) return null;
  const absolute = resolve(workspaceRoot, value);
  const rel = relative(workspaceRoot, absolute);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || resolve(absolute) === resolve(workspaceRoot)) return null;
  const normalized = rel.split(sep).join('/');
  if (/(^|\/)(?:\.env(?:\..*)?|credentials?|secrets?)(?:\/|$)/i.test(normalized)) return '[redacted path]';
  return sanitizeText(normalized, 240) || null;
}

function providerId(event) {
  return typeof event?.id === 'string' && event.id.length <= 200 ? event.id : randomUUID();
}

function eventBase(event, context) {
  const agentId = typeof event.agentId === 'string' && event.agentId
    ? event.agentId
    : context.agentId || null;
  return {
    providerEventId: providerId(event),
    timestamp: typeof event.timestamp === 'string' && !Number.isNaN(Date.parse(event.timestamp))
      ? new Date(event.timestamp).toISOString()
      : new Date().toISOString(),
    sessionId: context.sessionId,
    provider: 'copilot',
    model: sanitizeText(event.data?.model || context.model || '', 120) || null,
    agentId,
    taskId: context.taskId,
    tool: null,
    filePath: null,
    commandSummary: null,
    status: null,
    message: null,
    fromAgent: null,
    toAgent: null,
    attributionSource: event.agentId ? 'copilot_provider_agent_id' : 'copilot_session_assignment',
  };
}

function toolPath(event, workspaceRoot) {
  const args = event.data?.arguments;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  for (const key of ['filePath', 'file_path', 'path', 'target']) {
    const candidate = args[key];
    if (typeof candidate === 'string') return safeRelativePath(candidate, workspaceRoot);
  }
  return null;
}

export function normalizeCopilotEvent(event, context) {
  if (!event || typeof event.type !== 'string' || !context?.sessionId || !context?.taskId || !context?.workspaceRoot) return [];
  const base = eventBase(event, context);
  const data = event.data || {};
  switch (event.type) {
    case 'session.start':
      return [{ ...base, eventType: event.type, status: 'working', message: 'Copilot session started.' }];
    case 'user.message': {
      const source = typeof data.source === 'string' ? data.source : '';
      const interAgentId = source.startsWith('agent-') ? source.slice('agent-'.length) : null;
      const automation = source.startsWith('automation-');
      const ownerMessage = source === 'user' || (!source && !event.agentId);
      return [{
        ...base,
        agentId: event.agentId || interAgentId,
        attributionSource: event.agentId ? 'copilot_provider_agent_id'
          : interAgentId ? 'copilot_inter_agent_source'
            : ownerMessage ? 'user' : automation ? 'provider_automation_source' : 'unattributed',
        eventType: event.type,
        status: null,
        message: ownerMessage ? 'Owner task was delivered to Copilot.'
          : interAgentId ? 'An inter-agent message was delivered.'
            : automation ? 'An automated instruction was delivered to the session.'
            : 'A message was delivered to the session.',
      }];
    }
    case 'assistant.turn_start':
      return [{ ...base, eventType: event.type, status: 'working', message: 'Copilot started a response turn.' }];
    case 'assistant.message':
      return [{
        ...base,
        model: sanitizeText(data.model || context.model || '', 120) || null,
        eventType: event.type,
        status: 'working',
        message: 'Copilot produced a response.',
      }];
    case 'assistant.turn_end':
      return [{ ...base, eventType: event.type, status: 'working', message: 'Copilot response turn ended.' }];
    case 'tool.execution_start':
      return [{
        ...base,
        tool: sanitizeText(data.toolName || '', 100) || null,
        filePath: toolPath(event, context.workspaceRoot),
        commandSummary: /^(?:bash|powershell|local_shell|shell)$/i.test(data.toolName || '') ? 'Shell action requested.' : null,
        eventType: event.type,
        status: 'working',
        message: `Copilot started ${sanitizeText(data.toolName || 'a tool', 100)}.`,
      }];
    case 'tool.execution_complete': {
      const completion = {
        ...base,
        tool: sanitizeText(data.toolName || '', 100) || null,
        eventType: event.type,
        status: data.success === true ? 'working' : 'rejected',
        message: data.success === true
          ? `Copilot completed ${sanitizeText(data.toolName || 'a tool', 100)}.`
          : `Copilot tool ${sanitizeText(data.toolName || 'execution', 100)} failed.`,
      };
      const changes = Array.isArray(data.fileEdits)
        ? data.fileEdits.map((edit, index) => {
          const filePath = safeRelativePath(edit?.path, context.workspaceRoot);
          return filePath ? {
            ...base,
            providerEventId: `${base.providerEventId}:file:${index}`,
            tool: completion.tool,
            filePath,
            eventType: 'file.changed',
            status: 'working',
            message: 'Copilot changed a workspace file.',
          } : null;
        }).filter(Boolean)
        : [];
      return [completion, ...changes];
    }
    case 'permission.requested':
      return [{
        ...base,
        providerEventId: sanitizeText(data.requestId || '', 200) || base.providerEventId,
        tool: sanitizeText(data.permissionRequest?.kind || '', 100) || null,
        eventType: event.type,
        status: 'waiting',
        message: 'Copilot is waiting for an owner decision.',
      }];
    case 'permission.completed': {
      const humanDecision = data.decisionSource === 'human_response';
      const approved = typeof data.result?.kind === 'string' && data.result.kind.startsWith('approved');
      const rejected = data.result?.kind === 'rejected';
      return [{
        ...base,
        providerEventId: humanDecision && data.requestId
          ? `${sanitizeText(data.requestId, 180)}:owner-decision`
          : base.providerEventId,
        eventType: humanDecision ? 'permission.decision' : event.type,
        status: approved ? 'working' : rejected ? 'rejected' : null,
        message: humanDecision
          ? approved ? 'Owner approved the requested action once.' : rejected ? 'Owner rejected the requested action.' : 'Owner responded to the permission request.'
          : 'Copilot runtime resolved a permission request.',
        attributionSource: humanDecision ? 'human_owner_decision' : base.attributionSource,
      }];
    }
    case 'subagent.started':
      return [{
        ...base,
        agentId: typeof event.agentId === 'string' ? event.agentId : null,
        attributionSource: event.agentId ? 'copilot_provider_agent_id' : 'unattributed',
        eventType: event.type,
        status: 'handoff',
        message: `Copilot delegated to ${sanitizeText(data.agentDisplayName || data.agentName || 'a subagent', 100)}.`,
        fromAgent: data.parentId ? null : context.agentId,
        toAgent: typeof event.agentId === 'string' ? event.agentId : null,
      }];
    case 'subagent.completed':
      return [{
        ...base,
        eventType: event.type,
        status: 'working',
        message: 'A Copilot subagent completed its task.',
        fromAgent: typeof event.agentId === 'string' ? event.agentId : null,
      }];
    case 'subagent.failed':
      return [{
        ...base,
        eventType: event.type,
        status: 'rejected',
        message: 'A Copilot subagent task failed.',
        fromAgent: typeof event.agentId === 'string' ? event.agentId : null,
      }];
    case 'session.error':
      return [{
        ...base,
        eventType: event.type,
        status: 'rejected',
        message: sanitizeText(data.message, 240) || 'Copilot reported a session error.',
      }];
    default:
      return [];
  }
}

export function normalizeClaudeHook(payload, { receivedAt = new Date().toISOString(), workspaceRoot } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const sourceEvent = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : '';
  const sessionId = typeof payload.session_id === 'string' ? sanitizeText(payload.session_id, 160) : '';
  if (!sessionId || !sourceEvent) return null;

  const toolName = sanitizeText(payload.tool_name || '', 100) || null;
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  const isFailure = sourceEvent === 'PostToolUseFailure' || sourceEvent === 'StopFailure' || sourceEvent === 'SubagentStop' && payload.is_error === true;
  const output = {
    providerEventId: sanitizeText(payload.hook_event_id || payload.tool_use_id || '', 200) || null,
    timestamp: typeof payload.timestamp === 'string' && !Number.isNaN(Date.parse(payload.timestamp))
      ? new Date(payload.timestamp).toISOString()
      : receivedAt,
    sessionId,
    provider: 'claude',
    model: sanitizeText(payload.model || '', 120) || null,
    agentId: sanitizeText(payload.agent_id || payload.agentId || '', 160) || null,
    taskId: sanitizeText(payload.task_id || '', 160) || null,
    tool: toolName,
    filePath: safeRelativePath(input.file_path || input.filePath || input.path || '', workspaceRoot),
    commandSummary: /^(?:bash|powershell|shell)$/i.test(toolName || '') ? 'Claude requested a shell action.' : null,
    status: null,
    message: null,
    fromAgent: null,
    toAgent: null,
    attributionSource: payload.agent_id || payload.agentId ? 'claude_provider_agent_id' : 'unattributed',
  };

  const mappings = {
    SessionStart: ['session.start', 'working', 'Claude Code session started.'],
    UserPromptSubmit: ['user.message', null, 'User submitted a prompt to Claude Code.'],
    PreToolUse: ['tool.execution_start', 'working', `Claude Code started ${toolName || 'a tool'}.`],
    PermissionRequest: ['permission.requested', 'waiting', 'Claude Code is waiting for an owner decision.'],
    PermissionDenied: ['permission.completed', 'rejected', 'Claude Code permission was denied.'],
    PostToolUse: ['tool.execution_complete', 'working', `Claude Code completed ${toolName || 'a tool'}.`],
    PostToolUseFailure: ['tool.execution_complete', 'rejected', `Claude Code ${toolName || 'tool'} failed.`],
    SubagentStart: ['subagent.started', 'handoff', `Claude Code delegated to ${sanitizeText(payload.agent_name || payload.agent_type || 'a subagent', 100)}.`],
    SubagentStop: ['subagent.completed', isFailure ? 'rejected' : 'working', 'Claude Code subagent finished.'],
    TaskCreated: ['task.created', 'working', 'Claude Code created a task.'],
    TaskCompleted: ['task.completed', 'done', 'Claude Code completed a task.'],
    Stop: ['task.completed', 'done', 'Claude Code completed a turn.'],
    StopFailure: ['task.failed', 'rejected', 'Claude Code turn failed.'],
    SessionEnd: ['session.end', 'idle', 'Claude Code session ended.'],
  };
  const mapping = mappings[sourceEvent];
  if (!mapping) return null;
  output.eventType = mapping[0];
  output.status = mapping[1];
  output.message = mapping[2];
  if (sourceEvent === 'UserPromptSubmit') {
    output.agentId = null;
    output.attributionSource = 'user';
  }
  if (sourceEvent === 'SubagentStart') {
    output.fromAgent = sanitizeText(payload.parent_agent_id || '', 160) || null;
    output.toAgent = output.agentId;
  }
  if (sourceEvent === 'PostToolUse' && /^(?:Edit|Write|NotebookEdit|MultiEdit)$/i.test(toolName || '') && output.filePath) {
    output.eventType = 'file.changed';
    output.message = 'Claude Code changed a workspace file.';
  }
  if (sourceEvent === 'PreToolUse' && typeof input.command === 'string') {
    output.commandSummary = `Claude requested a ${sanitizeText(input.command.trim().split(/\s+/)[0], 40)} command.`;
  }
  const providerEventId = output.providerEventId || createHash('sha256')
    .update([sessionId, sourceEvent, output.timestamp, payload.tool_use_id || '', payload.tool_name || '', payload.agent_id || ''].join(':'))
    .digest('hex');
  output.providerEventId = providerEventId;
  return output;
}

export const PROVIDER_ADAPTERS = Object.freeze({
  copilot: Object.freeze({ kind: 'sdk-session-events', supported: true }),
  claude: Object.freeze({ kind: 'native-hooks-http', supported: true }),
  librechat: Object.freeze({ kind: 'not-available', supported: false, reason: 'LibreChat exposes no verified event stream in this integration.' }),
});
