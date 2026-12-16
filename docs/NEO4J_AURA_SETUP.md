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

---

## 5. Useful Cypher Queries in Neo4j Aura Console

Find entities that appear across **multiple AI platforms** (e.g., discussed in both ChatGPT and Claude):

```cypher
MATCH (e:Entity)
WHERE size(e.source_ais) > 1
RETURN e.name, e.entity_type, e.source_ais, e.mention_count
ORDER BY e.mention_count DESC
LIMIT 25;
```

Visualize a project or technology and everything connected to it:

```cypher
MATCH p = (e:Entity {canonical_key: 'neo4j'})-[*1..2]-(n:Entity)
RETURN p
LIMIT 50;
```
