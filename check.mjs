/* Syntax gate: node --check on the server and every frontend module.
 * Cross-platform (no shell globbing) so CI, macOS, Linux and Windows all
 * run the same check.  Run: npm run check                                */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';

const files = [
  'server.js',
  ...readdirSync(path.join('public', 'js'))
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => path.join('public', 'js', f)),
];

let failed = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status === 0) {
    console.log(`  ✓ ${f}`);
  } else {
    failed++;
    console.error(`  ✗ ${f}`);
    process.stderr.write(r.stderr);
  }
}
console.log(failed ? `\n${failed} file(s) failed syntax check` : `\nAll ${files.length} files OK`);
process.exit(failed ? 1 : 0);
