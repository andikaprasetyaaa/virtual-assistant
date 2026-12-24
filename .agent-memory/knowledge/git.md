# Knowledge: git

<!-- Managed by scripts/memory/mem.py (knowledge add/remove, prune). One verified fact per line. -->

- [K-6aead9] 'git add -A -- . :(exclude)<path>' exits 1 with 'The following paths are ignored' when <path> is git-ignored; drop such paths from a throwaway index with 'git rm --cached' instead. — source: reproduced with GIT_INDEX_FILE copy of .git/index, 2026-12-22 (add exit=1 for .wrangler) (verified 2026-12-22)
