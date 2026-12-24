# Ship the web app (frontend + Worker) to Cloudflare

1. Check the run: 'python3 scripts/memory/mem.py run status' shows a filled plan and every task done.
2. Verify the exact tree you will ship: 'python3 scripts/memory/gate.py verify --profile full' (add '--manual-ok android' or '--manual-ok desktop' only after doing that area's manual check).
3. Security: for med/high risk, record the auditor verdict with 'mem.py run verdict security --status pass --findings <n> --high 0', then run 'python3 scripts/memory/gate.py security'.
4. Dry run without publishing: 'cd frontend && npm run cf:dry-run'.
5. Commit everything that was verified (with authorization) so HEAD's tree equals the attested tree; any later edit invalidates both attestations, so re-run the gates.
6. Ship through a PR: 'git push origin <branch>' (the guard checks the attestations, then asks the user). A PR only uploads a preview version; merging into main deploys to production through CI.
7. Manual fallback only with the user's approval: 'cd frontend && npm run cf:deploy'. Roll back with 'wrangler rollback' (asks) or by reverting the merge on main.
8. Close out: 'mem.py reflect --outcome success --interventions <n>', then 'mem.py run close --outcome success --summary "<what shipped>"'.

<!-- updated 2026-12-22 -->
