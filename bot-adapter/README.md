# bot-adapter: run the Agent OS from a chat bot

`run_agent.sh` runs Claude Code headless (`claude -p --output-format json`) for a chat runtime such as Open Bot. It keeps one Claude Code conversation per chat and tier and applies that tier's tools, permissions, sandbox and limits. It also redacts secrets from replies, and it pauses risky steps until a person approves them in the chat. The project hooks in `.claude/settings.json` still guard every tool call.

## Quick start
```sh
bot-adapter/run_agent.sh doctor                     # must pass; run again after any change to settings, manifest or agent-os.json
bot-adapter/run_agent.sh run --session test:1 --tier read-only "Summarize the last 3 commits"
bot-adapter/run_agent.sh approvals --session test:1
```
The claude binary comes from `AGENT_OS_CLAUDE_BIN`, then `PATH`, then the newest VS Code extension build. Claude Code must be signed in on the host: either an existing `claude` login, or `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY` in the bot's environment.

## Connect a chat runtime
- **Process (recommended):** for each message, start `bot-adapter/run_agent.sh run --json-stdin` in the repository root. Write one request object to stdin (`schemas/request.schema.json`) and read one response object from stdout (`schemas/response.schema.json`).
- **Webhook:** set `AGENT_OS_WEBHOOK_TOKEN` (32+ random characters) in the bot host's environment, then run `bot-adapter/run_agent.sh serve --port 8787`. It listens on 127.0.0.1 only and offers `POST /run /approve /deny /reset` and `GET /health /approvals`, each with `Authorization: Bearer <token>`.
- `openbot.config.example.json` shows the wiring: session keys, tier per chat and per user (the lower one wins), who may approve, chat commands and rendering. Copy it to `openbot.config.json`, which git ignores.
- Optionally, set `AGENT_OS_MAX_TIER` in the bot's environment to cap every request (for example `dev-safe`).

## Tiers
| Tier | Can do | Cannot do | Default caps |
| :-- | :-- | :-- | :-- |
| `read-only` | Read, Grep, Glob, and these shell commands: `git status/diff/log/show`, `ls`, `mem.py recall`, gate status | Edit, web, other shell commands | 15 turns · $0.75 · 300 s |
| `dev-safe` | Edit inside the repository; any shell command inside Claude Code's sandbox (no network, writes only in the repository) | Commit, push, deploy, install, web access. Steps the guard would ask about are refused. | 40 turns · $3 · 1200 s |
| `approval-required` | Everything dev-safe can do, plus commits. Steps the guard would ask about pause for approval. The sandbox allows the npm and PyPI registries, and `git push` runs outside it once approved. | Hard-denied actions (force-push, secret reads, `rm -rf` of the repository, and so on): these are never offered for approval | 60 turns · $5 · 1800 s |

Every tier:
- Has an explicit tool allowlist (`tools` in `bot-manifest.json`): `Read, Grep, Glob, Bash` for `read-only`; the other two add `Edit, Write, NotebookEdit, Skill, Agent`.
- Turns off claude.ai connectors and auto-memory.
- Loads only the project settings plus the tier overlay (`--setting-sources project`, and `--settings` with the content of `tiers/<tier>.settings.json`).
- Runs every shell command in the sandbox. The runner adds write blocks for the protected surfaces of `CLAUDE.md`, the signed records and its own state, so no shell command or script can switch the guard off. Those files change only through the Edit or Write tool, which needs an approval.
- Runs with `--permission-prompts none`, so nothing waits for a prompt.

`dev-safe` and `approval-required` allow `Bash` as a whole, because nobody can answer a prompt: without that rule Claude Code refuses ordinary shell loops and variables. The guard hook still checks each command first.

Caps per chat and per day are in `bot-manifest.json`.

## Role agents
Add `"agent": "orchestrator"` to the request (or `--agent orchestrator`) to run one of the seven role agents instead of the plain session. `dev-safe` enables `planner`, `builder` and `verifier`; `approval-required` enables all seven; `read-only` enables none. The chat keeps the agent for its later messages in that tier until `/reset`.

