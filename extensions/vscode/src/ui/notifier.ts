import * as vscode from 'vscode';
import { plural, reportOutcome, truncate } from '../core/format.ts';
import type { OfficeEvent, OfficeStore } from '../core/store.ts';
import type { Approval, Question, TaskView } from '../core/types.ts';
import { readSettings } from '../config.ts';

/** Tells you when an agent needs you or a task finishes, with the answer one click away. */
export class Notifier implements vscode.Disposable {
  private readonly store: OfficeStore;
  private readonly subscription: () => void;
  private batch: OfficeEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(store: OfficeStore) {
    this.store = store;
    this.subscription = store.onEvent.on((event) => this.accept(event));
  }

  dispose(): void { this.subscription(); if (this.timer) clearTimeout(this.timer); }

  private accept(event: OfficeEvent): void {
    if (event.kind !== 'approval' && event.kind !== 'question' && event.kind !== 'finished') return;
    const level = readSettings().notifications;
    if (level === 'off' || (level === 'needsYou' && event.kind === 'finished')) return;
    this.batch.push(event);
    // Several events in the same moment become one message instead of a stack of pop-ups.
    this.timer ??= setTimeout(() => { this.timer = undefined; this.flush(); }, 300);
  }

  private flush(): void {
    const events = this.batch.splice(0);
    const approvals = events.filter((event): event is Extract<OfficeEvent, { kind: 'approval' }> => event.kind === 'approval');
    const questions = events.filter((event): event is Extract<OfficeEvent, { kind: 'question' }> => event.kind === 'question');
    const finished = events.filter((event): event is Extract<OfficeEvent, { kind: 'finished' }> => event.kind === 'finished');
    if (approvals.length + questions.length > 2) this.many(approvals.length, questions.length);
    else {
      for (const event of approvals) this.approval(event.item);
      for (const event of questions) this.question(event.item);
    }
    for (const event of finished.slice(0, 3)) this.done(event.task);
  }

  private cabinName(item: { cabinId: string; cabinName?: string | null }): string {
    return item.cabinName ?? this.store.state.snapshot?.cabins.find((cabin) => cabin.id === item.cabinId)?.name ?? 'A cabin';
  }

  private many(approvals: number, questions: number): void {
    const text = [approvals ? plural(approvals, 'approval') : '', questions ? plural(questions, 'question') : ''].filter(Boolean).join(' and ');
    void vscode.window.showWarningMessage(`AgenVerse: ${text} waiting for you.`, 'Show').then((choice) => {
      if (choice) void vscode.commands.executeCommand('agenverse.inbox.focus');
    });
  }

  private approval(item: Approval): void {
    // Commands and web access are never approved from a pop-up without reading what they do.
    const safeToApproveHere = item.risk === 'read' || item.risk === 'writes';
    const buttons = safeToApproveHere ? ['Approve', 'Reject', 'Details'] : ['Details', 'Reject'];
    const detail = item.detail ? ` — ${truncate(item.detail, 90)}` : '';
    void vscode.window.showWarningMessage(`${this.cabinName(item)}: ${item.role} needs approval: ${item.title}${detail}`, ...buttons).then((choice) => {
      if (choice === 'Approve' || choice === 'Reject') void vscode.commands.executeCommand('agenverse.decideApproval', item.id, choice === 'Approve' ? 'approve' : 'reject');
      else if (choice === 'Details') void vscode.commands.executeCommand('agenverse.showApproval', { kind: 'approval', item });
    });
  }

  private question(item: Question): void {
    void vscode.window.showInformationMessage(`${this.cabinName(item)}: ${item.role} asks: ${truncate(item.question, 160)}`, 'Answer').then((choice) => {
      if (choice) void vscode.commands.executeCommand('agenverse.answerQuestion', { kind: 'question', item });
    });
  }

  private done(task: TaskView): void {
    const failed = task.status === 'failed' || task.status === 'interrupted';
    const outcome = reportOutcome(task.summary) || (failed ? task.error ?? '' : '');
    const verb = task.status === 'failed' ? 'failed' : task.status === 'interrupted' ? 'was interrupted' : task.status === 'stopped' ? 'was stopped' : task.status === 'review' ? 'finished: changes to review' : 'finished';
    const message = `${task.name} ${verb}${outcome ? `: ${truncate(outcome, 180)}` : '.'}`;
    const buttons = [...(task.changes ? [`Review ${plural(task.changes, 'file')}`] : []), ...(task.summary || task.report ? ['Read report'] : []), 'Open office'];
    const show = failed ? vscode.window.showErrorMessage : vscode.window.showInformationMessage;
    void show(message, ...buttons).then((choice) => {
      if (choice?.startsWith('Review')) void vscode.commands.executeCommand('agenverse.reviewChanges', { missionId: task.missionId });
      else if (choice === 'Read report') void vscode.commands.executeCommand('agenverse.readReport', { cabinId: task.cabinId });
      else if (choice === 'Open office') void vscode.commands.executeCommand('agenverse.focusCabin', task.cabinId);
    });
  }
}
