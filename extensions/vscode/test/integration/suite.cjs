// Runs INSIDE VS Code (the extension host), against the real AgenVerse server started by run.mjs.
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const vscode = require('vscode');

const project = process.env.AGENVERSE_TEST_PROJECT;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, label, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${label}`);
    await sleep(100);
  }
}
const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs);
const diffTab = () => tabs().find((tab) => tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.scheme === 'agenverse-change');
const read = (name) => readFileSync(join(project, name), 'utf8');
const results = [];
const test = async (name, body) => { try { await body(); results.push(`ok   ${name}`); } catch (error) { results.push(`FAIL ${name}\n     ${error.stack}`); throw error; } };

exports.run = async () => {
  const extension = vscode.extensions.getExtension('agenverse.agenverse');
  assert.ok(extension, 'the extension is installed in the test host');
  const api = await extension.activate();

  try {
    await test('every declared command is registered', async () => {
      const declared = extension.packageJSON.contributes.commands.map((entry) => entry.command);
      const registered = new Set(await vscode.commands.getCommands(true));
      assert.deepEqual(declared.filter((command) => !registered.has(command)), []);
      assert.ok(declared.length >= 28);
    });

    await test('it finds the running AgenVerse by itself and shows the seeded task', async () => {
      const state = await until(() => (api.state().connection.phase === 'connected' ? api.state() : null), 'a connection to AgenVerse');
      const cabin = state.snapshot.cabins.find((entry) => entry.name === 'Review cabin');
      assert.ok(cabin, 'the seeded cabin is listed');
      assert.deepEqual([cabin.status, cabin.changes], ['review', 2]);
    });

    await test('the 3D office boots inside a real VS Code webview (content security policy included)', async () => {
      await vscode.commands.executeCommand('agenverse.openOffice');
      await until(() => tabs().some((tab) => tab.input instanceof vscode.TabInputWebview), 'the office tab');
      await until(() => api.officeReady(), 'the page to start and report ready', 30000);
    });

    await test('Review Changes opens a native diff with the proposed text on the right', async () => {
      const mission = api.state().snapshot.cabins.find((entry) => entry.name === 'Review cabin').missionId;
      await vscode.commands.executeCommand('agenverse.reviewChanges', { missionId: mission });
      const tab = await until(diffTab, 'a diff editor for the first changed file');
      assert.equal(tab.input.modified.path, '/a.txt');
      assert.equal((await vscode.workspace.openTextDocument(tab.input.original)).getText(), 'a original\n');
      assert.equal((await vscode.workspace.openTextDocument(tab.input.modified)).getText(), 'a CHANGED\n');
      assert.equal(read('a.txt'), 'a original\n', 'nothing reaches the project before a decision');
    });

    await test('Accept writes the file into the project and leaves the rest under review', async () => {
      await vscode.commands.executeCommand('agenverse.acceptCurrentDiff');
      await until(() => read('a.txt') === 'a CHANGED\n', 'a.txt to be written');
      await until(() => api.state().snapshot.cabins.find((entry) => entry.name === 'Review cabin').changes === 1, 'one file left to review');
      assert.equal(existsSync(join(project, 'c.txt')), false, 'the other proposed file is not applied');
      await until(() => !diffTab(), 'the finished diff tab to close');
    });

    await test('Reject drops the last file, and the task is no longer waiting for review', async () => {
      const mission = api.state().snapshot.cabins.find((entry) => entry.name === 'Review cabin').missionId;
      await vscode.commands.executeCommand('agenverse.rejectFile', { kind: 'file', task: { missionId: mission }, file: { path: 'c.txt' } });
      const cabin = await until(() => { const entry = api.state().snapshot.cabins.find((item) => item.name === 'Review cabin'); return entry.changes === 0 ? entry : null; }, 'no changes left');
      assert.equal(cabin.status, 'completed');
      assert.equal(existsSync(join(project, 'c.txt')), false, 'a rejected new file never reaches the project');
      assert.equal(read('b.txt'), 'b keep\n');
    });

    await test('Copilot can see the cabins through the registered tools', async () => {
      const names = vscode.lm.tools.map((tool) => tool.name);
      for (const name of ['agenverse_list_cabins', 'agenverse_start_task', 'agenverse_task_status']) assert.ok(names.includes(name), name);
      const result = await vscode.lm.invokeTool('agenverse_list_cabins', { toolInvocationToken: undefined, input: {} });
      const text = result.content.map((part) => part.value ?? '').join('');
      assert.match(text, /Review cabin/);
    });
  } finally {
    console.log(`\n${results.join('\n')}\n`);
  }
};
