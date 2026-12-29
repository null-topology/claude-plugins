import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const versionIn = (file: string): unknown => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')).version;

test('the package and the manifest of the plugin have the same version', () => {
  assert.match(String(versionIn('package.json')), /^\d+\.\d+\.\d+$/);
  assert.equal(versionIn('.claude-plugin/plugin.json'), versionIn('package.json'));
});
