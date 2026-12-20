import * as vscode from 'vscode';
import { truncate } from '../core/format.ts';
import type { OfficeStore } from '../core/store.ts';
import type { Approval, Question } from '../core/types.ts';
import { riskIcon } from './icons.ts';
import { debounce } from './util.ts';

export type InboxNode = { kind: 'approval'; item: Approval } | { kind: 'question'; item: Question };

const RISK_TEXT: Record<string, string> = { command: 'runs a command', writes: 'changes data', network: 'opens a web address', read: 'reads data' };

/** Everything an agent is waiting for you to decide or answer. */
export class InboxTree implements vscode.TreeDataProvider<InboxNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<InboxNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly store: OfficeStore;
  private readonly subscription: () => void;
  view: vscode.TreeView<InboxNode> | undefined;

  constructor(store: OfficeStore) {
    this.store = store;
    this.subscription = store.onDidChange.on(debounce(() => { this.changed.fire(undefined); this.updateBadge(); }, 150));
  }

  dispose(): void { this.subscription(); this.changed.dispose(); }

  private updateBadge(): void {
    const snapshot = this.store.state.snapshot;
    const count = (snapshot?.approvals.length ?? 0) + (snapshot?.questions.length ?? 0);
    if (this.view) {
      this.view.badge = count ? { value: count, tooltip: `${count} waiting for you` } : undefined;
      this.view.message = count ? undefined : this.store.connected ? 'Nothing needs you right now.' : undefined;
    }
  }

  getChildren(): InboxNode[] {
    const snapshot = this.store.state.snapshot;
    if (!snapshot) return [];
    return [
      ...snapshot.questions.map((item): InboxNode => ({ kind: 'question', item })),
      ...snapshot.approvals.map((item): InboxNode => ({ kind: 'approval', item })),
    ].sort((a, b) => a.item.createdAt.localeCompare(b.item.createdAt));
  }

  getTreeItem(node: InboxNode): vscode.TreeItem {
    const cabin = node.item.cabinName ?? this.store.state.snapshot?.cabins.find((entry) => entry.id === node.item.cabinId)?.name ?? 'Cabin';
    if (node.kind === 'question') {
      const item = new vscode.TreeItem(truncate(node.item.question, 90), vscode.TreeItemCollapsibleState.None);
      item.id = `question:${node.item.id}`;
      item.description = `${node.item.role} · ${cabin}`;
      item.iconPath = new vscode.ThemeIcon('comment-discussion', new vscode.ThemeColor('charts.yellow'));
      item.contextValue = 'question';
      item.tooltip = new vscode.MarkdownString(`**${node.item.role} asks**\n\n${node.item.question}${node.item.task ? `\n\nWorking on: ${truncate(node.item.task, 200)}` : ''}`);
      item.command = { command: 'agenverse.answerQuestion', title: 'Answer', arguments: [node] };
      return item;
    }
    const item = new vscode.TreeItem(node.item.title, vscode.TreeItemCollapsibleState.None);
    item.id = `approval:${node.item.id}`;
    item.description = `${node.item.role} · ${cabin} · ${RISK_TEXT[node.item.risk] ?? node.item.risk}`;
    item.iconPath = riskIcon(node.item.risk);
    item.contextValue = `approval risk-${node.item.risk}`;
    item.tooltip = new vscode.MarkdownString(`**${node.item.role} needs approval**\n\n${node.item.title}\n\n\`\`\`\n${truncate(node.item.detail, 600)}\n\`\`\``);
    item.command = { command: 'agenverse.showApproval', title: 'Show details', arguments: [node] };
    return item;
  }
}
