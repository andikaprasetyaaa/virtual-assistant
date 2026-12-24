# Rin's Heads, Long Memory and ADLC

Rin is one assistant with three ways of working. All of this runs in the Cloudflare Worker
(`frontend/worker/`) and is shared by the web app, Telegram and voice calls.

| Head | For | Model |
| --- | --- | --- |
| **Asisten** | tasks, reminders, web research, writing | `CHAT_MODEL` |
| **Developer** | pair programming with your own projects as context | `DEEP_MODEL` |
| **ADLC** | one idea from brief to release, with your approval at every gate | `DEEP_MODEL` |

**Auto** (the default) picks a head per message with plain rules, not a model call (`heads.ts`).

## Switching

| Where | How |
| --- | --- |
| Web | the button next to the microphone, which also sets the project in focus; Workspace → **Project** shows projects and ADLC runs |
| Telegram | `/dev`, `/adlc`, `/asisten`, `/auto`, `/project <name>`, `/project off` |
| Any chat | "mode developer", "balik ke asisten" |

The choice is kept per conversation. Everything of yours needs the owner key, see [The lock](#the-lock).

## Memory that does not run out

A turn used to see only the last 30 messages of one conversation. Now it gets (`context.ts`, `archive.ts`):

1. the newest messages word for word;
2. summaries of everything older, made once per stretch by the every-minute cron, never a summary of a summary;
3. older messages that share words with the question;
4. a short recap of your other conversations, so the phone knows what the web chat was about;
5. all long-term memories ranked by relevance, not just the first 30;
6. a `recall` action: when the answer is not there, Rin digs in conversations, notes, past AI chats or project
   documents herself, up to three rounds.

Every summarised stretch also goes to AuraDB as a note (`rin:talk-…`, linked to related chats). So a talk from weeks
ago is found by what it was about, not only by its exact words, and Rin then reads the original messages of that
stretch from D1. With AuraDB asleep the search falls back to words, and the notes are written later.

## Developer head

It gets the project card, the list of files that really exist, the relevant part of the code map and the closest
document passages. Paths in an answer are compared with the real file list; unknown ones are pointed out
("Belum ada di repo …"). Rin cannot run code or change files, so check example code with your compiler and tests.

`DEEP_MODEL` is `gemini-3-flash-preview`. **A free Google API key gets 20 requests a day on it**; after that Rin
answers with `CHAT_MODEL`, which is faster but makes more mistakes in code. Billing on the key lifts the limit.

## ADLC head

`brief → riset → spec [G1] → desain [G2] → build → review [G4] → test [G3] → rilis [G5] → retro`

The fast track skips riset and desain. Documents are stored with versions in D1.

- Only you open a gate, with the button or with words ("setuju G1"). The server reads your message itself; the
  model cannot approve, skip a phase, undo a gate or cancel a run unless your own message asks for it.
- "Setuju" has to be the point of the message: "setuju kalau ...", "belum setuju", "setuju G1 direvisi" and "setuju
  soal warnanya" keep the gate closed, and text you paste or quote never counts. On a call only a clear "setuju"
  does. When the server does not understand what stands with "setuju", it is no approval: then Rin asks again.
- What stands next to it counts too. "Setuju, tes dulu", "setuju, kirim ke Budi" and "setuju G1, masih ragu" open
  nothing. "Setuju G1, lanjut G2" approves G1 only; "setuju G1 dan G2" approves both, G2 before you have seen its document.
- "Mulai ADLC kasir, G1 sudah aku setujui" approves G1 for the new run. When a run was already waiting and you talk about
  another one in the same message, nothing opens for it unless you name its code.
- These are rules about words, so they can misread you. The line with ✅ shows every gate that opened; the button never
  misreads, and a gate can be opened again.
- A plain "oke" counts only when it is the whole message and Rin has just asked; "oke, aku review dulu ya" is no
  approval. An alarm, a slash command or a button in between means that you have to name the gate.
- A button approves the document version it was shown with. If Rin has saved a newer one since, read that first.
- With two runs waiting for the same gate, Rin asks which one: "setuju G1 ADLC-002".
- A run continues on any device; name its code (`ADLC-003`) to switch to it.
- **A second reader** goes through a document right after Rin saves it for a gate and lists what is missing or
  contradicts an earlier document. You see the list above the document and under her reply. It never opens or blocks a
  gate. On Telegram it is often skipped, because a turn there has only 25 seconds.
- **Build happens outside Rin.** She writes the build plan with a hand-off prompt for Claude Code or Hermes; say
  so when it is built, and she moves on to review.
- **Unduh .zip** exports the run as `docs/adlc/<slug>/`, the layout your repositories already use.

## Morning brief

Off until you switch it on: `/brief 07:00` on Telegram, or tell Rin "tiap pagi jam 7 kirim rangkuman". Once a day she
sends your top tasks, what needs attention, today's alarms, gates that wait for you and what she learned the day before.
It is put together from D1 without a model. `/brief` shows it now, `/brief off` stops it.

## Project map

Workspace → Project → **Lihat petanya** (`/graph?show=projects`) draws your projects with their technologies and
documents. Projects that share a technology hang together.

## The lock

Everything of yours sits behind the owner key, the Worker secret `RIN_ACCESS_KEY`. `index.ts` has a short list of open
routes; every other route answers 401 before any handler runs, so a new route is locked until someone lists it.

| Without the key | |
| --- | --- |
| Chat and calls | a Rin who talks and looks things up on the web. She has none of your data and changes nothing of it. The conversation itself is stored, apart from yours |
| Own chat history | only that visitor's own conversation. Without the key every conversation id leads to a separate guest copy (`sessions.ts`), so what was said in a browser before you unlocked it stays out of yours |
| Status | health, list of skills and voices, whether the archive is set up |
| Tasks, reminders, memories, knowledge, graph, projects, ADLC, your conversations | 401 |

Where you enter it:

- **Browser:** once, on the card that Workspace shows. The Worker keeps it in an HttpOnly cookie. This also counts for
  the browser inside Telegram, for example after "Angkat Call". The cookie works only for Rin's own page, not for other
  pages on the same site. Telegram Web does not pass the cookie on, so open Rin in
  a tab of its own there.
- **Mac and Android app:** in the settings, as before.
- **Telegram:** nothing to enter. Rin answers only chats in `TELEGRAM_CHAT_IDS`, and an empty list means nobody.

Generate the key with `openssl rand -base64 32`; nothing limits the number of guesses, so a short one is not safe. To
replace it, run `npx wrangler secret put RIN_ACCESS_KEY` and unlock every device again.

`preview_urls` stays off in `wrangler.jsonc`. With it on, every old version keeps a public address on the production
database, and versions from before the lock would still hand everything out.

**Still possible without the key:** anyone can chat and call, which uses your free AI quota.

Other rules:

| Rule | Why |
| --- | --- |
| Rin opens only links you wrote yourself or that her web search returned (`links.ts`) | a web page cannot make her send your archive to its own address |
| On your Mac or phone she also opens addresses made of your own words and a few ordinary ones ("search", "maps"), on a site you named or a well-known one, such as a YouTube search. Texts and drafts she writes there hold no other address, and no "@name" you did not say | the same, for `open_url`, typed text, drafts and shortcuts |
| Before she types, the server asks the device what is in front (`device.ts`). In notes, documents and mail she writes freely. In a browser, a spreadsheet, a calendar or a chat app she types only your words, without unusual signs and in one go not more often than you said them, or a text she has read to you and you agreed to. A free chat message goes through a draft that is checked as a whole. In any other app (Terminal, an editor, an agent app, Spotlight) only the exact words you just said, Enter only when you ask for it, and other keys only when you name them. Keys the server does not know are refused | the page sees what is typed into it, and a terminal runs it |
| A chat message goes only to somebody you named, and only when you say "kirim", or just "ya" to her question, in a turn after the draft and after she has said "ke <name>". An e-mail needs the same yes, and she has to say every address you did not give yourself. More text needs a new yes. Calls, shortcuts and buttons that install, allow, pay, share or delete wait for your word as well. After 12 steps on a page (clicks, texts, addresses), three keys of a keypad or many other keys in a row she stops and tells you where she is | a yes from before the draft, or to something else, is not a yes to it |
| The text of an alarm is not counted as something you said | a page could have made her write that reminder |
| The page connects only to its own address (`connect-src` in `public/_headers`), and `?api=` works only with `npm run dev` | a link cannot send your key to somebody else's server |
| A message may have 100,000 characters, or 20,000 without the key | a flood would use up the free quota |

**Device calls** are guarded by rules about words, labels and app names, not by a wall. What they do not catch:

- a button without a label or with an unusual one, and everyday buttons such as "Simpan", "Keluar" or "Unsubscribe";
- an app with its own send shortcut, a form that sends on a plain Enter, a terminal inside a web page;
- in Mail: a recipient that is only a name, an address typed in pieces or out of order, and what the text says. Read it
  before you say "kirim";
- a page that watches which buttons she clicks. One that offers her an alphabet in words ("Mike", "Alfa") can get up to
  12 letters before she stops, so say "stop" when she clicks around for no reason.

The rules were tested with a stand-in for the device, not on every app. Keep an eye on the screen when she works there.

**What leaves your account:** Gemini answers first. When it fails, and for the nightly learning, the conversation goes
to the DeepSeek endpoint in `DEEPSEEK_BASE_URL`, including the project passages and ADLC documents of that turn. Remove
the secret `DEEPSEEK_API_KEY` if you do not want that; Rin then has no brain left when Gemini is down.

## API (owner key: `X-Rin-Key` header or the unlock cookie)

| Route | What |
| --- | --- |
| `GET/PUT /api/v1/heads` | head, project and run of a conversation |
| `GET /api/v1/projects`, `/projects/search?q=`, `/projects/graph`, `/projects/:slug` | project knowledge |
| `GET /api/v1/adlc`, `/adlc/:code`, `/adlc/:code/export` | runs, documents, zip |
| `POST /api/v1/adlc/:code/gate`, `/reopen`, `/cancel` | your decisions; `gate` needs the document `version` you read |

## Rollout

CI does not run migrations, so apply this one **before** the new Worker goes live:

```bash
cd frontend && npx wrangler d1 migrations apply rin-db --remote    # 0004_heads_memory_adlc.sql
```

It only adds tables. Until it has run, chat still answers, but heads are not remembered, conversations are not
summarised, and ADLC and the morning brief do not work.

**Rolling back opens your data again.** Versions from before the lock run fine with the extra tables, but they show
tasks, memories, knowledge and chat history to anyone. Fix forward instead. CI deploys `main`, so merge this work before
anything else goes there.

Rows from the time when the API was open count as yours, also when a stranger wrote them. Look once through the
memories, knowledge notes and tasks, and delete what you do not know.

## Local development

`wrangler dev` needs `RIN_ACCESS_KEY=<any text>` in `frontend/.dev.vars`. Without it everything stays locked, also for
you.

Tests: `cd frontend && npm run test:worker` (real migrations on an in-memory SQLite, no network).
