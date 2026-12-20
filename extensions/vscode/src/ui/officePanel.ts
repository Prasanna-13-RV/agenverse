import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { OfficeStore } from '../core/store.ts';
import { isAllowedRpc } from '../shared/protocol.ts';
import type { HostToWebview, WebviewCommand, WebviewToHost } from '../shared/protocol.ts';
import { debounce } from './util.ts';

export const OFFICE_VIEW_TYPE = 'agenverse.office';

export type OfficeTarget = Extract<HostToWebview, { type: 'focus' | 'new-task' }>;

/**
 * The 3D office in an editor tab. The webview only draws; this class holds the connection to AgenVerse, hands the
 * webview each state update, performs the requests it asks for (only the task API, never anything else) and shows
 * native dialogs for it. Webviews cannot open browser dialogs, so confirmations come through here.
 */
export class OfficePanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private ready = false;
  private queued: OfficeTarget[] = [];
  private readonly subscription: () => void;
  private readonly push: () => void;
  private readonly extensionUri: vscode.Uri;
  private readonly store: OfficeStore;
  /** Set by the command layer: what to do when the page asks the editor for something. */
  onWebviewCommand: (command: WebviewCommand, args: unknown) => void = () => {};

  constructor(extensionUri: vscode.Uri, store: OfficeStore) {
    this.extensionUri = extensionUri;
    this.store = store;
    this.push = debounce(() => this.postState(), 80);
    this.subscription = store.onDidChange.on(() => { if (this.panel?.visible) this.push(); });
  }

  get isOpen(): boolean { return Boolean(this.panel); }
  /** True once the page has loaded inside the editor and said so. */
  get isReady(): boolean { return this.ready; }

  dispose(): void {
    this.subscription();
    this.panel?.dispose();
  }

  /** Opens (or brings forward) the office, then applies `target` once the page is ready. */
  reveal(target?: OfficeTarget): void {
    if (target) this.queued.push(target);
    if (this.panel) {
      this.panel.reveal(undefined, false);
      this.flush();
      return;
    }
    const media = vscode.Uri.joinPath(this.extensionUri, 'media', 'webview');
    const panel = vscode.window.createWebviewPanel(OFFICE_VIEW_TYPE, 'AgenVerse Office', { viewColumn: vscode.ViewColumn.Active, preserveFocus: false }, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [media],
    });
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.png');
    panel.webview.html = this.html(panel.webview, media);
    this.panel = panel;
    this.ready = false;
    panel.onDidDispose(() => { this.panel = undefined; this.ready = false; });
    panel.onDidChangeViewState(() => { if (panel.visible) this.postState(); });
    panel.webview.onDidReceiveMessage((message: WebviewToHost) => { void this.handle(message); });
  }

  private flush(): void {
    if (!this.ready) return;
    for (const target of this.queued.splice(0)) void this.panel?.webview.postMessage(target satisfies HostToWebview);
  }

  private postState(): void {
    if (this.panel && this.ready) void this.panel.webview.postMessage({ type: 'state', state: this.store.state } satisfies HostToWebview);
  }

  private reply(message: HostToWebview): void {
    void this.panel?.webview.postMessage(message);
  }

  private async handle(message: WebviewToHost): Promise<void> {
    switch (message.type) {
      case 'ready':
        this.ready = true;
        this.postState();
        this.flush();
        return;
      case 'rpc': {
        if (!isAllowedRpc(message.method, message.path)) {
          this.reply({ type: 'rpc-result', id: message.id, ok: false, error: 'That request is not available from the editor.' });
          return;
        }
        try {
          const data = await this.store.client.raw(message.method, message.path, message.body);
          this.reply({ type: 'rpc-result', id: message.id, ok: true, data });
        } catch (error) {
          this.reply({ type: 'rpc-result', id: message.id, ok: false, error: error instanceof Error ? error.message : 'The request failed.' });
        }
        return;
      }
      case 'confirm': {
        const choice = await vscode.window.showWarningMessage(String(message.message).slice(0, 1200), { modal: true }, 'Continue');
        this.reply({ type: 'confirm-result', id: message.id, accepted: choice === 'Continue' });
        return;
      }
      case 'command':
        this.onWebviewCommand(message.command, message.args);
        return;
      default:
    }
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = randomBytes(16).toString('base64');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'webview.js'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(media, 'webview.css'));
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data: blob:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
<title>AgenVerse Office</title>
</head>
<body class="in-editor">
<div id="root"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}
