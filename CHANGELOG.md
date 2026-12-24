# Changelog

## Unreleased

### Added
- Three heads for Rin: Asisten, Developer and ADLC, picked per message (Auto) or by hand in the web app, on
  Telegram and in chat. See `docs/RIN_HEADS.md`.
- Project knowledge in AuraDB: the `embed_projects` CLI stores documents, history and a code map (signatures and
  field names, no code) of the owner's personal repositories, embedded with bge-m3.
- Long memory: older messages are summarised in stretches, other conversations are recapped, memories are ranked
  by relevance, and Rin can dig in her memory with a `recall` action. Each stretch also goes to AuraDB, so an old
  talk is found by its meaning and read back word for word.
- ADLC runs with versioned documents, five gates only the owner can open, and export as `docs/adlc/<slug>/`. A
  second reading lists what is missing in a document before the owner decides.
- Morning brief on Telegram, off by default: `/brief 07:00`.
- Map of the owner's projects, their technologies and documents on `/graph`.
- Web app: head switch, Project tab with ADLC runs and gate buttons, answers with readable code, lists and
  tables, a multi-line text box, and a text box inside the panel on phones.
- Worker tests: `npm run test:worker`.

### Changed
- Developer and ADLC heads use `DEEP_MODEL` (`gemini-3-flash-preview`), with `CHAT_MODEL` as fallback.
- File paths in Rin's answers are checked against the project's real file list.

### Fixed
- Important memories past the first 30 never reached the model.
- Pasted text lost its line breaks in the web chat.
- Code that a model returned outside `reply` was dropped.

### Security
- The owner key now guards everything of the owner's: tasks, reminders, memories, knowledge, chat history, the
  graph, projects and ADLC. Every route except chat, voice, status and unlock answers 401 without it. Until now
  most of them were open to anyone with the address.
- Without the key Rin still chats and looks things up on the web, but she has none of the owner's data and changes
  nothing of it. Such a conversation is stored apart, also in a browser the owner unlocks later. Telegram answers
  only the listed chats, and its webhook needs the secret.
- A link can no longer point the live web app at another server (`?api=`), which could have caught the owner key. The
  page may only connect to its own address.
- The unlock cookie works only for Rin's own page. Locking empties the page at once, also `/graph`. Other open tabs
  keep what they show until they are reloaded.
- Old Worker versions no longer have a public address (`preview_urls` off). They used the same database without
  the lock.
- Rin opens only links the owner wrote or that web search returned, so text on a page cannot make her open an
  address that carries his data. Telegram no longer fetches link previews of her replies.
- On the Mac and Android the server checks which app is in front before Rin types. In a terminal, an editor or an
  agent app she types only the words the owner just said, in a browser or a chat only those or a text he agreed to. Keys
  the server does not know are refused. Messages go only to somebody he named, on a yes from after the draft; calls,
  shortcuts and buttons that install, allow, pay, share or delete wait for his word, and after 12 steps or three keys
  of a keypad on a page she stops and reports. These are rules about words and app names, see `docs/RIN_HEADS.md` for
  what they do not catch.
- ADLC gates open only on the owner's own words or a button tied to the document version. Pasted text, a condition,
  a "setuju" to a change or to another run and an "oke" to an alarm are not taken as approval, and the model cannot
  move, undo, switch or cancel a run the owner did not ask for.
- `embed_projects` skips personal repositories that name a company until they are picked with `--only`, redacts
  text before shortening it, and leaves every literal out of the code map. The company names come from `.env`.

### Upgrade
- Apply D1 migration `0004_heads_memory_adlc.sql` before deploying the Worker. Until then heads are not remembered,
  long conversations are not summarised, and ADLC and the morning brief are off.
- `RIN_ACCESS_KEY` is a required secret now. Enter it once in every browser, also the one inside Telegram.
  For `wrangler dev`, put any value for it in `frontend/.dev.vars`.
- Going back to an older Worker version opens the data again.
- Pull requests no longer get a preview address.
- `?api=` works only with `npm run dev`. A build for another backend needs its address in `frontend/public/_headers`.
- `embed_projects` stops until `PROJECT_WORK_MARKERS` in `.env` lists the companies you work for, or `none`.
- Rows from the time when the API was open count as the owner's own. Review memories, knowledge and tasks once.
- `POST /api/v1/adlc/:code/gate` needs a numeric `version`.