A role agent ends with a JSON handoff. The runner checks it, stores it in the run (`handoffs.jsonl`), removes it from `text` and returns it as `handoff`. When `handoff.status` is `needs_input`, the question is in `text`; send the user's answer as the next message.

## Approval flow (pause and request confirmation)
1. In `approval-required`, a step that would ask a person, such as `git push` after both gates passed, is denied with `PAUSED_FOR_APPROVAL A-1b2c3d`. The agent stops, and the response has `status: needs_approval`, the `approvals` list and a ready-made `escalation.message`.
2. Someone allowed to approve answers `/approve A-1b2c3d` (or `/deny A-1b2c3d reason`). The runtime calls `run_agent.sh approve A-1b2c3d --session <chat> --approver <user>`.
3. The runner signs a grant that matches that exact action, in that chat only, for 30 minutes. It then resumes the conversation, and the hook lets the step run **once**.

The agent cannot approve its own requests: the guard denies `runner.py approve|deny|unlock` inside Claude Code. An approval id from another chat is rejected.

## Responses
`status` is one of:
- `ok`
- `needs_approval`
- `approved`, `denied` (for `--no-resume`)
- `busy` (this chat already has a run in progress)
- `error`, `timeout`, `budget_exceeded`, `max_turns`
- `invalid` (bad request)

Exit codes are 0, 1 and 2 (see `bot-manifest.json`). Show `text` in the chat, and also `escalation.message` whenever `escalation` is set.

Each response also reports:
- `blocked`: what the guard stopped;
- `permission_denials`;
- `cost_usd`, `turns`;
- `hooks_verified`;
- `handoff` (role agents only).

## Safety checks
- **Settings preflight:** in `-p` mode Claude Code silently ignores a settings file that fails validation. So `run` refuses to start unless `doctor` (which runs `claude doctor` on the project settings and on each tier overlay) has validated the exact current files, `.claude/agent-os.json` included.
- **Hook proof:** every run passes a nonce that the hook records. If a run used tools but its hooks never fired, the runner locks itself (`.agent-memory/bot/LOCKDOWN.json`) and refuses further runs until a person runs `doctor` and then `unlock --by <name>`.
- **Minimal environment:** the child process gets an allowlist of variables (`PATH`, `HOME`, locale, proxy, Claude auth and the Agent OS paths). Add others with `AGENT_OS_PASS_ENV=NAME1,NAME2`; names containing `TOKEN` are never passed this way.
- **Logs:** `.agent-memory/bot/runs.jsonl` holds one line per run (status, cost, turns, approvals, and a hash of the message, not its text). The session map is in `.agent-memory/bot/sessions.json`. Claude Code keeps the conversation transcripts in `~/.claude/projects/`. `reset --session <chat>` forgets a chat's conversations and cancels its open approvals.

## Limits (read before exposing the bot to others)
- The guard is pattern-based. The sandbox (macOS Seatbelt, Linux bubblewrap) is the containment layer for shell commands in the bot tiers, and `failIfUnavailable` makes runs fail rather than run unsandboxed. The file tools (Read, Edit) run outside the sandbox and are confined by permissions and the hook.
- Approvals and attestations are signed with a key in `~/.config/agent-os/`. That protects against an agent that only has tool access, not against someone with a shell as the same OS user. Run a public bot under its own OS user or in a container.
- Tested with real runs on macOS (Claude Code 2.1.354): in `approval-required`, all seven role agents took one small task through every phase, up to a local commit; in `dev-safe`, the sandbox kept the guard, its settings and records, `.git/config` and the home folder read-only and the network closed.
- Not tested with a real run: an approved `git push` (`excludedCommands: ["git push *"]`), the package registries in the network allowlist, and Linux. Check them on your host before you rely on the bot to ship.
- Shell commands can read `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` when the bot's environment holds one. An existing `claude` login avoids that.

## Commands
`run`, `approve`, `deny`, `approvals [--session]`, `sessions`, `reset --session`, `doctor [--selftest]`, `unlock --by`, `serve [--port]`. Each one explains its options with `--help`, for example `bot-adapter/run_agent.sh run --help`.
