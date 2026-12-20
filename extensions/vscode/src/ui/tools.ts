import * as vscode from 'vscode';
import { plural, reportOutcome, STATUS_LABEL, truncate } from '../core/format.ts';
import type { OfficeStore } from '../core/store.ts';
import { chooseCabin, isBusy, isRunning, taskViews } from '../core/tasks.ts';
import { readSettings, workspaceFolders } from '../config.ts';
import { fitPrompt } from '../core/prompts.ts';

const result = (text: string): vscode.LanguageModelToolResult => new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(text)]);

/**
 * Tools that Copilot's agent mode can call: look at the cabins, hand work to one, and read how it is going. VS Code asks
 * the user to confirm before a task is started.
 */
export function registerTools(store: OfficeStore): vscode.Disposable[] {
  const connected = (): string | undefined => (store.connected ? undefined : `AgenVerse is not connected. ${store.state.connection.message} ${store.state.connection.hint ?? ''}`.trim());

  return [
    vscode.lm.registerTool<Record<string, never>>('agenverse_list_cabins', {
      invoke() {
        const problem = connected();
        if (problem) return result(problem);
        const tasks = taskViews(store.state.snapshot);
        if (!tasks.length) return result('There are no cabins.');
        return result(tasks.map((task) => `- ${task.name}${task.app ? ` (${task.app} session)` : ''}: ${task.missionId ? STATUS_LABEL[task.status] : 'Idle'}${isBusy(task) ? ' (busy)' : ' (free)'}${task.request ? `. Task: ${truncate(task.request, 120)}` : ''}`).join('\n'));
      },
    }),
    vscode.lm.registerTool<{ task: string; cabin?: string }>('agenverse_start_task', {
      prepareInvocation(options) {
        const cabin = options.input.cabin?.trim() || chooseCabin(store.state.snapshot, { folders: workspaceFolders(), preferred: readSettings().defaultCabin })?.name || 'a free cabin';
        return {
          invocationMessage: `Handing the task to ${cabin}…`,
          confirmationMessages: { title: 'Start an AgenVerse task?', message: new vscode.MarkdownString(`**${cabin}** will plan this and create the agents it needs. The agents edit a copy of the project; you review the changes before anything is applied.\n\n> ${truncate(options.input.task, 400)}`) },
        };
      },
      async invoke(options) {
        const problem = connected();
        if (problem) return result(problem);
        const snapshot = store.state.snapshot;
        const named = options.input.cabin?.trim().toLowerCase();
        const cabin = named ? snapshot?.cabins.find((entry) => entry.name.toLowerCase() === named || entry.id.toLowerCase() === named)
          : chooseCabin(snapshot, { folders: workspaceFolders(), preferred: readSettings().defaultCabin });
        if (!cabin) return result(named ? `There is no cabin called "${options.input.cabin}".` : 'Every cabin is busy or waiting for its changes to be reviewed.');
        if (isBusy(cabin)) return result(`${cabin.name} is busy. Choose another cabin with agenverse_list_cabins.`);
        const started = await store.client.startTask(cabin.id, fitPrompt(options.input.task, ''));
        return result(`Started in ${cabin.name} (task ${started.id}). Use agenverse_task_status with cabin "${cabin.name}" to follow it.`);
      },
    }),
    vscode.lm.registerTool<{ cabin?: string }>('agenverse_task_status', {
      invoke(options) {
        const problem = connected();
        if (problem) return result(problem);
        const named = options.input.cabin?.trim().toLowerCase();
        const tasks = taskViews(store.state.snapshot).filter((task) => task.missionId && (!named || task.name.toLowerCase() === named || task.cabinId.toLowerCase() === named));
        if (!tasks.length) return result('No matching task has run yet.');
        return result(tasks.map((task) => {
          const lines = [`${task.name}: ${STATUS_LABEL[task.status]}${task.changes ? `, ${plural(task.changes, 'file')} waiting for the user to review in the editor` : ''}${task.questions + task.approvals ? `, ${task.questions + task.approvals} request(s) waiting for the user` : ''}`];
          if (isRunning(task)) for (const agent of task.agents.filter((entry) => entry.state === 'working' || entry.state === 'waiting')) lines.push(`  - ${agent.role}: ${agent.activity ?? agent.state}`);
          else if (task.summary) lines.push(`  Outcome: ${reportOutcome(task.summary) || truncate(task.summary, 300)}`);
          else if (task.error) lines.push(`  Error: ${truncate(task.error, 200)}`);
          return lines.join('\n');
        }).join('\n\n'));
      },
    }),
  ];
}
