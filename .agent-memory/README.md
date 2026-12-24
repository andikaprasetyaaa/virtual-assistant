# .agent-memory: the Agent OS memory store

This store belongs to the coding agent, not to Rin. Rin's own product data is in `MEMORY.md` and `knowledge/` at the repository root.

The scripts in `scripts/memory/` write everything here. Do not edit these files by hand; use `python3 scripts/memory/mem.py` and `python3 scripts/memory/gate.py`.

| Path | What | In git |
| :-- | :-- | :-- |
| `knowledge/<topic>.md` | Verified facts, one line each, with source and date; deduplicated and pruned | yes |
| `playbooks/<slug>.md` | Procedures that worked | yes |
| `guardrails.json` | Registry of drafted and approved learned guards (written only by `mem.py`) | yes |
| `README.md` | This file | yes |
| `episodes.jsonl` | One record per finished run: summary, plan, actions, tools used, outcome, token and retry cost, reward, tags | no |
| `mistakes.jsonl` | `error_signature`, `root_cause`, `missed_signal`, `corrective_action`, `recurrence_count`, severity | no |
| `reward_log.jsonl` | One evaluation per finished run and per failed gate: `task_success`, `first_pass_verification`, `security_clean` (0 or 1), `human_interventions` and `retry_efficiency` (penalties), `reward` | no |
| `tool_events.jsonl` | Hook log of guard decisions, failures and approvals (redacted) | no |
| `attestations.jsonl` | Signed gate results written by the hook (the agent cannot write it) | no |
| `approvals/` | Bot-mode approval requests and signed grants (the agent cannot write it) | no |
| `runs/<run-id>/` | `run.json`, `plan.md`, `verification.json`, `verification-notes.md`, `security.json`, `security-review.md`, `ship.md`, `reflection.json`, `handoffs.jsonl`, logs | no |
| `views/` | Generated `MEMORY_DIGEST.md` and `REPORT.md` | no |
| `archive/`, `gates/`, `locks/`, `debug/`, `bot/` | Pruned records, last gate results, lock files, debug dumps, bot-runner state | no |

Raw logs stay out of git because they can hold prompts and command lines. They are redacted, but they are still private.

## Commands
- `mem.py recall "<query>"`: search episodes, knowledge, playbooks and mistakes.
- `mem.py report`: mistake review and reward trends; writes `views/REPORT.md`.
- `scripts/memory/memory-prune [--dry-run]` (the same as `mem.py prune`): archive episodes and evaluations past their caps and mistakes not seen for 180 days, drop tool events older than 30 days (a summary is kept), expire stale approvals, deduplicate and cap knowledge at 80 facts per topic, delete old gate logs and debug dumps, rebuild the digest.
- `mem.py run note --lesson "..." --proposal "..."`: add lessons and proposed changes to the run's `reflection.json`.
- `mem.py mistake log ...`: record a mistake. A signature seen 2 or more times, or a HIGH one, gets its rule drafted at once.
- `mem.py mistake dismiss <id> --reason "..."`: take back a false alarm and its draft.
- `mem.py promote [--dry-run]`: draft whatever is still due.
- `mem.py guardrail list`: every learned guard and its state.
- `mem.py guardrail approve <id>`: turn a drafted guard into a hard block. Only the user does this.
