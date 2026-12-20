# Running the backend with Docker

## Quick start (for a new machine)

Requirements: Docker Desktop running, and this repository.

1. Optional: `Copy-Item .env.example .env` and fill in the Firebase or Telegram values you need. Without `.env` the server starts with a local access code.
2. `docker compose up -d --build` (the first build takes a few minutes; it packages the VS Code extension into the image).
3. Open <http://127.0.0.1:4173>. Find the access code with `docker compose logs agenverse` (look for "local access code").
4. Stop with `docker compose down`. Office data stays in the `agenverse-data` volume.

### Checklist after the first start

- `docker compose ps` shows the container as `healthy` (the image and the compose file both check `/login.html`).
- <http://127.0.0.1:4173/login.html> loads, and the access code signs you in.
- <http://127.0.0.1:4173/downloads/agenverse.vsix> downloads the VS Code extension. Install it in VS Code (*Extensions: Install from VSIX…*); it connects to this container automatically when Docker is on the same computer.
- Inside VS Code, the **AgenVerse** status bar item shows *connected*. If the extension runs on a different computer, set `agenverse.serverUrl` to the container's address and paste the token from the volume (`docker compose exec agenverse cat /data/ide-token`) with **AgenVerse: Set Access Token**. Only use `127.0.0.1` addresses; the token must never leave the computer.

### Things that differ inside the container

- The image has no `.env` file (it is excluded from the build). Compose passes the values from your `.env` as environment variables instead, and the server reads them from there.
- Copilot sign-in comes from the mounted `COPILOT_HOME_DIR` (default `~/.copilot`). If Copilot says it is not signed in, sign in from a shell in the container.
- The container runs as the unprivileged `node` user; the volumes must be writable by that user (the image sets this up for `/data`, `/copilot` and `/workspace`).

The laptop backend (local office UI, Firebase phone relay and Telegram bot) can run in Docker on your own machine. There is no paid server: the container runs locally and only makes outbound connections to Firebase, Telegram and Copilot. The phone PWA stays on Vercel.

## Start

```powershell
Copy-Item .env.example .env   # then fill it in (see README)
docker compose up -d --build
docker compose logs -f
```

Open <http://127.0.0.1:4173> on the laptop and sign in, exactly as with `npm start`. Stop it with `docker compose down`.

## What the compose file does

- Builds the app (`npm ci`, `npm run build`) and runs `node start.mjs` as the unprivileged `node` user on Node 22.
- Reads your `.env` (`env_file`). The `.env` file and Firebase admin JSON keys are excluded from the image by `.dockerignore`.
- Publishes port 4173 on **127.0.0.1 only**. Inside the container the server listens on `0.0.0.0` (`AGENVERSE_BIND_HOST`), but the Host/Origin checks still expect `127.0.0.1:4173`, so open that address.
- Keeps office data (cabins, missions, Telegram pairing) in the `agenverse-data` volume (`/data`).
- Mounts your Copilot folder (`~/.copilot`, override with `COPILOT_HOME_DIR`) at `/copilot` so Copilot can use your MCP config and sign-in. If Copilot reports that it is not authenticated inside the container, sign in from a shell in the container (`docker compose exec agenverse sh`) using the Copilot login method your organization supports.
- Mounts `./workspace` (override with `AGENVERSE_WORKSPACE_DIR`) at `/workspace`. Use folders under `/workspace` as cabin workspaces; the Windows folder picker is not available in a container.

## What needs the Windows host instead

These features call Windows APIs and are turned off in the container (`AGENVERSE_REMOTE_KEEP_AWAKE=0`, `AGENVERSE_REMOTE_LOCK=0`):

| Feature | Why |
|---|---|
| Keep laptop awake / Off (sleep) | `SetThreadExecutionState` and `SetSuspendState` through PowerShell |
| Lock laptop (phone and `/lock`) | `LockWorkStation` |
| Saved LibreChat key | Windows DPAPI |
| VS Code / CLI session status | Reads live Windows process IDs from `~/.copilot/session-state` |

The camera still works with Docker, because it uses a laptop browser tab rather than the container.

For the full feature set (keep-awake, lock, sleep from the phone), run `npm start` directly on Windows. Docker is useful when you want an isolated, reproducible backend and only need prompts, status, approvals, chat and Telegram alerts.

Run only one backend for an office at a time: a second relay for the same office ID is refused.
