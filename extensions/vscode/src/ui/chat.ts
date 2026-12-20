import * as vscode from 'vscode';
import { formatDuration, plural, reportOutcome, shortModel, STATUS_LABEL, truncate } from '../core/format.ts';
import type { OfficeStore } from '../core/store.ts';
import { chooseCabin, findTask, isBusy, taskViews } from '../core/tasks.ts';
import { FINISHED_STATUSES } from '../core/types.ts';
import type { TaskView } from '../core/types.ts';
import { readSettings, workspaceFolders } from '../config.ts';
import { fitPrompt, parseTarget } from '../core/prompts.ts';

export const CHAT_PARTICIPANT_ID = 'agenverse.chat';

async function describeReferences(references: readonly vscode.ChatPromptReference[]): Promise<string> {
  const parts: string[] = [];
  for (const reference of references.slice(0, 6)) {
    const value = reference.value;
    try {
      if (value instanceof vscode.Location) {
        const document = await vscode.workspace.openTextDocument(value.uri);
        parts.push(`${vscode.workspace.asRelativePath(value.uri)} (lines ${value.range.start.line + 1}-${value.range.end.line + 1}):\n\`\`\`${document.languageId}\n${document.getText(value.range).slice(0, 1500)}\n\`\`\``);
      } else if (value instanceof vscode.Uri) parts.push(`File: ${vscode.workspace.asRelativePath(value)}`);
      else if (typeof value === 'string' && value.length < 1500) parts.push(value);
    } catch { /* a reference that cannot be read is simply left out */ }
  }
  return parts.join('\n\n');
}

/**
 * `@agenverse` in Copilot Chat. Hand a task to a cabin, watch the agents work, and review the result without leaving
 * the chat. The task keeps running in AgenVerse if you stop watching.
 */
export function registerChat(context: vscode.ExtensionContext, store: OfficeStore): vscode.Disposable {
  const handler: vscode.ChatRequestHandler = async (request, _chatContext, stream, token) => {
    if (!store.connected) {
      const { message, hint } = store.state.connection;
      stream.markdown(`**AgenVerse is not connected.** ${message}${hint ? ` ${hint}` : ''}\n\n`);
      stream.button({ command: 'agenverse.reconnect', title: 'Reconnect' });
      return {};
    }
    if (request.command === 'status') return status(store, stream);
    if (request.command === 'review') return review(store, stream);
    const prompt = request.prompt.trim();
    if (!prompt) {
      stream.markdown('Tell me what to get done and I will hand it to a cabin. For example:\n\n- `@agenverse fix the failing refund tests`\n- `@agenverse Payments: add input validation to the refund API`\n\nUse `/status` to see what is happening, or `/review` to check the agents\' changes.');
      return {};
    }
    const snapshot = store.state.snapshot;
    const parsed = parseTarget(prompt, snapshot?.cabins ?? []);
    const cabin = parsed.cabin ?? chooseCabin(snapshot, { folders: workspaceFolders(), preferred: readSettings().defaultCabin });
    if (!cabin) {
      stream.markdown('Every cabin is busy or waiting for its changes to be reviewed. Check `/status`, or open the office.\n\n');
      stream.button({ command: 'agenverse.openOffice', title: 'Open the office' });
      return {};
    }
    if (isBusy(cabin)) {
      stream.markdown(`**${cabin.name}** is busy right now. Pick another cabin, for example \`@agenverse ${snapshot?.cabins.find((entry) => !isBusy(entry))?.name ?? 'Other cabin'}: …\`.`);
      return {};
    }
    const references = await describeReferences(request.references);
    let started: { id: string };
    try { started = await store.client.startTask(cabin.id, fitPrompt(parsed.task, references)); } catch (error) {
      stream.markdown(`The task was not started: ${(error as Error).message}`);
      return {};
    }
    stream.markdown(`Started in **${cabin.name}** (Chief ${shortModel(cabin.chiefModel)}).\n\n`);
    stream.button({ command: 'agenverse.focusCabin', title: 'Watch in the office', arguments: [cabin.id] });
    const final = await follow(store, cabin.id, started.id, stream, token);
    if (!final) {
      stream.markdown('\n\nYou stopped watching. The task keeps running in AgenVerse.');
      return { metadata: { cabinId: cabin.id } };
    }
    finish(final, stream);
    return { metadata: { cabinId: cabin.id, missionId: final.missionId } };
  };

  const participant = vscode.chat.createChatParticipant(CHAT_PARTICIPANT_ID, handler);
  participant.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'icon.png');
  participant.followupProvider = {
    provideFollowups(result) {
      const cabinId = (result.metadata as { cabinId?: string } | undefined)?.cabinId;
      const task = cabinId ? findTask(store.state.snapshot, cabinId) : undefined;
      return [
        ...(task?.changes ? [{ prompt: 'Show me the changes to review', command: 'review', label: `Review ${plural(task.changes, 'changed file')}` }] : []),
        { prompt: '', command: 'status', label: 'What is the office doing?' },
      ];
    },
  };
  return participant;
}

