# AgenVerse

AgenVerse runs the 3D office animation locally in the browser. The optional remote phone UI uses Firebase for compact office status and prompt handoff; it does not send animation frames or stream full activity logs. Signed-in, approved phones also get a **Chat** tab: the delegation flow plus the latest 30 chat lines per cabin (each trimmed to 240 characters, without tool output or details) are included in the same batched status write, so chat adds no extra Firestore writes. These lines can include your prompt text and agent messages; guest QR views never receive them. Finished-task reports and the folder names of Copilot sessions open on the laptop travel the same way (see *Task reports* and *Apps on the laptop* below).

## Local development

1. Copy `.env.example` to `.env` if you do not already have `.env`.
2. Run `npm install`, then `npm run dev`.
3. Open the local URL printed by the server.

Both `npm run dev` and `npm start` load `.env`. Environment variables already set by the shell or host take precedence. Firebase mode signs in with a Firebase user account; it does not require a service-account key or Application Default Credentials.

For testing UI changes, run `npm run start:testing` (the development server with Vite hot reload). It uses the same Firebase project, office ID, accounts, and local data as the normal server: prompts and edits are real. Stop `npm start` first; both use port 4173 by default and only one desktop relay can own an office. Restart the testing server after changing server code or `.env`.

Cabin sessions disable Copilot's standalone extension surface to avoid a runtime initialization error; configured MCP servers and AgenVerse's custom tools remain available.

## Firebase phone relay

The relay is optional. Configure a Firebase project with Firestore and Email/Password Authentication enabled. Register a Firebase web app and use its web app config for the `VITE_FIREBASE_*` values below. Use the same office ID on the laptop, Firestore rules, and phone build.

### Laptop

Set these variables in the laptop's `.env`:

- `AGENVERSE_FIREBASE_PROJECT_ID`: Firebase project ID.
- `AGENVERSE_FIREBASE_WEB_API_KEY`: Firebase web API key.
- `AGENVERSE_FIREBASE_ADMIN_UID`: Firebase Authentication UID of the `@worldline.com` bootstrap administrator. Find it in Firebase Console under Authentication > Users.
- `AGENVERSE_FIREBASE_OFFICE_ID`: office ID for the desktop access policy.
- `AGENVERSE_REMOTE_OFFICE_ID`: office ID, using only letters, numbers, `_` or `-` (1–64 characters). Setting it enables the relay.
- `AGENVERSE_REMOTE_PUBLIC_URL`: HTTPS URL of the deployed remote website, for QR links.

Set `AGENVERSE_AUTH_MODE=firebase` and use the same office ID for `AGENVERSE_FIREBASE_OFFICE_ID` and `AGENVERSE_REMOTE_OFFICE_ID`. Enable Email/Password sign-in in Firebase and create the bootstrap administrator in Firebase Authentication. Set its UID in `.env`; replace the owner UID and office ID placeholders in the rules, merge them with any existing rules, and publish them.

Run `npm run login:superadmin` in an interactive terminal and enter that existing account's email and password when prompted. The password is hidden and is not stored. The command authenticates with Firebase, checks the configured UID and creates `agenverseRemote/{officeId}/superAdmins/{adminUid}` and a one-time bootstrap marker. An existing matching administrator is left unchanged; an existing record with different details is not overwritten. Do not use `npm login superadmin`: that is an npm registry login, not an AgenVerse command.

The published rules allow the configured Firebase UID, authenticated with its password, to create these records once. Protect that account: before setup its holder can initialize the super-admin record without email verification. After setup, deleting the admin record does not permit the account to recreate it while the marker remains. To revoke access, remove the admin record through Firebase Console and keep the marker; changing the configured UID also requires updating the rules. Administrators whose records were created manually before this feature should run the command once to create the marker. Only a trusted Firebase administrator should change or remove these records.

Run the laptop with `npm run dev` or `npm start` and sign in; the relay starts only after an approved user signs in. Missing required settings fail startup rather than silently switching to local-code login.

Other users register on the laptop sign-in page with an `@worldline.com` address and a password of 12–128 characters, then sign in to request approval. No verification email is sent. **An email address alone does not prove identity:** confirm each request through a trusted channel, including its Firebase UID, before approving it. The administrator grants or revokes office access on the desktop Administrator page. Approvals are bound to the requesting Firebase UID as well as the email; the user must request access before approval. Existing email-only approvals must be reapproved after their users sign in. Approving an account does not create, disable, or reset a Firebase Authentication account. The separate physical laptop access-request page does not grant office membership.

**Trust boundary:** Approved users have Firestore permissions to operate the relay from a client. They can imitate a relay or alter its status and prompt processing from another device; the rules do not establish a trusted laptop identity. Use this only with trusted approved users. Strong device authentication requires a trusted backend or device pairing design.

