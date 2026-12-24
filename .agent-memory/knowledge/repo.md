# Knowledge: repo

<!-- Managed by scripts/memory/mem.py (knowledge add/remove, prune). One verified fact per line. -->

- [K-e6ecf4] The repo-root .wrangler/ directory is untracked and was not covered by .gitignore (only frontend/.wrangler/ was); it is wrangler local state and must never be committed. — source: git check-ignore -v .wrangler/ (no match, 2026-12-22); git status (verified 2026-12-22)
