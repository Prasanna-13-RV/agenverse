import * as vscode from 'vscode';
import { plural, shortModel, truncate } from '../core/format.ts';
import { fitPrompt, MAX_PROMPT } from '../core/prompts.ts';
import type { OfficeStore } from '../core/store.ts';
import { chooseCabin, isBusy, taskViews } from '../core/tasks.ts';
import type { Approval, Cabin, ExternalSession, Question } from '../core/types.ts';
import { readSettings, workspaceFolders } from '../config.ts';
import type { OfficePanel } from './officePanel.ts';
import type { TaskLogs } from './logStream.ts';

export type Target = { kind: 'cabin'; cabin: Cabin } | { kind: 'session'; session: ExternalSession };

const APP = (client: string): string => (/intellij|jetbrains|android/i.test(client) ? 'Android Studio' : /vscode/i.test(client) ? 'VS Code' : /cli/i.test(client) ? 'Copilot CLI' : 'Copilot app');
const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** The step-by-step things a person does: choose where a task goes, write it, answer an agent, decide a request. */
export class Flows {
  private readonly store: OfficeStore;
  private readonly office: OfficePanel;
  private readonly logs: TaskLogs;

  constructor(store: OfficeStore, office: OfficePanel, logs: TaskLogs) {
    this.store = store;
    this.office = office;
    this.logs = logs;
  }

  ensureConnected(): boolean {
    if (this.store.connected) return true;
    const { message, hint } = this.store.state.connection;
    void vscode.window.showWarningMessage(`${message}${hint ? ` ${hint}` : ''}`, 'Reconnect').then((choice) => { if (choice) void vscode.commands.executeCommand('agenverse.reconnect'); });
    return false;
  }

  cabinSummary(cabin: Cabin): string {
    const folders = (cabin.workspace.paths?.length ? cabin.workspace.paths : cabin.workspace.path ? [cabin.workspace.path] : []).map(folderName);
    const where = folders.length ? folders.join(', ') : cabin.workspace.mode === 'gitlab' ? 'GitLab' : 'no project folder';
    return `${where} · Chief ${cabin.chiefModel ? shortModel(cabin.chiefModel) : 'Sonnet'}`;
  }

