import * as vscode from 'vscode';
import { plural } from '../core/format.ts';
import type { OfficeStore } from '../core/store.ts';
import { findTask, taskViews } from '../core/tasks.ts';
import type { Approval, MissionSummary, Question, TaskView } from '../core/types.ts';
import type { WebviewCommand } from '../shared/protocol.ts';
import type { ChangeReview } from './changeReview.ts';
import type { ChangeNode } from './changesTree.ts';
import { refOf } from './changesTree.ts';
import type { Flows } from './flows.ts';
import { fitPrompt } from '../core/prompts.ts';
import type { TaskLogs } from './logStream.ts';
import type { OfficePanel } from './officePanel.ts';
import { reportMarkdown } from './reportDocument.ts';
import { openWebsite } from './welcome.ts';
import { reviewAndRefactorFile } from './refactor.ts';
import type { ReportInput } from './reportDocument.ts';

export interface CommandDeps {
  store: OfficeStore;
  office: OfficePanel;
  review: ChangeReview;
  flows: Flows;
  logs: TaskLogs;
  secrets: vscode.SecretStorage;
}

// Tree items, notifications and the webview all call commands with different argument shapes. These pick out what matters.
type Loose = Record<string, unknown> | string | undefined;
const field = (arg: Loose, name: string): unknown => (arg && typeof arg === 'object' ? arg[name] : undefined);
const nested = (arg: Loose, outer: string, inner: string): unknown => { const value = field(arg, outer); return value && typeof value === 'object' ? (value as Record<string, unknown>)[inner] : undefined; };
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

const cabinIdOf = (arg: Loose): string | undefined => text(arg) ?? text(nested(arg, 'task', 'cabinId')) ?? text(field(arg, 'cabinId'));
const missionIdOf = (arg: Loose): string | undefined => text(nested(arg, 'task', 'missionId')) ?? text(field(arg, 'missionId'));