The relay publishes a minimal status snapshot when cabin or agent state changes, coalescing rapid updates to at most one update every two seconds. It also writes a heartbeat about every 20 seconds; the phone treats the laptop as offline when the last heartbeat is over 45 seconds old. The relay listens for queued prompts through a Firestore real-time listener. Temporary network drops (Wi-Fi or VPN changes) do not stop the relay; Firestore reconnects automatically and the phone shows the laptop as offline until the heartbeat resumes. If the relay does stop, using the signed-in desktop page restarts it without signing in again. Restarting `npm start` clears desktop sessions, so sign in on the laptop again afterwards.

### Phone web build

Build and host the phone UI separately from the laptop. `vercel.json` builds the remote UI. Set these build-time environment variables in Vercel:

- `VITE_AGENVERSE_REMOTE=1`
- `VITE_AGENVERSE_REMOTE_OFFICE_ID`: must match the laptop's office ID.
- `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`: Firebase web app config.

Alternatively, the build accepts the corresponding `AGENVERSE_FIREBASE_WEB_API_KEY`, `AGENVERSE_FIREBASE_AUTH_DOMAIN`, `AGENVERSE_FIREBASE_PROJECT_ID`, `AGENVERSE_FIREBASE_APP_ID`, and `AGENVERSE_REMOTE_OFFICE_ID` variables. Add the deployed domain to Firebase Authentication's authorized domains. Never set Admin credentials in Vercel for this static UI.

Do not put service-account credentials in the phone build or hosting-provider frontend variables. The Firebase web config is client-side; Firestore rules must restrict access. Review `firestore.remote.rules.example`, replace the office ID, owner UID and requester UID placeholders, and merge the rules into the project's existing rules rather than replacing unrelated rules. Approved users control the remote office; the separate requester account can only submit a physical access request. Do not share account credentials.

Sign in on the phone with an enabled Firebase Email/Password account. Prompts are written as short-lived queued documents, claimed by the connected laptop, and removed from the stored document before being sent to the local task engine.

### Read-only QR sharing

After deploying the website and setting `AGENVERSE_REMOTE_PUBLIC_URL` on the laptop, sign in on the desktop and choose **Share read-only QR**. The QR contains an unguessable link valid for one hour, and can be revoked from the desktop. Anyone who receives or forwards the link can see cabin and agent names and status without signing in. The guest Firestore document omits prompts, logs, workspace paths, and results; it cannot be edited or listed by guests. Treat the link as a secret and do not share it if that status is sensitive. Existing rules must not contain a broader overlapping allow rule.

Approved accounts can send prompts and handle AgenVerse approvals and questions remotely. Reviewing and applying staged workspace changes remains on the laptop.

### Optional Windows keep-awake

After confirming your organization's policies permit it, set `AGENVERSE_REMOTE_KEEP_AWAKE=1` on the laptop, restart the relay, and publish the updated Firestore rules (the `control/session` rule changed). Sign in on the phone, open **Laptop**, and select **Keep laptop awake**. The laptop stays awake until you press **Off**, even if the phone closes the page or loses its connection; there is no grace period and no phone heartbeat. As a safety net, a session still ends automatically after eight hours. **Off** (tap twice to confirm) releases the keep-awake request, locks Windows, and puts the laptop to sleep about three seconds later. Laptops with classic sleep use `SetSuspendState` (S3 sleep); Modern Standby laptops, which offer no programmatic standby, hibernate instead (hibernation must be enabled: `powercfg /hibernate on`). Once asleep, the laptop shows as offline and the phone cannot wake it. Off commands older than two minutes or meant for a previous relay run are ignored, so restarting `npm start` never sleeps the laptop by surprise. Failures are shown on the phone; start a new session to retry.

The feature makes a temporary Windows system and display keep-awake request through a hidden PowerShell helper that calls `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED)`; the request is released when the session ends, the relay stops, or the helper exits. It does not change Windows power settings or unlock the laptop. Keeping the display on uses more power and can leave the Windows lock screen visible; use **Lock laptop** on the phone (or Win+L) before leaving it unattended. A laptop can still sleep or shut down due to company policy, explicit user action, lid behavior, battery, hardware, or power loss. Verify the behavior with the laptop locked and plugged in before relying on it.

### Lock, approvals, and sessions from the phone

