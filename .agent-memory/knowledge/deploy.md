# Knowledge: deploy

<!-- Managed by scripts/memory/mem.py (knowledge add/remove, prune). One verified fact per line. -->

- [K-73ee74] deploy-cloudflare.yml runs 'wrangler deploy' (production) on every push to main and only uploads a preview version (versions upload --preview-alias pr-N) for pull requests, so merging a PR into main is a production deploy. — source: .github/workflows/deploy-cloudflare.yml lines 3-8, 58-73 (verified 2026-12-22)
- [K-3a5160] frontend 'npm run cf:dry-run' is 'npm run build && wrangler deploy --dry-run' and does not publish; 'npm run cf:deploy' publishes to production and needs the ship gate plus user approval. — source: frontend/package.json lines 12-13 (verified 2026-12-22)
