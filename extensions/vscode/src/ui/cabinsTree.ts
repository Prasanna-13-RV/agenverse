import * as vscode from 'vscode';
import { agentOrder, isRunning, taskViews } from '../core/tasks.ts';
import { plural, shortModel, STATE_LABEL, STATUS_LABEL, timeAgo, truncate } from '../core/format.ts';
import type { OfficeStore } from '../core/store.ts';
import type { Agent, TaskView } from '../core/types.ts';
import { agentIcon, taskIcon } from './icons.ts';
import { debounce } from './util.ts';

export type CabinNode = { kind: 'task'; task: TaskView } | { kind: 'agent'; task: TaskView; agent: Agent };

/** Cabins, and under each the agents that work in it, nested the way they delegated to each other. */
export class CabinsTree implements vscode.TreeDataProvider<CabinNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<CabinNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly store: OfficeStore;
  private readonly subscription: () => void;

  constructor(store: OfficeStore) {
    this.store = store;
    const refresh = debounce(() => this.changed.fire(undefined), 200);
    this.subscription = store.onDidChange.on(refresh);
  }

  dispose(): void { this.subscription(); this.changed.dispose(); }

  getTreeItem(node: CabinNode): vscode.TreeItem {
    return node.kind === 'task' ? this.taskItem(node.task) : this.agentItem(node.task, node.agent);
  }

  getChildren(node?: CabinNode): CabinNode[] {
    if (!this.store.state.snapshot) return [];
    if (!node) return taskViews(this.store.state.snapshot).map((task) => ({ kind: 'task', task }));
    const agents = node.task.agents;
    const parent = node.kind === 'task' ? null : node.agent.id;
    return agents.filter((agent) => (parent === null ? !agent.parentId || !agents.some((entry) => entry.id === agent.parentId) : agent.parentId === parent))
      .map((agent) => ({ kind: 'agent', task: node.task, agent }));
  }

  private taskItem(task: TaskView): vscode.TreeItem {
    const needs = task.questions + task.approvals;
    const state = task.missionId ? STATUS_LABEL[task.status] : 'Idle';
    const parts = [task.app ? `${task.app} · ${state}` : state];
    if (task.agents.length > 1 || task.missionId) parts.push(plural(task.agents.length, 'agent'));
    if (needs) parts.push(`${needs} need you`);
    if (task.changes) parts.push(plural(task.changes, 'change'));
    const item = new vscode.TreeItem(task.name, task.missionId && task.agents.length > 1 ? (isRunning(task) ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed) : vscode.TreeItemCollapsibleState.None);
    item.id = `task:${task.cabinId}`;
    item.description = parts.join(' · ');
    item.iconPath = taskIcon(task.status, needs > 0);
    const phase = isRunning(task) ? 'running' : task.status === 'review' ? 'review' : task.missionId ? 'finished' : 'idle';
    item.contextValue = `task ${phase}${task.app ? ' session' : ''}`;
    item.tooltip = this.taskTooltip(task);
    item.command = { command: 'agenverse.focusCabin', title: 'Show in the office', arguments: [task.cabinId] };
    return item;
  }

  private taskTooltip(task: TaskView): vscode.MarkdownString {
    const text = new vscode.MarkdownString(undefined, true);
    text.appendMarkdown(`**${task.name}**${task.app ? ` (${task.app})` : ''}\n\n`);
    if (task.request) text.appendMarkdown(`${truncate(task.request, 240)}\n\n`);
    text.appendMarkdown(`Status: ${STATUS_LABEL[task.status]}`);
    if (task.error) text.appendMarkdown(`\n\n$(error) ${truncate(task.error, 240)}`);
    return text;
  }

  private agentItem(task: TaskView, agent: Agent): vscode.TreeItem {
    const hasChildren = task.agents.some((entry) => entry.parentId === agent.id);
    const item = new vscode.TreeItem(agent.role, hasChildren ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
    item.id = `agent:${agent.id}`;
    const what = agent.state === 'working' || agent.state === 'waiting' ? agent.activity : agent.state === 'done' ? truncate(agent.result, 60) : agent.error;
    item.description = [STATE_LABEL[agent.state], truncate(what, 70)].filter(Boolean).join(' · ');
    item.iconPath = agentIcon(agent.state, agent.isChief);
    item.contextValue = 'agent';
    const text = new vscode.MarkdownString(undefined, true);
    text.appendMarkdown(`**${agent.role}**${agent.isChief ? ' (Chief)' : ''}\n\n`);
    text.appendMarkdown(`Model: ${shortModel(agent.model)}${agent.modelReason ? ` — ${agent.modelReason}` : ''}\n\n`);
    if (agent.task) text.appendMarkdown(`Task: ${truncate(agent.task, 280)}\n\n`);
    const used = (agent.tokens?.input ?? 0) + (agent.tokens?.output ?? 0);
    text.appendMarkdown(`${plural(agent.toolCount ?? 0, 'tool call')}${used ? ` · ${used.toLocaleString()} tokens` : ''}${agent.startedAt ? ` · started ${timeAgo(agent.startedAt)}` : ''}`);
    if (agent.result) text.appendMarkdown(`\n\nResult: ${truncate(agent.result, 400)}`);
    if (agent.error) text.appendMarkdown(`\n\n$(error) ${truncate(agent.error, 300)}`);
    item.tooltip = text;
    item.command = { command: 'agenverse.focusAgent', title: 'Show in the office', arguments: [task.cabinId, agent.id] };
    return item;
  }
}
