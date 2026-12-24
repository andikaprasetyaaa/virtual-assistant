/**
 * Runs the Worker tests: `npm run test:worker` (extra arguments go to `node --test`).
 *
 * worker/ is bundled with esbuild, as Wrangler does, and every *.test.mjs file here runs on Node's
 * own test runner. D1 is a real SQLite with the real migrations; the AI models, AuraDB and Telegram
 * are stand-ins (support.mjs), so nothing leaves this machine and no key is needed.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const bundle = join(here, '../../node_modules/.cache/rin-worker-tests/worker.mjs');

await build({
  entryPoints: [join(here, 'entry.ts')],
  outfile: bundle,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  sourcemap: 'inline',
  // As in the built web app: not a development build, no backend of its own.
  define: { 'import.meta.env': '{}' },
  logLevel: 'warning',
});

const args = process.argv.slice(2);
const files = args.some((a) => a.endsWith('.mjs')) ? [] : readdirSync(here).filter((f) => f.endsWith('.test.mjs')).map((f) => join(here, f));
const { status } = spawnSync(process.execPath, ['--enable-source-maps', '--test', ...args, ...files], {
  stdio: 'inherit',
  env: { ...process.env, RIN_WORKER_BUNDLE: bundle },
});
process.exit(status ?? 1);