- **Lock laptop** (Laptop tab, tap twice) shows the normal Windows lock screen through `LockWorkStation`. Agents and prompts keep running in the background. Unlocking always needs your Windows password or PIN at the laptop; the phone can never unlock it. Set `AGENVERSE_REMOTE_LOCK=0` to turn this off.
- **Needs you** (Office tab) lists AgenVerse approvals and agent questions. Approve, reject, or answer them from the phone; the phone vibrates when a new one arrives (toggle in Settings).
- **Apps on the laptop** (Office tab, Laptop tab and the 3D office) shows every Copilot session open in Android Studio, VS Code or the Copilot CLI as its own cabin, named after its project folder (only the folder name and session title leave the laptop, never the full path or its log). Those apps only accept their own approvals on the laptop, so answer those there.
- **Prompt an idle session** (Prompt tab → *Idle sessions on the laptop*, or **Send a prompt** on a session card, on the phone or desktop): AgenVerse copies (forks) that session's conversation, with its full history, and continues it on a reviewed staged copy of the project folder. The original session in Android Studio/VS Code is not changed, and its chat window does not show the follow-up. The follow-up's questions and approvals appear under **Needs you**; it runs commands only if you allow that in Settings (see below); review its file changes on the laptop, or on the phone with phone review turned on. A session that is working or waiting in its app cannot take a prompt.

- **Commands in session follow-ups** are off by default. Turn on *Settings → Prompts to Android Studio, VS Code and CLI sessions → Allow commands* to let a follow-up run builds or tests (for example `./gradlew test`); every command waits for your approval on the laptop or phone. Build output folders are not copied into the staged copy, so a first build can take longer.

### Review and apply changes from the phone (optional)

Set `AGENVERSE_REMOTE_REVIEW=1` on the laptop, restart, and republish the Firestore rules. When a task (or session follow-up) finishes with staged changes, approved phones then see the changed files with their diffs (up to 25 files, 3,000 characters per file and 40,000 in total; longer diffs are shortened) and can **Apply** all or selected files, or **Discard all**, each with a second tap to confirm. Files edited on the laptop since the task started are kept back for review there. **This sends code diffs from your project through Firebase**: only enable it if your organization allows that. Without the setting, review stays on the laptop as before.

### Phone notifications

