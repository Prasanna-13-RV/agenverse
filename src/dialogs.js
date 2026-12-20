// Confirmation prompts for the office UI. Browsers use window.confirm. Hosts that cannot show it, such as the VS Code
// webview, build with this module replaced by one that asks the host for a native dialog. Always await the result.
export async function confirmAction(message) {
  return window.confirm(message);
}
