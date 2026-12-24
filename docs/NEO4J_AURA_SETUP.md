<p align="center">
  <img src="assets/rin-banner.gif" alt="Rin, the animated virtual assistant: blinking, talking with lip-sync and reacting to a headpat" width="100%">
</p>

# Neo4j AuraDB Knowledge Graph Setup & Multi-AI Chat Import Guide

RIN can connect to **Neo4j AuraDB (Free Tier)** so that knowledge from all of your previous AI chats (**ChatGPT, Claude, Gemini, DeepSeek, Perplexity, Markdown/Obsidian notes, and generic JSON**) is extracted into unified entities and relationships — automatically linking concepts across AIs.

---

## 1. Create a Free Neo4j AuraDB Instance

1. Go to [https://console.neo4j.io](https://console.neo4j.io) and sign in (Google/GitHub works).
2. Click **Create instance** → select **AuraDB Free** ($0/month).
3. Choose a region near you (e.g., `asia-southeast1` / Singapore) and click **Create**.
4. **Download / copy the generated password** immediately (it is shown only once).
5. Copy your connection URI (format: `neo4j+s://xxxxxxxx.databases.neo4j.io`).

---

## 2. Configure `.env`

In `virtual-assistant/.env` (see `.env.example` for reference), set:

```dotenv
NEO4J_ENABLED=true
NEO4J_URI=neo4j+s://xxxxxxxx.databases.neo4j.io
NEO4J_USERNAME=neo4j
NEO4J_PASSWORD=your-generated-auradb-password
NEO4J_DATABASE=neo4j

# Optional: override extraction/embedding models
GRAPH_EXTRACTION_MODEL=
GRAPH_EMBEDDING_MODEL=gemini-embedding-001
GRAPH_EMBEDDING_DIM=768
```

Verify the connection from `backend/`:

```powershell
.\.venv\Scripts\python.exe -m rin_assistant.interfaces.cli.import_chats --check-connection
```

---

## 3. Export Your Chat History from Other AIs

### ChatGPT
- **ChatGPT Web** → *Settings* → *Data Controls* → *Export data* → download the `.zip` archive (contains `conversations.json`).
- You can pass the `.zip` directly to RIN!

### Claude
- **Claude Web** → *Settings* → *Privacy* → *Export Data* → download the `.zip` archive or `conversations.json`.

### Gemini
- **Google Takeout** ([takeout.google.com](https://takeout.google.com)) → select **My Activity** → *Gemini Apps* (JSON format), OR
- **Google AI Studio** → download prompt/chat `.json` files.

### Markdown / Obsidian / Other AIs
- Any `.md` or `.txt` chat log (with `User:` / `Assistant:` headers or plain notes), or `.json` with `{ "title": ..., "messages": [{"role": "user"|"assistant", "content": ...}] }`.

---

## 4. Import Chats into Neo4j AuraDB

### Option A: CLI (Recommended for Large Exports)

Always test first with `--dry-run` (parses, redacts secrets, and extracts entities without writing to Neo4j):

```powershell
cd backend
.\.venv\Scripts\python.exe -m rin_assistant.interfaces.cli.import_chats "C:\path\to\chatgpt-export.zip" --dry-run --limit 10
```

Run the real import (idempotent — duplicate conversations are automatically skipped via SQLite checkpoints):

```powershell
.\.venv\Scripts\python.exe -m rin_assistant.interfaces.cli.import_chats "C:\path\to\chatgpt-export.zip"
.\.venv\Scripts\python.exe -m rin_assistant.interfaces.cli.import_chats "C:\path\to\claude-export.zip"
.\.venv\Scripts\python.exe -m rin_assistant.interfaces.cli.import_chats "C:\path\to\gemini-takeout.json" --source gemini
```

Useful flags:
- `--source auto|chatgpt|claude|gemini|deepseek|perplexity|markdown|generic_json`
- `--limit 50` (process in batches)
- `--force` (re-extract conversations even if already recorded in SQLite checkpoints)

### Option B: REST API Upload

Start the backend (`uvicorn`), then upload any `.zip`, `.json`, `.md`, or `.txt` export:

- `GET /api/v1/graph/status` — check Neo4j Aura connection & node/relation counts
- `POST /api/v1/graph/import` — multipart form upload (`file`, `source=auto`, `dry_run=false`, `force=false`, `max_conversations`)
- `GET /api/v1/graph/search?q=neo4j` — hybrid vector + fulltext + 1-hop graph search
- `GET /api/v1/graph/entity/Neo4j?hops=2` — explore 2-hop neighborhood around an entity
- `GET /api/v1/graph/subgraph?limit=80` — fetch nodes & edges for visualization
- `GET /api/v1/graph/imports` — inspect SQLite import checkpoints

### Project knowledge

Rin's developer and ADLC heads ([RIN_HEADS.md](RIN_HEADS.md)) know your own projects. A CLI on your Mac
reads your git repositories and writes them to AuraDB with the same bge-m3 vectors:

```bash
cd backend
.venv/bin/python -m rin_assistant.interfaces.cli.embed_projects --list                      # what it found, and what it leaves out
.venv/bin/python -m rin_assistant.interfaces.cli.embed_projects --dry-run --dump /tmp/dump  # the exact text, without uploading anything
.venv/bin/python -m rin_assistant.interfaces.cli.embed_projects                             # personal projects; only changed text is embedded
.venv/bin/python -m rin_assistant.interfaces.cli.embed_projects --only virtual-assisten     # one project; repeat --only for more
.venv/bin/python -m rin_assistant.interfaces.cli.embed_projects --search "aturan diskon" --project kasir
.venv/bin/python -m rin_assistant.interfaces.cli.embed_projects --forget kasir              # or --forget-all
```

```text
(:CodeProject)-[:HAS_DOC]->(:Conversation:ProjectDoc)-[:HAS_CHUNK]->(:Chunk:ProjectChunk)
(:CodeProject)-[:USES]->(:Tech)      (:ProjectDoc)-[:SIMILAR_TO]->(:Conversation)
```

- **Read:** git-tracked documents, manifests, commit messages (subject and first paragraph), the list of file
  paths, and a *code map*: per source file its first doc sentence, function signatures, type fields and key names.
- **Never read into it:** function bodies, default values, literals, untracked files, anything named like a
  secret. Text also passes the secret sanitizer, before it is shortened.
- **Company projects** (`--scope work`) are listed but not uploaded unless you ask for that scope. A project
  counts as one when an organization hosts it, or when its name, remote, manifests or documents name a company from
  `PROJECT_WORK_MARKERS`. Set that in `.env` first, for example `PROJECT_WORK_MARKERS=PT Contoh,Toko Contoh`, or `none`:
  without it the command stops, because it could not tell company material apart.
- **Personal projects that name the company in code or commits** are skipped with a note that says where. If you
  want Rin to know one, name it with `--only`. A project that is already stored stays until you `--forget` it.
- It is a snapshot. Run the command again after a stretch of work; Rin mentions the sync date.
- `/api/v1/graph/*` returns none of it, only `/api/v1/projects` does. Both need the owner key.

---

## 5. Semantic Memory: Embed Chats Locally (no Gemini, no cloud API)

The importer above sends each chat to Gemini to extract entities. The **semantic memory** path
needs no cloud model at all: every chat is split into passages (~2,000 characters, each message
capped at 1,500 so pasted datasets don't flood the index), embedded on your Mac's GPU with
[BAAI/bge-m3](https://huggingface.co/BAAI/bge-m3) (multilingual, 1024-dim), and stored in AuraDB as
`(:Conversation)-[:HAS_CHUNK]->(:Chunk {text, embedding})` with the vector index `rin_chunk_embedding`.

```bash
cd backend
uv pip install -e '.[embed]'                       # sentence-transformers + torch (once)
.venv/bin/python -m rin_assistant.interfaces.cli.embed_knowledge --dry-run   # parse + chunk only
.venv/bin/python -m rin_assistant.interfaces.cli.embed_knowledge             # all of data/knowledge
.venv/bin/python -m rin_assistant.interfaces.cli.embed_knowledge --search "evaluasi ROUGE skripsi"
.venv/bin/python -m rin_assistant.interfaces.cli.embed_knowledge --stats
```

It reads ChatGPT exports (`conversations-*.json` and the `conversation_summaries.json` memory),
Claude exports, and Google Takeout **My Activity → Gemini Apps** (`MyActivity.html` /
`AktivitasSaya.html`, any account language). Other Takeout activity (YouTube, Chrome, Maps, Search…)
is ignored. Secrets are redacted before embedding. Re-runs only embed new or changed chats.

### Links between chats (`SIMILAR_TO`)

Each embedded chat also gets one vector of its own, the mean of its chunk vectors
(`Conversation.embedding`, index `rin_conversation_embedding`). After every run that embedded
something, chats are linked to their 5 nearest chats whose cosine similarity is at least 0.85:
`(:Conversation)-[:SIMILAR_TO {similarity}]->(:Conversation)`. Links are rebuilt from scratch each
time, so they never go stale, and they cross AIs: a ChatGPT chat and a Gemini chat about the same
thing end up next to each other. Chats with nothing that close (small talk, one-off questions) stay
unlinked.

```bash
.venv/bin/python -m rin_assistant.interfaces.cli.embed_knowledge --link                        # relink only
.venv/bin/python -m rin_assistant.interfaces.cli.embed_knowledge --link --min-similarity 0.8   # looser
```

`KNOWLEDGE_LINK_MIN_SIMILARITY` and `KNOWLEDGE_LINK_TOP_K` set the defaults; `--no-link` skips the
step after embedding. Links that touch a note Rin saved (below) use `KNOWLEDGE_NOTE_LINK_MIN_SIMILARITY`
(0.70): a short note never gets as close to a whole chat's mean vector as two chats on one topic do. `similarity` is the plain cosine. Neo4j's own vector index score is
`(1 + cosine) / 2`, so 0.85 here is 0.925 there.

### Online (Cloudflare Worker)

The Worker embeds questions with the same model on Workers AI (`@cf/baai/bge-m3`), so its query
vectors match the stored ones. Past chats are private, so they are **owner-only**:

```bash
cd frontend
npx wrangler secret put RIN_ACCESS_KEY    # a long random key, e.g. `openssl rand -base64 32`
npx wrangler secret put NEO4J_URI         # plus NEO4J_USERNAME, NEO4J_PASSWORD, NEO4J_DATABASE
```

- Web: enter the key once on the card in Workspace; the Worker keeps it in an HttpOnly cookie.
  Rin then uses relevant past chats as context in web chat, and in voice calls (Gemini Live) she gets
  a `search_past_chats` tool she calls when you bring up something from before. Each call also starts
  with the last 20 messages of the session, so it carries on from the previous chat or call.
- Without the key, Rin says the archive is locked instead of guessing.
- **What you tell Rin to remember or learn goes into the archive too.** `remember` / `remember_fact`
  (short personal facts) and `save_knowledge` (explanations, how-tos, project notes, pasted text) are
  stored in D1 as before, and for the owner they are also written to AuraDB as
  `(:Conversation:Note {source_ai: 'rin', data_kind: 'memory'|'knowledge'})` with embedded chunks,
  linked `SIMILAR_TO` to related chats right away. Cockpit edits and deletes of memories and knowledge
  docs follow them there. Without the key none of this happens; only that visitor's own conversation is stored, apart from yours.

```cypher
MATCH p = (n:Note)-[:SIMILAR_TO]-(:Conversation) RETURN p;
```
- Telegram: only chats listed in `TELEGRAM_CHAT_IDS` get past-chat context.
- API: `GET /api/v1/memory/search?q=...` with header `X-Rin-Key: <key>`; `GET /api/v1/memory/status`.

The same key guards everything else of yours in the Worker: without it only a chat with a Rin who knows nothing
about you is left ([RIN_HEADS.md](RIN_HEADS.md#the-lock)).

### Self-learning (nightly reflection)

Rin also learns from her conversations with you without being told to. Every night at 03:17 WITA
(cron `17 19 * * *`, `worker/reflection.ts`), and whenever you press **Belajar sekarang** in Cockpit →
Brain → Chat AI, she re-reads the owner's sessions from where the last run stopped (web chat, voice
calls and the allow-listed Telegram chat; never guests' sessions) and saves:

| What | Where | Example |
| --- | --- | --- |
| Facts about you | D1 memory (preference, habit, goal, …), mirrored to AuraDB | "Dika memakai dataset Liputan6 …" |
| Lessons: your corrections | D1 memory, category `lesson`, importance 5; every chat and call prompt tells Rin to follow them | "Kalau Dika tanya hal teknis, jawab maksimal 3 kalimat dulu" |
| Knowledge worth keeping | D1 knowledge doc tagged `auto-belajar`, mirrored to AuraDB | project details, how-tos |
| A stretch of a long conversation, as soon as it leaves the prompt | AuraDB note `rin:talk-<session>-<time>`, linked `SIMILAR_TO`; the messages stay in D1 | "Obrolan 2026-12-20: memilih SQLite untuk kasir …" |
| A summary of the conversation | AuraDB journal note `rin:journal-<session>-<time>`, linked `SIMILAR_TO` | "Obrolan dengan Rin 2026-12-17: …" |

- Brain: `REFLECTION_PROVIDER` (`deepseek` by default, Gemini as fallback; `gemini` flips it).
- Repeats are filtered three ways: the brain sees what is already stored; new memories are compared by
  meaning (bge-m3: ≥ 0.92 dropped, 0.80–0.92 judged by the brain, since rewordings and different rules
  both score about 0.90); new knowledge is dropped when 65%+ of its words are in a stored doc.
- Messages newer than 20 minutes wait for the next run, so a conversation is not cut mid-way. If a brain
  call fails, that stretch is retried next time.
- Each run sends AuraDB one query, which keeps the Free instance from pausing after 3 idle days.
- Runs are logged in D1 `reflection_runs`; the latest shows in Cockpit (owner only) and in
  `GET /api/v1/memory/status` as `last_reflection`. Run one by hand with
  `POST /api/v1/memory/reflect` (header `X-Rin-Key`).

```cypher
MATCH (j:Note {data_kind: 'journal'}) RETURN j.title, j.summary ORDER BY j.started_at DESC LIMIT 10;
```

Migration `worker/migrations/0003_reflection.sql` must be applied once (CI does not run migrations):
`npx wrangler d1 migrations apply rin-db --remote`.

## 6. Useful Cypher Queries in Neo4j Aura Console

Find entities that appear across **multiple AI platforms** (e.g., discussed in both ChatGPT and Claude):

```cypher
MATCH (e:Entity)
WHERE size(e.source_ais) > 1
RETURN e.name, e.entity_type, e.source_ais, e.mention_count
ORDER BY e.mention_count DESC
LIMIT 25;
```

Largest embedded chats and their passages:

```cypher
MATCH (c:Conversation) WHERE c.chunk_count > 0
RETURN c.source_ai, c.title, c.chunk_count, c.started_at
ORDER BY c.chunk_count DESC LIMIT 20;
```

Related chats, across AIs (`SIMILAR_TO`):

```cypher
MATCH p = (:Conversation)-[:SIMILAR_TO]-(:Conversation)
RETURN p;
```

Everything close to one chat, two steps out:

```cypher
MATCH p = (c:Conversation)-[:SIMILAR_TO*1..2]-(:Conversation)
WHERE c.title CONTAINS 'Tugas Akhir'
RETURN p LIMIT 200;
```

Visualize a project or technology and everything connected to it:

```cypher
MATCH p = (e:Entity {canonical_key: 'neo4j'})-[*1..2]-(n:Entity)
RETURN p
LIMIT 50;
```
