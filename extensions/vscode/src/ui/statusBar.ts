import * as vscode from 'vscode';
import { plural, STATUS_LABEL } from '../core/format.ts';
import type { OfficeStore } from '../core/store.ts';
import { summarize, taskViews } from '../core/tasks.ts';

/** One glance at the office from anywhere in the editor. Click to open it. */
export class StatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly store: OfficeStore;
  private readonly subscription: () => void;

  constructor(store: OfficeStore) {
    this.store = store;
    this.item = vscode.window.createStatusBarItem('agenverse.status', vscode.StatusBarAlignment.Left, 50);
    this.item.name = 'AgenVerse';
    this.subscription = store.onDidChange.on(() => this.render());
    this.render();
    this.item.show();
  }

  dispose(): void { this.subscription(); this.item.dispose(); }

  private render(): void {
    const { connection, snapshot } = this.store.state;
    this.item.backgroundColor = undefined;
    if (connection.phase !== 'connected') {
      this.item.text = connection.phase === 'connecting' || connection.phase === 'reconnecting' ? '$(sync~spin) AgenVerse' : '$(debug-disconnect) AgenVerse';
      this.item.command = 'agenverse.reconnect';
      const tooltip = new vscode.MarkdownString(undefined, true);
      tooltip.appendMarkdown(`**AgenVerse**\n\n${connection.message}${connection.hint ? `\n\n${connection.hint}` : ''}\n\n_Click to reconnect._`);
      this.item.tooltip = tooltip;
      return;
    }
    const summary = summarize({ snapshot });
    const parts = [summary.working ? `${summary.working} working` : 'AgenVerse'];
    if (summary.needsYou) parts.push(`$(bell-dot) ${summary.needsYou}`);
    if (summary.toReview) parts.push(`$(diff) ${summary.toReview}`);
    this.item.text = `$(organization) ${parts.join(' · ')}`;
    this.item.command = 'agenverse.openOffice';
    if (summary.needsYou) this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    const tooltip = new vscode.MarkdownString(undefined, true);
    tooltip.appendMarkdown('**AgenVerse office**\n\n');
    const tasks = taskViews(snapshot);
    for (const task of tasks.slice(0, 8)) tooltip.appendMarkdown(`- ${task.name}: ${task.missionId ? STATUS_LABEL[task.status] : 'Idle'}${task.changes ? `, ${plural(task.changes, 'file')} to review` : ''}\n`);
    if (summary.needsYou) tooltip.appendMarkdown(`\n$(bell-dot) ${plural(summary.needsYou, 'request')} waiting for you`);
    tooltip.appendMarkdown('\n\n_Click to open the office._');
    this.item.tooltip = tooltip;
  }
}
