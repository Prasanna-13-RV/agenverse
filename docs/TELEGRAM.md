# Telegram companion bot

AgenVerse has two phone channels:

| | Phone app (PWA) | Telegram bot |
|---|---|---|
| Purpose | Full experience: live 3D office, chat, delegation chain, laptop controls, camera, settings | Extras: push alerts and one-tap quick actions |
| Opens from | Home-screen icon (installed PWA) or the Vercel URL | Telegram, even when the PWA is closed |
| Notifications | Only while the page is open (vibration) | Real push notifications from Telegram |
| Data path | Firebase (Firestore) | Telegram Bot API, directly from the laptop |

Use the PWA to watch and steer the office; use Telegram to be told when something needs you.

## What the bot does

- **Alerts** (only changes, never a stream):
  - 🔔 a new approval, with **Approve** / **Reject** buttons;
  - ❓ a new agent question, with choice buttons (or reply to the message to answer);
  - ✅ / ❌ a task finished, failed or was interrupted, with a short summary;
  - 🟢 / 🔌 the laptop backend started or stopped.
- **Commands:**

| Command | Action |
|---|---|
| `/status` | Cabins, what they are doing, and how many items need you |
| `/pending` | Re-send every open approval and question |
| `/prompt <task>` | Start a task (asks which cabin when there are several). A plain message does the same. |
| `/lock` | Lock Windows; agents keep working |
| `/awake` | Turn on keep-awake (same session as the PWA's Laptop tab) |
| `/off` | Asks for confirmation, then locks and sleeps the laptop |
| `/photo` | Take a laptop camera photo (needs the camera feature and an open laptop page) |
| `/unlink` | Disconnect this chat |
| `/help` | List the commands |

## Set up

1. In Telegram, open **@BotFather**, send `/newbot`, and pick a name and a username ending in `bot`. Copy the token it gives you.
2. Add it to the laptop's `.env` (never commit it):

   ```env
   AGENVERSE_TELEGRAM_BOT_TOKEN=123456789:AA...
   ```

3. Republish the Firestore rules from `firestore.remote.rules.example` (they now allow the `telegram-link` / `telegram-unlink` commands and the `telegram` status fields).
4. Restart `npm start` and sign in on the laptop. The console prints `Telegram bot @yourbot is running`.
5. In the PWA, open the **☰ menu → Telegram → Connect Telegram**, then tap **Open Telegram** and press **Start**. You get "✅ Connected to AgenVerse".

Only the office owner (the super-admin) can connect or disconnect Telegram.

Optional: to pin the bot to one chat without the pairing step, set `AGENVERSE_TELEGRAM_CHAT_ID=<your numeric chat id>`. Unlinking from the phone is then disabled.

## How pairing stays private

- The PWA creates a random one-time code in the browser and sends only its **SHA-256 hash** to the laptop through Firestore. The code itself goes only into the Telegram link.
- The link is valid for 10 minutes and works once. A wrong or expired code is refused.
- The bot accepts only **private chats** and only the **one paired chat**; everyone else is ignored. Connecting a new chat disconnects the previous one.
- The paired chat ID is saved in `%LOCALAPPDATA%\AgenVerse\telegram.json` (or `AGENVERSE_DATA_DIR`).
- Buttons carry short tokens that only the laptop's memory can resolve, so a restart expires old buttons.

## Cost and hosting

The bot runs **inside the laptop backend** and uses Telegram long polling (`getUpdates`), so it needs no public URL, no webhook and no paid server. The Bot API is free. When the laptop sleeps or the backend stops, the bot stops answering until it is back.

## Privacy and policy

Alerts include task text, approval titles/commands (trimmed), questions and short summaries. These messages pass through Telegram's servers and stay in the chat history. **Check your organization's policy before sending company prompts or results through Telegram.** If that is not allowed, leave `AGENVERSE_TELEGRAM_BOT_TOKEN` unset; the PWA works without it.

## Troubleshooting

- *"Telegram is not set up on the laptop"* — the token is missing; add it to `.env` and restart.
- *The menu shows Telegram "Blocked"* — the laptop cannot reach `api.telegram.org` (company networks often block Telegram; the console prints `Telegram cannot be reached from this network`). The laptop retries every minute and connects by itself on a network that allows Telegram, e.g. at home. Do not bypass your company's network rules; use the PWA instead.
- *The menu shows Telegram "Error"* — Telegram rejected the token. Copy it again from @BotFather (`/mybots` → API Token) and restart.
- *Buttons say "This button has expired"* — the laptop restarted; send `/pending` for fresh buttons.
