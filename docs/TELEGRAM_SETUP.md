<p align="center">
  <img src="assets/rin-banner.gif" alt="Rin, the animated virtual assistant: blinking, talking with lip-sync and reacting to a headpat" width="100%">
</p>

# Telegram BotFather & 3D Video-Call Mini App Setup

RIN connects seamlessly to Telegram so you can chat, talk via natural voice notes, receive proactive deadline & task breakdown reminders, and open the 3D video-call interface directly from Telegram.

---

## Step 1: Create Your Bot via `@BotFather`

1. Open Telegram and search for **`@BotFather`**.
2. Send `/newbot`.
3. Choose a display name (e.g., `Rin Virtual Assistant`) and a username ending in `bot` (e.g., `dika_rin_assistant_bot`).
4. Copy the **HTTP API Token** that BotFather provides.

## Step 2: Get Your Personal Chat ID (Security Allowlist)

To ensure **only you** can control your personal assistant, tasks, and memories:
1. Message `@userinfobot` (or `@raw_data_bot`) on Telegram to get your numeric `Id` (e.g., `123456789`).
2. Add both values to your `.env` file in the project root:

```env
TELEGRAM_BOT_TOKEN=123456789:ABCdefGHIjklMNOpqrsTUVwxyz
TELEGRAM_ALLOWED_CHAT_IDS=123456789
```

> **Security Note**: If `TELEGRAM_ALLOWED_CHAT_IDS` is set, RIN strictly ignores messages from unauthorized Telegram accounts.

## Step 3: Enable the 3D Video-Call Mini App Inside Telegram (Optional)

Telegram Mini Apps require an **HTTPS** URL. For local development on your Mac:

1. Start RIN locally (`make dev`).
2. Expose port `5173` (or your reverse-proxied port) over HTTPS using Cloudflare Tunnel (`cloudflared tunnel --url http://localhost:5173`) or `ngrok http 5173`.
3. Paste the generated HTTPS URL into `.env`:
   ```env
   TELEGRAM_WEBAPP_URL=https://your-tunnel-url.trycloudflare.com
   ```
4. Restart the backend. Now when you send `/call` in Telegram, RIN sends a native **"📹 Open 3D Video Call"** Telegram WebApp button!

## Step 4: Available Telegram Commands

| Command | Action |
|---|---|
| `/start` | Greet, connect chat for proactive alerts, show quick menu |
| `/call` | Launch the interactive 3D Video-Call Mini App (or web link) |
| `/tasks` | View active tickets with priority, deadline & risk badges |
| `/add <task>` | Run LangGraph Critical Audit + Task Breakdown + create ticket |
| `/audit <ticket_id>` | Force devil's advocate critical review on a specific ticket |
| `/breakdown <ticket_id>` | Decompose a ticket into atomic subtasks & schedule reminders |
| `/remind <minutes> <message>` | Schedule a proactive reminder notification |
| `/brief` | Trigger Daily Triage & Strategic Advice briefing |
| `/memory <note>` | Save a personal preference/fact into long-term memory |
| **Voice Note (🎤)** | Speak naturally → RIN transcribes, thinks, and replies with a **natural neural voice note** + interactive buttons! |
