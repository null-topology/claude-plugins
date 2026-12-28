/**
 * A process that writes handoffs and stores each as the hook does: open, store, close.
 *
 * Usage: writer.ts <home> <name> <count>; count 0 rewrites the same few files until it is killed,
 * and says so on stdout once the first is stored. Otherwise prints how many of its files were stored.
 */

import { writeSync } from 'node:fs';
import { join } from 'node:path';
import { openStore } from '../../src/store/store.ts';
import { storeFile } from '../../src/store/sync.ts';
import { put, settingsIn } from './support.ts';

const [home, name, count] = process.argv.slice(2) as [string, string, string];
const settings = settingsIn(home);
let stored = 0;

for (let i = 0; count === '0' || i < Number(count); i++) {
  const number = count === '0' ? i % 5 : i;
  const path = join(settings.start, '.seamless/handoffs', `2026-03-04-${name}-${number}.md`);
  put(
    path,
    `---\ntask: ${name}-${number}\nstatus: active\nneed:\n  - The ${name} worker loses charge ${i}.\n---\n# ${name} ${i}\n\n${'Some more text. '.repeat(200)}\n`,
  );
  const opened = openStore(settings);
  if (opened.state !== 'open') continue;
  if (storeFile(opened.db, path)?.changed) stored++;
  opened.db.close();
  if (count === '0' && stored === 1) writeSync(1, 'at work');
}
process.stdout.write(String(stored));