Installed phone apps can receive background alerts (new approvals, questions, and finished tasks with the report's outcome) even when the app is closed: open **☰ → Settings → Turn on notifications** on each phone. On iPhone, add the app to the Home Screen first. The laptop sends the alerts itself with Web Push (VAPID keys are created in the AgenVerse data folder as `push-vapid.json`); the alert text is end-to-end encrypted to the phone and passes through the phone's push service (Google, Apple or Mozilla). Alerts stop while the laptop is asleep or offline. Set `AGENVERSE_REMOTE_PUSH=0` to turn this off. Telegram's finished-task alert now also starts with the outcome sentence.

### Reports and usage on the Agents page

**Task reports** lists the reports of recent tasks, with search, **Read full report**, and **Post to Jira / GitLab**: enter an issue key or merge-request URL and pick a cabin with the Jira or GitLab MCP server; that cabin runs a short task that posts the report as a comment (the write still asks for approval unless auto mode is on). **Usage** shows tokens today, over 7 and 30 days, per day, per cabin and per model, from the task archive (provider-reported counts only; Copilot bills by premium requests, so this shows relative effort, not cost). Tasks finished before this version have no usage counts.

**After updating, republish the Firestore rules** from `firestore.remote.rules.example`: the relay publishes the new `review` and `pushKey` features, accepts the `apply-changes`/`reject-changes` commands, and phones register push subscriptions in `pushSubscriptions/{uid}`.

### Task reports

When a task finishes, the Chief (or the session's Copilot) ends with a short report: **Outcome**, **What was done**, **Changes**, **How it was checked** and **Needs your attention**. AgenVerse adds facts it measured itself (duration, helper agents, files changed, approvals, tokens). The report appears on the cabin card (desktop and phone), in the 3D board, in desktop notifications and in **Read full report**. Approved phones receive the report text (up to 1,500 characters) in the same batched status write as chat; guest QR views never receive it.

### Optional camera

Set `AGENVERSE_REMOTE_CAMERA=1`, restart the relay, publish the updated Firestore rules, and keep the AgenVerse page open in a laptop browser with camera permission. The phone's **Camera** tab can take a photo or start a live view (stops after 15 minutes). The laptop page shows a banner and the camera light turns on while the camera is in use. Live video goes directly between the browser tabs over WebRTC (STUN only, so very strict networks can block it); photos pass through Firestore once and the phone deletes them after loading. Only the office owner can use the camera. Check your organization's policy before enabling it.

### Phone app (PWA) and Telegram

AgenVerse uses two phone channels with different jobs:

- **Phone app (PWA)** — the full experience: live 3D office, Chat, Prompt, Laptop controls, Camera and Settings. The bottom bar holds the four main tabs (Office, Chat, Prompt, Laptop); the **☰ menu** (top left) opens every section, including Camera, Telegram and Settings, plus **Install app** and Sign out. To install it, open the Vercel URL and choose **Install app** from the menu, or the browser's *Add to Home screen* (iPhone: Safari → Share → Add to Home Screen). It opens full-screen with its own icon. The service worker caches only the app shell for faster start-up; office data always comes live from Firebase and nothing private is cached.
- **Telegram bot** — optional extras: push alerts for new approvals, questions and finished tasks with one-tap Approve/Reject, plus `/status`, `/prompt`, `/lock`, `/awake`, `/off` and `/photo`. It runs inside the laptop backend with long polling, so it needs no public server. Set `AGENVERSE_TELEGRAM_BOT_TOKEN` (from @BotFather), restart, then connect from the PWA's **☰ menu → Telegram**. See [docs/TELEGRAM.md](docs/TELEGRAM.md) for setup, pairing, privacy and policy notes.

After updating to this version, republish the Firestore rules: the relay now publishes `telegram` status fields and accepts the owner-only `telegram-link` / `telegram-unlink` commands.

## VS Code extension

`extensions/vscode` is the AgenVerse extension: the 3D office in an editor tab, cabins and agents, **Needs You**, native diffs with per-file **Accept** and **Reject**, an `@agenverse` chat participant and tools for Copilot, a status bar summary and notifications. It is a client of this app: tasks started in the editor also show on the website and the phone, and the other way round. See [extensions/vscode/README.md](extensions/vscode/README.md).

Install page and download: <https://agenverse.vercel.app/install-vscode.html> (the `.vsix` is built into the website by `npm run package:extension`, which the Vercel build runs first; the desktop server also serves it at `/downloads/agenverse.vsix`). The extension opens <https://agenverse.vercel.app/> from its *Open the AgenVerse website* command and its first-run message; change that with the `agenverse.websiteUrl` setting.

```
npm install                      # here, then:
cd extensions/vscode && npm install
npm run build && npm run package    # creates agenverse-<version>.vsix; install it with "Extensions: Install from VSIX…"
```

**How it connects.** On start the server writes `ide-connection.json` (where it listens) and `ide-token` (a random secret, created once) into its data folder. The extension reads both, so there is no sign-in and nothing to copy. The token is sent only to `127.0.0.1` on this computer, as `Authorization: Bearer`. It allows tasks, cabins, approvals and reviews, never sign-in, administration, providers, sharing or settings, and works in both local and Firebase sign-in modes. To issue a new token, delete `ide-token` and restart. Set `AGENVERSE_DATA_DIR` as usual; the extension has a matching `agenverse.dataDirectory` setting.

## Docker

The laptop backend can also run with `docker compose up -d --build` on your own machine (no paid server). The VS Code extension can connect to it: set `agenverse.serverUrl` to `http://127.0.0.1:<port>` and paste the container's `ide-token` with *AgenVerse: Set Access Token*. Keep-awake, lock and sleep need Windows APIs, so they only work with `npm start` on the Windows host. See [docs/DOCKER.md](docs/DOCKER.md).
### Requesting access

Create a separate Firebase Email/Password account for the person who may request access. Put that account's UID in `REPLACE_WITH_REQUESTER_UID` in the rules. Share the deployed phone site's URL followed by `/#request-access`; the requester signs in with their own account and sends a request. The example rules allow that account to submit at most one request per minute. Extend the allowlist deliberately for additional requester accounts.

Pending requests appear on the owner's phone **while the remote site is open**. Acknowledging a request does not unlock Windows, grant login access, or send an approval to the requester. There is no background push notification. The link needs to be accessible separately, such as on a printed card; it cannot be displayed by the app on the locked Windows screen. Use Windows credentials and follow organization policy for any actual access.

## Firebase usage and limits

Animation is local (`src/main.js`); it does not make Firebase requests per frame. The phone subscribes to the current office state with Firestore `onSnapshot`, not a polling loop. The relay publishes only status snapshots and a heartbeat. Writes are therefore driven by actual status changes (coalesced to two seconds) plus the roughly 20-second heartbeat—not by the frame rate. A shorter batching interval can increase usage during busy periods.

As a rough implementation-specific estimate, eight hours of an unchanged but connected office means about 1,440 heartbeat writes. Each heartbeat also reads the state document in a Firestore transaction; one connected phone receives the snapshot update. That is roughly 1,440 writes and 2,880 reads (laptop transaction reads plus phone listener reads), before initial connection, reconnects, status changes, prompt traffic, membership checks, or security-rule reads. This is an estimate, not a free-tier guarantee. Check [current Firestore quotas](https://firebase.google.com/docs/firestore/quotas) and monitor actual usage in Firebase; limits and other services' plans can change.

Keep-awake adds only two phone writes per session (start and Off), plus the related transaction, rules, and laptop session-listener reads.

Access requests, acknowledgments, their listener updates, and reconnects add further reads and writes.

Firebase/Vercel connectivity and real-phone behavior must be tested with your own project and deployment; local tests do not verify those external integrations.
