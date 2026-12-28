import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSettings } from '../src/settings.ts';
import { memoryDatabase, addHandoff, addVector } from './fixtures.ts';

test('the data directory: the variable, else below HOME, else none', () => {
  const dataDir = (env: Record<string, string>) => readSettings(env, '/p').dataDir;
  assert.equal(dataDir({ HOME: '/h/u' }), '/h/u/.local/share/seamless');
  assert.equal(dataDir({ HOME: '/h/u', SEAMLESS_DATA_DIR: '' }), '/h/u/.local/share/seamless');
  assert.equal(dataDir({ HOME: '/h/u', SEAMLESS_DATA_DIR: '/data//x/' }), '/data/x');
  assert.equal(dataDir({ HOME: '/h/u', SEAMLESS_DATA_DIR: '~/x' }), '/h/u/x');
  assert.equal(dataDir({ HOME: '/h/u', SEAMLESS_DATA_DIR: 'x' }), '/h/u/x');
  assert.equal(dataDir({ SEAMLESS_DATA_DIR: '/data' }), '/data');
  assert.equal(dataDir({}), undefined);
  assert.equal(dataDir({ HOME: '' }), undefined);
});

test('only "off" switches the memory off and only "0" limits a session', () => {
  for (const value of ['', '0', 'OFF', 'words']) assert.equal(readSettings({ SEAMLESS_MEMORY: value }, '/p').off, false);
  assert.equal(readSettings({ SEAMLESS_MEMORY: 'off' }, '/p').off, true);
  for (const value of ['', '1', 'false']) assert.equal(readSettings({ SEAMLESS_ANCESTORS: value }, '/p').limited, false);
  assert.equal(readSettings({ SEAMLESS_ANCESTORS: '0' }, '/p').limited, true);
});

test('the schema loads, finds words and gives vectors back', () => {
  const db = memoryDatabase();
  const text = 'A payment worker that charges customers.';
  const id = addHandoff(db, { path: '/p/.seamless/handoffs/2026-03-04-pay.md', lists: { subject: [text] } });
  addVector(db, text, [3, 4]);
  const hit = db.prepare('SELECT rowid FROM brief WHERE brief MATCH ?').get('"charge"') as { rowid: number };
  assert.equal(hit.rowid, id);
  const { value } = db.prepare('SELECT value FROM vector').get() as { value: Uint8Array };
  assert.deepEqual([...new Float32Array(value.slice().buffer)].map((x) => x.toFixed(1)), ['0.6', '0.8']);
});
