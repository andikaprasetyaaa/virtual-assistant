# Learned guardrails

Rules drafted from repeated or high-severity mistakes by `python3 scripts/memory/mem.py promote`.
Every session reads them as guidance. A deterministic block listed here stays advisory until the
user activates it with `python3 scripts/memory/mem.py guardrail approve <id>`.

<!-- agent-os:learned:start -->
### LG-7968f9 · agent-os:guard:tmp-exemption-before-repo-rules (severity high, seen 1x)
- **Do:** repository and home rules now run before the temp exemption; selftest checks a repository under a temp dir; stage-test the Agent OS in a scratch clone before enabling it
- **Why:** guard_rules._delete_risk exempted temp-dir paths before checking repository paths, so in a clone under /tmp (bot workspace, scratchpad) 'rm -rf .', 'rm -rf .git' and project deletes passed
- **Watch for:** the fixtures only ran with the repository outside temp dirs; the ordering assumption was never tested

### LG-597a99 · agent-os:gate:pass-without-checks (severity high, seen 1x)
- **Do:** nothing changed gives exit 2 and no result, a narrowed run is partial and never signed as pass, --base is gone; self-test and simulation cover all three
- **Why:** gate.py verify signed a pass when nothing had changed, and --area or --base could leave out changed areas
- **Watch for:** the gate tests only covered affected areas; a real pipeline run asked for a baseline and got a signed pass
<!-- agent-os:learned:end -->
