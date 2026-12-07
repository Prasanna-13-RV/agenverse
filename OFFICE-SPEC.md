# AgenVerse Office Specification

Read this first. Update it when an architectural decision changes.

## Concept

AgenVerse is a local 3D office for running teams of AI agents. The unit is the **cabin**: one Chief agent plus the agents it creates for a task. Agents exist only while a mission runs. Nothing in the office is simulated: every agent, state, model, question, approval and change shown is derived from real server state, which in turn comes from real provider sessions. GitHub Copilot is the only provider that can execute tasks.

## Runtime

- Three.js 0.180 from the local `three` package (ES modules, import map). No bundler, no CDN.
- Node.js standard-library HTTP server on `127.0.0.1:4173` (`PORT` overrides). Entry: `server.mjs`.
- Auth: a random access code printed at start is exchanged at `/login.html` for an HttpOnly, SameSite=Strict session cookie held in memory. Every route except the login page, its script/CSS and the token-protected Claude hook requires the cookie; non-GET requests also require the exact same-origin `Origin`; the `Host` must match. JSON bodies ≤ 64 KB.
- Static files: only `index/settings/agents/skills/help/login.html`, `app.css`, `src/*.js` and the Three.js build.
- Persistence: `%LOCALAPPDATA%\AgenVerse` (or `AGENVERSE_DATA_DIR`): `cabins.json`, `cabin-missions.json` (last 25 missions), `stages/` (staged project copies). `agenverse/data/` (or `AGENVERSE_ACTIVITY_DIR`) holds the provider event log used by the optional Claude hook bridge.

## Server modules (`server/`)

