/**
 * The shared agreement between the secret bridges: src/coexist/*.ts and bin/exit-trap.sh must be
 * byte-identical in 1password-bridge and bitwarden-bridge. The sibling is chosen from this
 * plugin's package.json name; the test is skipped when the sibling is not in this checkout.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SIBLINGS: Readonly<Record<string, string>> = { '1password-bridge': 'bitwarden-bridge', 'bitwarden-bridge': '1password-bridge' };

const name = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { name: string }).name;
const sibling = SIBLINGS[name];

/** The shared files of this plugin, relative to its root. */
function sharedFiles(): string[] {
  const coexist = readdirSync(join(ROOT, 'src', 'coexist'))
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => join('src', 'coexist', f));
  return [...coexist, join('bin', 'exit-trap.sh')];
}

test('the shared files are identical in the sibling bridge', (t) => {
  assert.ok(sibling !== undefined, `no sibling known for ${name}`);
  const other = join(ROOT, '..', sibling);
  if (!existsSync(other)) {
    t.skip('sibling plugin not in this checkout');
    return;
  }
  const files = sharedFiles();
  assert.ok(files.length > 1, 'the shared files are found');
  for (const file of files) {
    const theirs = join(other, file);
    assert.ok(existsSync(theirs), `${sibling} lacks ${file}`);
    assert.ok(readFileSync(join(ROOT, file)).equals(readFileSync(theirs)), `${file} differs in ${sibling}`);
  }
});