export function registerCommands(deps: CommandDeps): vscode.Disposable[] {
  const { store, office, review, flows, logs, secrets } = deps;
  const register = (id: string, run: (...args: any[]) => unknown) => vscode.commands.registerCommand(id, (...args) => Promise.resolve(run(...args)).catch((error: Error) => {
    void vscode.window.showErrorMessage(`AgenVerse: ${error.message}`);
  }));

  const taskFor = (arg: Loose): TaskView | undefined => {
    const snapshot = store.state.snapshot;
    const cabinId = cabinIdOf(arg);
    if (cabinId) return findTask(snapshot, cabinId);
    const missionId = missionIdOf(arg);
    return missionId ? taskViews(snapshot).find((task) => task.missionId === missionId) : undefined;
  };

  /** The mission whose changes a command is about: the one named, or the only one waiting. */
  const changeMission = async (arg: Loose): Promise<{ missionId: string; count: number } | undefined> => {
    const named = missionIdOf(arg);
    const groups = await review.groups();
    const group = named ? groups.find((entry) => entry.task.missionId === named) : groups.length === 1 ? groups[0] : undefined;
    if (group?.task.missionId) return { missionId: group.task.missionId, count: group.task.changes };
    if (!groups.length) { void vscode.window.showInformationMessage('No changes are waiting for review.'); return undefined; }
    const picked = await vscode.window.showQuickPick(groups.map((entry) => ({ label: entry.task.name, description: plural(entry.task.changes, 'file'), entry })), { title: 'Which task?' });
    return picked?.entry.task.missionId ? { missionId: picked.entry.task.missionId, count: picked.entry.task.changes } : undefined;
  };

  /** Files chosen in the tree (several can be selected), or just the one the button belongs to. */
  const fileRefs = (node: ChangeNode | undefined, selection: ChangeNode[] | undefined) => {
    const nodes = (selection?.length ? selection : node ? [node] : []).filter((entry): entry is ChangeNode & { kind: 'file' } => entry.kind === 'file');
    return nodes.map(refOf);
  };

  const readReport = async (arg: Loose): Promise<void> => {
    let input: ReportInput | undefined;
    const task = taskFor(arg);
    if (task && (task.summary || task.report || task.error)) input = task;
    else if (missionIdOf(arg)) {
      const mission = (await store.client.missions()).find((entry: MissionSummary) => entry.id === missionIdOf(arg));
      if (mission) input = { name: mission.cabinName, request: mission.request, status: mission.status, summary: mission.summary, report: mission.report, error: mission.error };
    }
    if (!input) { void vscode.window.showInformationMessage('That task has no report yet.'); return; }
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: reportMarkdown(input) });
    await vscode.commands.executeCommand('markdown.showPreviewToSide', document.uri);
  };

  const fromWebview = (command: WebviewCommand, args: unknown): void => {
    const arg = args as Loose;
    if (command === 'review') void vscode.commands.executeCommand('agenverse.reviewChanges', arg);
    else if (command === 'report') void vscode.commands.executeCommand('agenverse.readReport', arg);
    else if (command === 'openWeb') void vscode.commands.executeCommand('agenverse.openWeb');
    else if (command === 'reconnect') void vscode.commands.executeCommand('agenverse.reconnect');
    else if (command === 'newTask') void vscode.commands.executeCommand('agenverse.quickTask');
  };
  office.onWebviewCommand = fromWebview;

  return [
    register('agenverse.openOffice', () => office.reveal()),
    register('agenverse.focusCabin', (cabinId: string) => office.reveal({ type: 'focus', cabinId })),
    register('agenverse.focusAgent', (cabinId: string, agentId: string) => office.reveal({ type: 'focus', cabinId, agentId, tab: 'agent' })),
    register('agenverse.newTask', (arg: Loose) => { if (flows.ensureConnected()) office.reveal({ type: 'new-task', cabinId: cabinIdOf(arg) }); }),
    register('agenverse.quickTask', (seed?: string) => flows.quickTask(typeof seed === 'string' ? seed : '')),
    register('agenverse.askAboutSelection', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) { await flows.quickTask(); return; }
      const { document, selection } = editor;
      const path = vscode.workspace.asRelativePath(document.uri);
      const lines = selection.isEmpty ? '' : ` (lines ${selection.start.line + 1}-${selection.end.line + 1})`;
      const code = selection.isEmpty ? '' : `\n\`\`\`${document.languageId}\n${document.getText(selection)}\n\`\`\``;
      await flows.quickTask('', `Context: ${path}${lines}${code}`);
    }),
    register('agenverse.promptSession', async (arg: Loose) => {
      if (!flows.ensureConnected()) return;
      const sessionId = text(arg) ?? text(nested(arg, 'session', 'id')) ?? text(field(arg, 'id'));
      const session = store.state.sessions.find((entry) => entry.id === sessionId) ?? store.state.sessions.find((entry) => entry.state === 'idle');
      if (!session) { void vscode.window.showInformationMessage('No idle Copilot session is open in another app.'); return; }
      const target = { kind: 'session', session } as const;
      const prompt = await flows.promptText(target);
      if (prompt) await flows.start(target, fitPrompt(prompt, ''));
    }),
    register('agenverse.stopTask', async (arg: Loose) => {
      const task = taskFor(arg);
      if (!task?.missionId) return;
      const choice = await vscode.window.showWarningMessage(`Stop the running task in ${task.name}? Its agents are interrupted immediately.`, { modal: true }, 'Stop task');
      if (choice) { await store.client.stopMission(task.missionId); vscode.window.setStatusBarMessage('$(debug-stop) Stopping…', 3000); }
    }),
    register('agenverse.dismissTask', async (arg: Loose) => {
      const task = taskFor(arg);
      if (task?.missionId) await store.client.dismissMission(task.missionId);
    }),
    register('agenverse.approve', (node: { item: Approval }) => flows.decide(node.item.id, 'approve')),
    register('agenverse.reject', (node: { item: Approval }) => flows.decide(node.item.id, 'reject')),
    register('agenverse.decideApproval', (id: string, decision: 'approve' | 'reject') => flows.decide(id, decision)),
    register('agenverse.showApproval', (node: { item: Approval }) => flows.reviewApproval(node.item)),
    register('agenverse.answerQuestion', (node: { item: Question }) => flows.answerQuestion(node.item)),
    register('agenverse.approveAll', async () => {
      if (!flows.ensureConnected()) return;
      const pending = store.state.snapshot?.approvals ?? [];
      if (!pending.length) { void vscode.window.showInformationMessage('Nothing is waiting for approval.'); return; }
      const list = pending.slice(0, 10).map((item) => `• ${item.role}: ${item.title}`).join('\n');
      const choice = await vscode.window.showWarningMessage(`Approve all ${plural(pending.length, 'request')} once?`, { modal: true, detail: `${list}${pending.length > 10 ? '\n…' : ''}\n\nThis includes anything that changes data or runs commands.` }, 'Approve all');
      if (choice) await store.client.decideAllApprovals('approve');
    }),
    register('agenverse.openDiff', (node: ChangeNode) => (node.kind === 'file' ? review.openDiff(refOf(node)) : undefined)),
    register('agenverse.acceptFile', (node?: ChangeNode, selection?: ChangeNode[]) => review.accept(fileRefs(node, selection))),
    register('agenverse.rejectFile', (node?: ChangeNode, selection?: ChangeNode[]) => review.reject(fileRefs(node, selection))),
    register('agenverse.acceptAll', async (arg: Loose) => { const mission = await changeMission(arg); if (mission) await review.acceptAll(mission.missionId); }),
    register('agenverse.rejectAll', async (arg: Loose) => { const mission = await changeMission(arg); if (mission) await review.rejectAll(mission.missionId, mission.count); }),
    register('agenverse.acceptCurrentDiff', () => currentDiff((ref) => review.accept([ref]))),
    register('agenverse.rejectCurrentDiff', () => currentDiff((ref) => review.reject([ref]))),
    register('agenverse.reviewChanges', async (arg: Loose) => {
      if (!flows.ensureConnected()) return;
      const mission = await changeMission(arg);
      if (!mission) return;
      await vscode.commands.executeCommand('agenverse.changes.focus');
      const group = (await review.groups()).find((entry) => entry.task.missionId === mission.missionId);
      const first = group?.files[0];
      if (first) await review.openDiff({ missionId: mission.missionId, path: first.path });
    }),
    register('agenverse.readReport', readReport),
    register('agenverse.showLog', async (arg: Loose) => {
      if (!flows.ensureConnected()) return;
      const task = taskFor(arg);
      if (task?.missionId) { logs.show(task.missionId, task.name); return; }
      const missions = await store.client.missions();
      const picked = await vscode.window.showQuickPick(missions.slice(0, 30).map((mission) => ({ label: mission.cabinName, description: mission.status, detail: mission.request, mission })), { title: 'Show the log of which task?' });
      if (picked) logs.show(picked.mission.id, picked.mission.cabinName);
    }),
    register('agenverse.useThisFolder', (arg: Loose) => flows.useThisFolder(cabinIdOf(arg))),
    register('agenverse.reconnect', async () => { await store.reconnect(); }),
    register('agenverse.setAccessToken', async () => {
      const token = await vscode.window.showInputBox({ title: 'AgenVerse access token', prompt: 'Paste the contents of the ide-token file from the AgenVerse data folder. Leave empty to go back to reading the file.', password: true, ignoreFocusOut: true });
      if (token === undefined) return;
      if (token.trim()) await secrets.store('agenverse.token', token.trim()); else await secrets.delete('agenverse.token');
      await store.reconnect();
    }),
    register('agenverse.openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', '@ext:agenverse.agenverse')),
    register('agenverse.openWeb', () => openWebsite(store)),
    register('agenverse.refactorFile', (target?: vscode.Uri) => reviewAndRefactorFile({ store, flows }, target instanceof vscode.Uri ? target : undefined)),
  ];

  /** Accept or Reject from the editor toolbar of a diff the user is looking at. */
  async function currentDiff(act: (ref: { missionId: string; path: string }) => Promise<void>): Promise<void> {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    if (input instanceof vscode.TabInputTextDiff && input.modified.scheme === 'agenverse-change') {
      const query = new URLSearchParams(input.modified.query);
      await act({ missionId: query.get('mission') ?? '', path: input.modified.path.replace(/^\//, '') });
    }
  }
}
