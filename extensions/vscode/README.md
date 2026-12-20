# AgenVerse for VS Code

Your AI workforce office, inside the editor. Watch your cabins of agents work in a live 3D office, hand them tasks from the editor or from Copilot Chat, see everything they do, and review their changes with the editor's own diff view before anything touches your project.

It is a client of the AgenVerse app running on your computer. A task started here also shows up on the AgenVerse website and on your phone, and the other way round.

## What you get

- **A 3D office in an editor tab.** Every cabin, every agent, who is working, who is waiting for you. Click an agent for its activity, messages and logs; read the live feed; see the delegation chain from the Chief down to the helpers it created. The office also shows Copilot sessions open in Android Studio, VS Code and the CLI, one cabin per project folder.
- **Native review, like Copilot's edit review.** The agents work on a copy of your project. Their changed files appear under **Changes to Review**. Open any file for a side-by-side diff, then **Accept** (writes that one file into your folder) or **Reject** (drops it). Select several files to decide them together. Nothing reaches your folder before you decide, and a file you edited yourself in the meantime is never overwritten.
- **Give work from anywhere.** *Quick Task* for a one-liner, *New Task* in the office for a long prompt with screenshots, **Ask a Cabin About the Selection** from the editor menu, `@agenverse` in Copilot Chat, the AgenVerse website, or your phone.
- **Copilot is connected.** `@agenverse fix the failing refund tests` starts a task and streams what the agents do, including approvals, questions and the final report. Copilot's agent mode can also call AgenVerse itself through three tools: list cabins, start a task, task status.
- **You are never blind.** A status bar item shows working, waiting and to-review counts. **Needs You** lists every approval and question with Approve, Reject and Answer buttons. Pop-ups tell you when an agent needs you and when a task finishes, with its outcome. *Show Task Log* streams every step into an output channel. *Read Report* opens the Chief's report as a document.
- **Safe by default.** Approvals show the full request before you decide. Commands and web access are never approved from a pop-up without a details step.

## Getting started

1. Start AgenVerse once (`npm start` in its folder). It writes a connection file and an access token into its data folder.
2. Install the extension. It finds the running app on its own: no sign-in, nothing to copy.
3. Click the **AgenVerse** item in the status bar, or open the AgenVerse view in the activity bar.

If it says it is not connected, the message says why and what to do. **AgenVerse: Reconnect** retries.

### How the connection works, and why it is safe

The extension reads two files from AgenVerse's data folder (`%LOCALAPPDATA%\AgenVerse` by default), which only your operating-system user can open: the address of the running server and a random access token. It sends the token only to `http://127.0.0.1` on this computer: any other address is refused. The token gives access to tasks, cabins and reviews only, never to sign-in, administration or settings. Delete `ide-token` and restart AgenVerse to issue a new one.

AgenVerse in a container: set `agenverse.serverUrl` to `http://127.0.0.1:<port>` and run **AgenVerse: Set Access Token** to paste the contents of the container's `ide-token` file.

## Settings

| Setting | What it does |
| --- | --- |
| `agenverse.notifications` | `all`, `needsYou` or `off`. |
| `agenverse.defaultCabin` | Cabin for tasks from Copilot Chat and the tools when none is named. |
| `agenverse.openOfficeOnTaskStart` | Show the office when a task starts from the editor. |
| `agenverse.streamTaskLog` | Also stream every step into an output channel. |
| `agenverse.dataDirectory` | Where AgenVerse keeps its data, if not the default. |
| `agenverse.serverUrl` | Address for a containerised AgenVerse (loopback only). |

## Developing

```
npm install            # at the AgenVerse root, then here
npm run build          # type-check, bundle the host (esbuild) and the webview (Vite)
npm test               # unit tests (Node 24 or newer, runs the TypeScript directly)
npm run test:integration   # the real server plus a real, isolated VS Code window
npm run package        # AgenVerse-<version>.vsix
```

Layout: `src/core` has no dependency on VS Code (connection, client, live store, selectors) and is unit tested; `src/ui` adapts it to the editor (views, commands, diffs, notifications, chat, tools, the webview host); `webview/` is the 3D office, reusing the AgenVerse app's own React components and scene with the network and dialogs swapped for the editor's. `harness/` runs that page in a plain browser with fake VS Code themes, for UI work: `node harness/capture.mjs <folder>` takes Dark+ and Light+ screenshots.