| File | Responsibility |
|---|---|
| `cabin-store.mjs` | Cabin settings (up to 8; 1 created on first run), the default model for new cabins, and the local library of named Markdown skills. Each cabin can select up to 10 skills (60,000 total characters); each skill is up to 20,000 characters. Existing cabins are retained on upgrade. |
| `cabin-engine.mjs` | Missions. Starts a Copilot client + one session per agent. Custom tools include `create_agent` (validated role/task/model; cost-capped to the cabin's tier and the verified catalog; max 24 delegated agents per turn, depth 3), `ask_owner`, `list_team`, `message_agent` and, for local work, `claim_files`. In `delegate` mode the Chief has custom tools only (no MCP, no files) and delegates real work. Publishes a snapshot (cabins, agents, questions, approvals, activity, warnings). Keeps a per-mission log (max 1,200 lines, redacted detail up to 1,800 chars) built from provider events: reasoning summaries, messages, tool start/complete with arguments/results, MCP server status, usage, errors. `sendMessage` delivers an owner message to a running agent (`mode: immediate`); `decideAllApprovals` approves/rejects all pending requests. Handles permissions, stop, staged-change review. |
| `images.mjs` | Validates pasted images (max 4, 5 MB each, PNG/JPEG/GIF/WebP, magic bytes checked) and converts them to Copilot blob attachments. |
| `external-sessions.mjs` | Read-only listing of Copilot sessions other apps keep in `~/.copilot/session-state` (open = a live PID in `inuse.<pid>.lock`). Reads `workspace.yaml` and the last 1 MB of `events.jsonl`; derives working/waiting/idle from permission and ask-user events; text is redacted and truncated. AgenVerse's own sessions are excluded. |
| `cabin-routes.mjs` | HTTP API for cabins, missions, questions, approvals, changes, MCP list, models, folder picker (Windows dialog). |
| `workspace-stage.mjs` | Copies a project into an isolated stage (skips `.git`, `node_modules`, build dirs, secret files, symlinks; limits 5000 files/150 MB/10 MB per file), lists changes against a SHA-256 manifest, builds diffs, and applies selected changes with conflict detection and no writes through symlinked parents. |
| `mcp-discovery.mjs` | Reads `~/.copilot/mcp-config.json`; returns only name, type, host and whether credentials exist. |
| `provider-service.mjs` | Copilot auth + model catalog (`getAuthStatus`, `listModels`), Claude CLI auth check, LibreChat check. |
| `provider-adapters.mjs`, `activity-store.mjs`, `claude-hook-bridge.mjs` | Event normalisation and the append-only event log (used by `/status.json`, `/events`, `/sessions`, Claude hooks). Redaction helpers live here. |
| `local-auth.mjs`, `secret-store.mjs`, `json-store.mjs` | Local auth, DPAPI-encrypted LibreChat key, atomic JSON writes. |

## Mission flow

1. `POST /api/cabins/:id/missions {request}` verifies Copilot and the cabin; one active mission per cabin; a cabin with pending changes is busy.
2. Local workspaces: up to ten non-overlapping folders are validated (absolute, exist, not a drive root/system folder/AgenVerse data) and staged; the Chief's working directory is the stage. Multiple folders appear as `folder-1`, `folder-2`, etc. and review identifies their original paths. GitLab may be selected alongside local folders; this adds branch guidance, while actual MCP access and approvals are controlled by the server and approval settings. Otherwise an empty temp directory is used.
3. Chief session: model = cabin's chosen model, else the newest available Sonnet model. If Sonnet is unavailable, the owner must select an available model in cabin settings. The default for newly created cabins can be changed in settings, without changing existing cabins.
4. Each `create_agent` call creates a session on the chosen model, runs it, and returns its result to the caller. Helpers may create further helpers.
   The Chief is instructed to coordinate analysis, implementation, integration, independent review and testing as appropriate, but those stages are model-directed, not enforced gates. Active agents can list their team and send peer-attributed messages; SDK acceptance does not prove a message was read. Local agents can reserve staged paths; overlapping claims and writes through normal permission-checked file tools are rejected. Claims release when the agent finishes and do not constrain shell commands or external systems.
5. Sessions use `permissions.mode = manual`; if the SDK does not confirm manual mode the agent is stopped. Tools: `mcp:*` and `custom:*` always; for local workspaces also `view, edit, create, glob, grep` (plus PowerShell tools if the cabin enables commands). Selected owner-created skills are supplied as instructions to the Chief and each agent; edits apply on the next mission or continuation. Native skill discovery, web fetch, provider sub-agents, hooks and Git discovery remain disabled. Skills do not grant permissions. MCP servers not enabled for the cabin are disabled at session creation and again after it, and any call to them is rejected; Copilot's built-in `github-mcp-server` is always disabled.
6. Permission policy: reads/writes inside the stage are auto-approved; read-only MCP calls only if the cabin opts in; hook/extension/memory/workflow requests are rejected; everything else (commands, MCP writes, URLs, paths outside the stage) becomes an approval the owner must decide. Approval details are redacted and truncated.
7. On finish the stage is diffed; changes make the mission `review`. Apply writes selected files, refusing any whose original changed after the snapshot (those stay staged). Reject deletes the stage.
8. Stop sets a flag, rejects pending questions/approvals, aborts all sessions and, after 10 s, stops the client.
9. A new task supersedes prior visible agents but retains task history. Removing an agent stops it and its delegated descendants and hides them while keeping the mission log; removing the Chief stops the mission. Clear memory requires an idle cabin and resolved staged changes and permanently deletes the cabin's retained mission history and recorded Copilot sessions. Session identifiers not retained in history, other tools' data, and external changes cannot be cleared.

## HTTP API (all authenticated)

`GET /api/cabins/state` and `GET /api/cabins/stream` (SSE snapshot, polling fallback in the UI) · `POST /api/cabins`, `PATCH|DELETE /api/cabins/:id`, `POST /api/cabins/:id/workspace/pick`, `POST /api/cabins/:id/missions {request, images?}` · `GET /api/missions`, `GET /api/missions/:id`, `GET /api/missions/:id/log`, `POST /api/missions/:id/{stop,dismiss}`, `POST /api/missions/:id/agents/:agentId/message {message, images?}`, `GET|POST /api/missions/:id/changes` · `POST /api/cabin-questions/:id`, `POST /api/cabin-approvals/:id`, `POST /api/cabin-approvals {decision, missionId?}` (all pending) · `POST /api/missions/:id/auto {enabled}` · `GET /api/external-sessions`, `GET /api/external-sessions/:id` · `GET /api/mcp/servers`, `GET /api/copilot/models` · providers: `GET /api/providers`, `PUT /api/providers/settings`, `POST /api/providers/test/{claude,copilot,librechat}` · `/status.json`, `/events`, `/agents`, `/tasks`, `/sessions`.

Skills and defaults: `GET|POST /api/skills`, `PUT|DELETE /api/skills/:id`, `GET|PUT /api/cabin-defaults`. Skill deletion is blocked while any cabin uses it. `DELETE /api/missions/:id/agents/:agentId` removes an agent from the cabin without deleting logs; `DELETE /api/cabins/:id/memory` permanently clears the cabin's retained mission history and recorded Copilot sessions.

## 3D office (`src/`)

- `cabin-office.js`: floating oak slab with up to 12 glass-walled plots in a 4×3 grid. Plots 0–7 are Chiefs' cabins; 8–11 are read-only cabins for other Copilot apps. Small teams use the original Chief desk and eight agent desks. Larger teams use a round collaboration table, and cabins and plot spacing grow with the number of agents. Crowded labels may be hidden to avoid overlap. Characters and activity reflect real agent state; the table does not simulate communication. Floating badges count questions, approvals and pending changes.
- `camera.js`: orthographic three-quarter camera; free 360° orbit, pan (right/middle drag, arrow keys/WASD), wide zoom, `F`/Home fit-all, animated `focusCabin`/`focusAgent`, double-click to focus, reduced-motion aware.
- `character.js`, `furniture.js`: low-poly characters, chairs, desks and props (shared geometry/materials, batched where possible).
- UI: `main.js` (wiring, sleep rule: no active work and no activity for 3 minutes, no pending items), `ui-cabins.js` (cabin list, task dock), `ui-side.js` (Needs you with Approve all / Live / Agent with message box / Logs tabs), `ui-logs.js` (log viewer with filters), `ui-review.js` (diff review), `dom.js` (helpers incl. image paste/drop tray; text is always set through `textContent`), `settings.js`, `agents.js`, `login.js`. Pins over the 3D view mark agents that need you.
- The 3D view sits between the side panels so no cabin is hidden behind them; panels collapse with `L`/`I`.

Palette: background `#11151b`, oak floor, cream/glass walls, brass `#c69b58` accents; cabin accents `#5b91c9 #6e9b86 #d58973 #d2a84f #8b83bd #c77d9a #547c91 #8b9873`. Status colours: idle grey, working green, waiting amber, done sage, failed red, review violet.

## Known limitations (do not hide these)

- Only Copilot can run tasks. Claude/LibreChat cabins refuse tasks.
- Jira/Confluence/GitLab flows depend on the user's MCP servers and Copilot's ability to authenticate them non-interactively; not verified against the real servers in this repository's tests. OAuth servers need a one-time sign-in through Copilot; Copilot sessions take about 25 s before MCP servers connect.
- Messages reach only agents that are still running; a finished agent is continued with `POST /api/missions/:id/agents/:agentId/continue {message, images?}`, which resumes its stored Copilot session (`client.resumeSession(agent.sessionId, …)`) in the same mission, re-supplying tools, permissions and system message (they are not stored with the session). Images go only to the Chief at task start (and to the agent you message or continue).
- The Copilot SDK runtime is not an OS sandbox. File tools are scoped to the stage by permission checks and the working directory; enabling commands lets agents act outside the copy (each asks first).
- No automatic resume of a task that was running at restart (it is marked interrupted; use Continue), no pause, and no mid-task model change. Continuing a local-folder cabin uses a fresh staged copy. Token counts come from provider usage events and exclude anything the provider does not report.
- Agent text (results, summaries) is redacted for secret-like patterns only; the Chief's summary is shown as plain text.
- Agent names are their roles; very crowded teams may have some labels hidden to prevent overlap.
