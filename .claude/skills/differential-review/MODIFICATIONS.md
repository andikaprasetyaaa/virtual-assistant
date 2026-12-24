# Modifications to `differential-review`

- **Upstream:** `trailofbits/skills`, skill `differential-review`, ingested at commit `c8b8821`, retrieved through `andikaprasetyaaa/omni-agent` at commit `4481beb`.
- **License:** CC-BY-SA-4.0; the full text is in `UPSTREAM_LICENSE.txt`. This adapted version is shared under the same license.
- **Attribution:** "Differential Security Review" skill © Trail of Bits, licensed under CC-BY-SA-4.0.

Changes made on 2026-12-22 for this repository:

1. `SKILL.md` frontmatter: removed `allowed-tools`, which pre-approved `Write` and unrestricted `Bash` while a review runs. Here the agent's own tool allowlist and the guard decide what may run.
2. `SKILL.md`: added a "Local adaptation" note. It covers three points:
   - the plugin agent, `audit-context-building` and `issue-writer` are not installed here;
   - the working tree is never checked out to a baseline commit;
   - the report goes to the active run directory, and the verdict is recorded with `mem.py`.
3. `SKILL.md`: replaced the decision-tree line and the "Agents" section that delegated to the uninstalled `differential-review:adversarial-modeler` agent. They now point to `adversarial.md` and to the project's `security-auditor` subagent.
4. Omitted `agents/openai.yaml` (Codex-only metadata) and `assets/trail-of-bits-mark.svg` (logo). No content in `methodology.md`, `adversarial.md`, `patterns.md` or `reporting.md` was changed.