  /** Where should the task go? Free cabins and idle sessions, with the likeliest choice first. */
  async pickTarget(title = 'Where should this task go?'): Promise<Target | undefined> {
    const snapshot = this.store.state.snapshot;
    const likely = chooseCabin(snapshot, { folders: workspaceFolders(), preferred: readSettings().defaultCabin });
    const free = (snapshot?.cabins ?? []).filter((cabin) => cabin.provider === 'copilot' && !isBusy(cabin));
    const busyCount = (snapshot?.cabins ?? []).length - free.length;
    const sessions = this.store.state.sessions.filter((session) => session.state === 'idle' && session.cwd && !taskViews(snapshot).some((task) => task.cabinId === `ext-${session.id}` && (isBusy(task))));
    type Item = vscode.QuickPickItem & { target?: Target };
    const items: Item[] = [];
    const ordered = [...free].sort((a, b) => Number(b.id === likely?.id) - Number(a.id === likely?.id));
    for (const cabin of ordered) items.push({ label: `$(organization) ${cabin.name}`, description: this.cabinSummary(cabin), detail: cabin.id === likely?.id ? 'Suggested for this workspace' : undefined, target: { kind: 'cabin', cabin } });
    if (sessions.length) {
      items.push({ label: 'Apps on this laptop', kind: vscode.QuickPickItemKind.Separator });
      for (const session of sessions) items.push({ label: `$(device-desktop) ${folderName(session.cwd)}`, description: `${APP(session.client)} session`, detail: truncate(session.title, 100), target: { kind: 'session', session } });
    }
    if (!items.length) {
      void vscode.window.showInformationMessage(busyCount ? `All ${plural(busyCount, 'cabin')} are busy or waiting for their changes to be reviewed.` : 'There are no cabins yet. Add one in the AgenVerse app.', 'Open office').then((choice) => { if (choice) this.office.reveal(); });
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(items, { title, placeHolder: 'Choose a cabin', matchOnDescription: true, ignoreFocusOut: true });
    return picked?.target;
  }

  async promptText(target: Target, seed = ''): Promise<string | undefined> {
    const name = target.kind === 'cabin' ? target.cabin.name : folderName(target.session.cwd);
    const value = await vscode.window.showInputBox({
      title: `Task for ${name}`, prompt: target.kind === 'cabin' ? 'Describe the work. The Chief plans it and creates the agents it needs.' : `Continues the ${APP(target.session.client)} conversation on a reviewed copy of the folder.`,
      placeHolder: 'For example: fix the failing refund tests and explain the cause', value: seed, ignoreFocusOut: true,
      validateInput: (text) => (text.length > MAX_PROMPT ? `Keep it under ${MAX_PROMPT} characters, or use "New Task" to write more.` : undefined),
    });
    return value?.trim() || undefined;
  }

  /** Sends a task to a cabin (or a prompt to an idle session) and shows it happening. */
  async start(target: Target, prompt: string): Promise<{ missionId: string; cabinId: string; name: string } | undefined> {
    try {
      const client = this.store.client;
      const result = target.kind === 'cabin'
        ? { missionId: (await client.startTask(target.cabin.id, prompt)).id, cabinId: target.cabin.id, name: target.cabin.name }
        : await client.promptSession(target.session.id, prompt).then((started) => ({ missionId: started.id, cabinId: started.cabinId, name: folderName(target.session.cwd) }));
      const settings = readSettings();
      if (settings.openOfficeOnTaskStart) this.office.reveal({ type: 'focus', cabinId: result.cabinId, tab: 'live' });
      else vscode.window.setStatusBarMessage(`$(sync~spin) ${result.name} is on it`, 5000);
      if (settings.streamTaskLog) this.logs.show(result.missionId, result.name);
      return result;
    } catch (error) {
      void vscode.window.showErrorMessage(`The task was not started: ${(error as Error).message}`);
      return undefined;
    }
  }

  async quickTask(seed = '', context = ''): Promise<void> {
    if (!this.ensureConnected()) return;
    const target = await this.pickTarget();
    if (!target) return;
    const text = await this.promptText(target, seed);
    if (text) await this.start(target, fitPrompt(text, context));
  }

  async answerQuestion(question: Question): Promise<void> {
    if (!this.ensureConnected()) return;
    const typed = '$(edit) Type another answer…';
    let body: { answer?: string; choiceIndex?: number } | undefined;
    if (question.choices.length) {
      const picked = await vscode.window.showQuickPick([...question.choices.map((choice) => ({ label: choice })), { label: typed }], { title: `${question.role} asks`, placeHolder: question.question, ignoreFocusOut: true });
      if (!picked) return;
      body = picked.label === typed ? undefined : { choiceIndex: question.choices.indexOf(picked.label) };
    }
    if (!body) {
      const answer = await vscode.window.showInputBox({ title: `${question.role} asks`, prompt: question.question, ignoreFocusOut: true, validateInput: (text) => (text.length > MAX_PROMPT ? 'That answer is too long.' : undefined) });
      if (!answer?.trim()) return;
      body = { answer: answer.trim() };
    }
    try { await this.store.client.answerQuestion(question.id, body); vscode.window.setStatusBarMessage('$(check) Answer sent', 3000); } catch (error) {
      void vscode.window.showErrorMessage(`The answer was not sent: ${(error as Error).message}`);
    }
  }

  async decide(id: string, decision: 'approve' | 'reject'): Promise<void> {
    if (!this.ensureConnected()) return;
    try { await this.store.client.decideApproval(id, decision); vscode.window.setStatusBarMessage(decision === 'approve' ? '$(check) Approved' : '$(x) Rejected', 3000); } catch (error) {
      void vscode.window.showErrorMessage(`That request is gone or could not be decided: ${(error as Error).message}`);
    }
  }

  /** Shows everything about a request in a dialog, so nothing is approved blind. */
  async reviewApproval(approval: Approval): Promise<void> {
    const cabin = approval.cabinName ?? this.store.state.snapshot?.cabins.find((entry) => entry.id === approval.cabinId)?.name ?? 'Cabin';
    const choice = await vscode.window.showWarningMessage(`${approval.role} (${cabin}) wants to: ${approval.title}`, {
      modal: true, detail: `Risk: ${approval.risk}\n\n${truncate(approval.detail, 1400) || 'No further detail.'}`,
    }, 'Approve once', 'Reject');
    if (choice) await this.decide(approval.id, choice === 'Approve once' ? 'approve' : 'reject');
  }

  async useThisFolder(preferred?: string): Promise<void> {
    if (!this.ensureConnected()) return;
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (!folders.length) { void vscode.window.showInformationMessage('Open a folder first, then choose which cabin should work on it.'); return; }
    const folder = folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Which folder?' });
    if (!folder) return;
    const cabins = (this.store.state.snapshot?.cabins ?? []).filter((cabin) => cabin.provider === 'copilot');
    const cabin = preferred ? cabins.find((entry) => entry.id === preferred) : (await vscode.window.showQuickPick(cabins.map((entry) => ({ label: entry.name, description: this.cabinSummary(entry), cabin: entry })), { title: `Which cabin should work on ${folder.name}?`, ignoreFocusOut: true }))?.cabin;
    if (!cabin) return;
    try {
      await this.store.client.updateCabin(cabin.id, { workspace: { mode: 'local', paths: [folder.uri.fsPath], gitlab: cabin.workspace.gitlab === true } });
      void vscode.window.showInformationMessage(`${cabin.name} now works on ${folder.name}. It edits a copy and you review the changes here before anything reaches the folder.`);
    } catch (error) { void vscode.window.showErrorMessage(`The cabin was not changed: ${(error as Error).message}`); }
  }
}
