import * as vscode from 'vscode';
import { readSettings } from '../config.ts';
import { relativeInside, refactorPrompt } from '../core/prompts.ts';
import type { OfficeStore } from '../core/store.ts';
import { cabinCovers, isBusy } from '../core/tasks.ts';
import type { Cabin } from '../core/types.ts';
import type { Flows } from './flows.ts';

export interface RefactorDeps {
  store: OfficeStore;
  flows: Flows;
}

/** The file to review: the one the button was pressed on, or the file open in the active editor. */
export function fileToReview(target?: vscode.Uri): vscode.Uri | undefined {
  const uri = target ?? vscode.window.activeTextEditor?.document.uri;
  return uri?.scheme === 'file' ? uri : undefined;
}

/**
 * Sends the selected file to a cabin that works on its project folder, for a full review, refactoring and
 * documentation. The agents work on a copy and the result appears under "Changes to Review", where each change can be
 * accepted or rejected like any other.
 */
export async function reviewAndRefactorFile(deps: RefactorDeps, target?: vscode.Uri): Promise<void> {
  const { store, flows } = deps;
  const uri = fileToReview(target);
  if (!uri) {
    void vscode.window.showInformationMessage('Select a file in your project first.');
    return;
  }
  if (!flows.ensureConnected()) return;

  const folder = vscode.workspace.getWorkspaceFolder(uri);
  const relative = folder ? relativeInside(folder.uri.fsPath, uri.fsPath) : null;
  if (!folder || !relative) {
    void vscode.window.showInformationMessage('This file is not inside an open project folder, so no cabin can see it. Open its folder in VS Code first.');
    return;
  }

  // The cabin reviews what is on disk: save unsaved edits first, so the review sees what the user sees.
  const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri.toString());
  if (open?.isDirty && !(await open.save())) {
    void vscode.window.showWarningMessage('The file could not be saved, so it was not sent for review.');
    return;
  }

  const cabin = await chooseCabinFor(deps, folder.uri.fsPath, folder.name);
  if (!cabin) return;
  const started = await flows.start({ kind: 'cabin', cabin }, refactorPrompt(relative, folder.name));
  if (started) {
    void vscode.window.showInformationMessage(`${cabin.name} is reviewing ${relative}. The changes will appear under "Changes to Review".`);
  }
}

/** A free cabin that can see the folder. When none can, the user may point a free cabin at this folder. */
async function chooseCabinFor(deps: RefactorDeps, folderPath: string, folderName: string): Promise<Cabin | undefined> {
  const { store } = deps;
  const cabins = (store.state.snapshot?.cabins ?? []).filter((cabin) => cabin.provider === 'copilot');
  const covering = cabins.filter((cabin) => cabinCovers(cabin, folderPath));
  const free = covering.filter((cabin) => !isBusy(cabin));
  if (free.length === 1) return free[0];
  if (free.length > 1) {
    const preferred = readSettings().defaultCabin.trim().toLowerCase();
    // The default cabin is listed first, and marked, so it is one click away.
    const picked = await vscode.window.showQuickPick(
      free.map((cabin) => ({ label: cabin.name, description: deps.flows.cabinSummary(cabin), detail: cabin.name.toLowerCase() === preferred ? 'Your default cabin' : undefined, cabin })),
      { title: `Which cabin should review ${folderName}?`, ignoreFocusOut: true },
    );
    return picked?.cabin;
  }
  if (covering.length) {
    const names = covering.map((cabin) => cabin.name).join(', ');
    void vscode.window.showInformationMessage(`${covering.length === 1 ? `${names} is` : `${names} are`} busy with other work. Wait for ${covering.length === 1 ? 'it' : 'them'} to finish, or stop ${covering.length === 1 ? 'it' : 'them'} in the AgenVerse office, then try again.`);
    return undefined;
  }

  // No cabin works on this folder. Offer to point a free cabin at it. That replaces the cabin's folders, so confirm first.
  const idle = cabins.filter((cabin) => !isBusy(cabin));
  if (!idle.length) {
    void vscode.window.showInformationMessage('Every cabin is busy. Try again when one is free.');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    idle.map((cabin) => ({ label: cabin.name, description: deps.flows.cabinSummary(cabin), cabin })),
    { title: `No cabin works on ${folderName}. Which cabin should work on it?`, ignoreFocusOut: true },
  );
  if (!picked) return undefined;
  const confirm = await vscode.window.showWarningMessage(
    `${picked.cabin.name} will work on ${folderName} from now on. Its current project folders will be replaced.`,
    { modal: true }, 'Use this folder',
  );
  if (confirm !== 'Use this folder') return undefined;
  try {
    await store.client.updateCabin(picked.cabin.id, { workspace: { mode: 'local', paths: [folderPath], gitlab: picked.cabin.workspace.gitlab === true } });
  } catch (error) {
    void vscode.window.showErrorMessage(`The cabin was not changed: ${(error as Error).message}`);
    return undefined;
  }
  return { ...picked.cabin, workspace: { mode: 'local', path: folderPath, paths: [folderPath], gitlab: picked.cabin.workspace.gitlab === true } };
}
