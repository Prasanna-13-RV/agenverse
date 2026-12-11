# AgenVerse

AgenVerse runs the 3D office animation locally in the browser. The optional remote phone UI uses Firebase for compact office status and prompt handoff; it does not send animation frames or stream full activity logs.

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

Approved accounts can currently send prompts remotely. Full remote editing, including handling approvals and applying workspace changes, is not implemented; these actions remain on the laptop.

### Optional Windows keep-awake

After confirming your organization's policies permit it, set `AGENVERSE_REMOTE_KEEP_AWAKE=1` on the laptop, restart the relay, and deploy the updated Firestore rules. Sign in on the phone and select **Start keep-awake session**. The phone must remain connected and its page able to send heartbeats; mobile browsers can suspend background tabs. Choose a disconnect grace period from one to ten minutes (default two); changes take effect on the next heartbeat. A session is limited to eight hours. End it on the phone or wait for the grace period after losing contact. An unexpected helper failure is shown on the phone; start a new session to retry.

The feature makes a temporary Windows system keep-awake request; it does not change Windows power settings or unlock the laptop. Lock Windows separately with Win+L before leaving it unattended. A laptop can still sleep or shut down due to company policy, explicit user action, lid behavior, battery, hardware, or power loss. It cannot wake a laptop that is already asleep. Verify the behavior with the laptop locked and plugged in before relying on it.

### Requesting access

Create a separate Firebase Email/Password account for the person who may request access. Put that account's UID in `REPLACE_WITH_REQUESTER_UID` in the rules. Share the deployed phone site's URL followed by `/#request-access`; the requester signs in with their own account and sends a request. The example rules allow that account to submit at most one request per minute. Extend the allowlist deliberately for additional requester accounts.

Pending requests appear on the owner's phone **while the remote site is open**. Acknowledging a request does not unlock Windows, grant login access, or send an approval to the requester. There is no background push notification. The link needs to be accessible separately, such as on a printed card; it cannot be displayed by the app on the locked Windows screen. Use Windows credentials and follow organization policy for any actual access.

## Firebase usage and limits

Animation is local (`src/main.js`); it does not make Firebase requests per frame. The phone subscribes to the current office state with Firestore `onSnapshot`, not a polling loop. The relay publishes only status snapshots and a heartbeat. Writes are therefore driven by actual status changes (coalesced to two seconds) plus the roughly 20-second heartbeat—not by the frame rate. A shorter batching interval can increase usage during busy periods.

As a rough implementation-specific estimate, eight hours of an unchanged but connected office means about 1,440 heartbeat writes. Each heartbeat also reads the state document in a Firestore transaction; one connected phone receives the snapshot update. That is roughly 1,440 writes and 2,880 reads (laptop transaction reads plus phone listener reads), before initial connection, reconnects, status changes, prompt traffic, membership checks, or security-rule reads. This is an estimate, not a free-tier guarantee. Check [current Firestore quotas](https://firebase.google.com/docs/firestore/quotas) and monitor actual usage in Firebase; limits and other services' plans can change.

An active keep-awake session adds approximately 960 phone heartbeat writes in eight hours, plus transaction and rules reads and the laptop's session-listener reads. These are additional to the office relay traffic above.

Access requests, acknowledgments, their listener updates, and reconnects add further reads and writes.

Firebase/Vercel connectivity and real-phone behavior must be tested with your own project and deployment; local tests do not verify those external integrations.