function status(store: OfficeStore, stream: vscode.ChatResponseStream): vscode.ChatResult {
  const tasks = taskViews(store.state.snapshot);
  if (!tasks.length) { stream.markdown('There are no cabins yet.'); return {}; }
  for (const task of tasks) {
    const agents = task.agents.filter((agent) => agent.state === 'working' || agent.state === 'waiting');
    stream.markdown(`- **${task.name}**${task.app ? ` (${task.app})` : ''}: ${task.missionId ? STATUS_LABEL[task.status] : 'Idle'}${agents.length ? `, ${plural(agents.length, 'agent')} busy` : ''}${task.questions + task.approvals ? `, **${task.questions + task.approvals} need you**` : ''}${task.changes ? `, ${plural(task.changes, 'file')} to review` : ''}\n`);
  }
  const needs = (store.state.snapshot?.approvals.length ?? 0) + (store.state.snapshot?.questions.length ?? 0);
  if (needs) stream.button({ command: 'agenverse.inbox.focus', title: `Answer ${needs} waiting request${needs === 1 ? '' : 's'}` });
  stream.button({ command: 'agenverse.openOffice', title: 'Open the office' });
  return {};
}

function review(store: OfficeStore, stream: vscode.ChatResponseStream): vscode.ChatResult {
  const tasks = taskViews(store.state.snapshot).filter((task) => task.changes > 0);
  if (!tasks.length) { stream.markdown('No changes are waiting for review.'); return {}; }
  for (const task of tasks) {
    stream.markdown(`**${task.name}** has ${plural(task.changes, 'changed file')} waiting. Nothing reaches your folder until you accept it.\n\n`);
    stream.button({ command: 'agenverse.reviewChanges', title: `Review ${task.name}`, arguments: [{ missionId: task.missionId }] });
  }
  return {};
}

/** Streams what the agents do until the task finishes or the user stops watching. Returns the finished task. */
function follow(store: OfficeStore, cabinId: string, missionId: string, stream: vscode.ChatResponseStream, token: vscode.CancellationToken): Promise<TaskView | undefined> {
  return new Promise((resolve) => {
    const seenAgents = new Set<string>();
    const seenItems = new Set<string>();
    let lastProgress = '';
    const off = () => { unsubscribe(); cancel.dispose(); };
    const render = () => {
      const task = findTask(store.state.snapshot, cabinId);
      // Until the snapshot shows the new task, the cabin still holds the previous one.
      if (!task || task.missionId !== missionId) return;
      for (const agent of task.agents) {
        if (seenAgents.has(agent.id) || agent.isChief) continue;
        seenAgents.add(agent.id);
        stream.markdown(`- **${agent.role}** joined (${shortModel(agent.model)})${agent.task ? `: ${truncate(agent.task, 110)}` : ''}\n`);
      }
      for (const approval of (store.state.snapshot?.approvals ?? []).filter((entry) => entry.cabinId === cabinId && !seenItems.has(entry.id))) {
        seenItems.add(approval.id);
        stream.markdown(`\n**${approval.role} needs approval:** ${approval.title}\n\n`);
        stream.button({ command: 'agenverse.showApproval', title: 'See details and decide', arguments: [{ kind: 'approval', item: approval }] });
      }
      for (const question of (store.state.snapshot?.questions ?? []).filter((entry) => entry.cabinId === cabinId && !seenItems.has(entry.id))) {
        seenItems.add(question.id);
        stream.markdown(`\n**${question.role} asks:** ${question.question}\n\n`);
        stream.button({ command: 'agenverse.answerQuestion', title: 'Answer', arguments: [{ kind: 'question', item: question }] });
      }
      const busy = task.agents.find((agent) => agent.state === 'working' && agent.activity);
      const progress = busy ? `${busy.role}: ${busy.activity}` : STATUS_LABEL[task.status];
      if (progress !== lastProgress) { lastProgress = progress; stream.progress(truncate(progress, 120)); }
      if (FINISHED_STATUSES.has(task.status)) {
        off();
        resolve(task);
      }
    };
    const unsubscribe = store.onDidChange.on(render);
    const cancel = token.onCancellationRequested(() => { off(); resolve(undefined); });
    render();
  });
}

function finish(task: TaskView, stream: vscode.ChatResponseStream): void {
  const outcome = reportOutcome(task.summary);
  stream.markdown(`\n\n---\n\n**${task.name}: ${STATUS_LABEL[task.status].toLowerCase()}**${task.report?.durationMs ? ` in ${formatDuration(task.report.durationMs)}` : ''}\n\n`);
  stream.markdown(task.summary ? task.summary.replaceAll('<', '&lt;') : task.error ? `The task failed: ${task.error}` : outcome || 'The lead agent did not write a report.');
  stream.markdown('\n\n');
  if (task.changes) stream.button({ command: 'agenverse.reviewChanges', title: `Review ${plural(task.changes, 'changed file')}`, arguments: [{ missionId: task.missionId }] });
  stream.button({ command: 'agenverse.readReport', title: 'Open the full report', arguments: [{ cabinId: task.cabinId }] });
}
