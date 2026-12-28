import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { pbkdf2, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { MODEL_ID } from '../../src/contract.ts';
import { download, modelReady, type ModelFile } from '../../src/model/files.ts';
import type { Settings } from '../../src/settings.ts';
import type { DatabaseSync } from '../../src/store/sqlite.ts';
import { openStore } from '../../src/store/store.ts';
import { hollowModel, scratch, settingsFor, sha256 } from './helpers.ts';

const CONTENT: Record<string, Buffer> = {
  'first.json': Buffer.alloc(50_000, 'first '),
  'second.bin': Buffer.alloc(200_000, 'second '),
};
const DAY = 24 * 60 * 60_000;

interface Site {
  readonly files: ModelFile[];
  /** Paths asked for, in order. */
  readonly asked: string[];
  readonly headers: Record<string, unknown>[];
}

/** A server for both files; `special` answers instead for the file it returns true for. */
async function site(t: TestContext, special: (...args: Parameters<RequestListener>) => boolean = () => false): Promise<Site> {
  const asked: string[] = [];
  const headers: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url!);
    headers.push(request.headers);
    if (!special(request, response)) response.end(CONTENT[request.url!.slice(1)]);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  const files = Object.entries(CONTENT).map(([name, content]) => ({
    name,
    url: `http://127.0.0.1:${port}/${name}`,
    bytes: content.length,
    sha256: sha256(content),
  }));
  return { files, asked, headers };
}

const directory = (settings: Settings): string => join(settings.dataDir!, 'model');
const listing = (settings: Settings): string[] => (existsSync(directory(settings)) ? readdirSync(directory(settings)).sort() : []);

function inDatabase<T>(settings: Settings, work: (db: DatabaseSync) => T): T {
  const store = openStore(settings);
  assert.equal(store.state, 'open');
  const { db } = store as { db: DatabaseSync };
  try {
    return work(db);
  } finally {
    db.close();
  }
}

const meta = (settings: Settings): Record<string, string> =>
  inDatabase(settings, (db) =>
    Object.fromEntries((db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]).map((row) => [row.key, row.value])),
  );
const leases = (settings: Settings): number => inDatabase(settings, (db) => db.prepare('SELECT * FROM lease').all().length);

/** Nothing in place, nothing left over, the attempt noted, the lease free. */
function assertFailedCleanly(settings: Settings): void {
  assert.deepEqual(listing(settings), []);
  assert.ok(Date.now() - Number(meta(settings)['model_attempt']) < 60_000);
  assert.equal(leases(settings), 0);
}

describe('download', () => {
  test('puts both files in place, for the owner only', async (t) => {
    const settings = settingsFor(scratch(t));
    const { files, asked, headers } = await site(t);
    assert.equal(await download(settings, files, 10_000, false), 'ready');
    assert.deepEqual(listing(settings), Object.keys(CONTENT));
    assert.equal(statSync(directory(settings)).mode & 0o777, 0o700);
    for (const [name, content] of Object.entries(CONTENT)) {
      assert.ok(readFileSync(join(directory(settings), name)).equals(content));
      assert.equal(statSync(join(directory(settings), name)).mode & 0o777, 0o600);
    }
    assert.deepEqual(meta(settings), { model: MODEL_ID });
    assert.equal(leases(settings), 0);

    assert.equal(await download(settings, files, 10_000, false), 'ready');
    assert.equal(asked.length, 2, 'files in place are not fetched again');
    // The request says nothing about who asks.
    const known = ['host', 'connection', 'accept', 'accept-language', 'sec-fetch-mode', 'user-agent', 'accept-encoding'];
    for (const sent of headers) {
      assert.deepEqual(Object.keys(sent).filter((name) => !known.includes(name)), []);
      assert.equal(sent['user-agent'], 'node');
    }
  });

  for (const [name, spoil] of Object.entries<RequestListener>({
    'a wrong hash': (_, response) => response.end(Buffer.alloc(200_000, 'forged ')),
    'too few bytes': (_, response) => response.end(CONTENT['second.bin']!.subarray(1)),
    'too many bytes': (_, response) => response.end(Buffer.concat([CONTENT['second.bin']!, Buffer.from('x')])),
    'a connection cut off': (_, response) => {
      response.writeHead(200, { 'content-length': 200_000 });
      response.write(CONTENT['second.bin']!.subarray(0, 100_000), () => response.destroy());
    },
    'an error page': (_, response) => response.writeHead(404).end('not found'),
  })) {
    test(`leaves neither file after ${name} in the second`, async (t) => {
      const settings = settingsFor(scratch(t));
      const { files, asked } = await site(t, (request, response) => {
        if (request.url !== '/second.bin') return false;
        spoil(request, response);
        return true;
      });
      assert.equal(await download(settings, files, 10_000, false), 'failed');
      assert.deepEqual(asked, ['/first.json', '/second.bin']);
      assertFailedCleanly(settings);
    });
  }

  test('stops an endless answer at the pinned size', async (t) => {
    const settings = settingsFor(scratch(t));
    let sent = 0;
    const { files } = await site(t, (_, response) => {
      const more = (): void => {
        while (!response.destroyed && response.write(Buffer.alloc(64_000))) sent += 64_000;
        sent += 64_000;
      };
      response.on('drain', more);
      more();
      return true;
    });
    assert.equal(await download(settings, files, 10_000, false), 'failed');
    assert.ok(sent < 20_000_000, `${sent} bytes`);
    assertFailedCleanly(settings);
  });

  test('hangs up on an error page that never ends', async (t) => {
    const settings = settingsFor(scratch(t));
    let closed = false;
    const { files } = await site(t, (_, response) => {
      response.on('close', () => (closed = true));
      response.writeHead(503).write('not now');
      return true;
    });
    assert.equal(await download(settings, files, 60_000, false), 'failed');
    assertFailedCleanly(settings);
    // An open answer would keep the process alive until the time limit.
    for (let i = 0; i < 200 && !closed; i++) await sleep(20);
    assert.ok(closed);
  });

  test('works in a directory that cannot be listed, and notes a failure there', async (t) => {
    const settings = settingsFor(scratch(t));
    let broken = true;
    const { files } = await site(t, (_, response) => {
      if (broken) response.writeHead(500).end();
      return broken;
    });
    mkdirSync(directory(settings), { recursive: true });
    chmodSync(directory(settings), 0o300);
    try {
      assert.equal(await download(settings, files, 10_000, false), 'failed');
      chmodSync(directory(settings), 0o700);
      assertFailedCleanly(settings);

      chmodSync(directory(settings), 0o300);
      broken = false;
      assert.equal(await download(settings, files, 10_000, true), 'ready');
    } finally {
      chmodSync(directory(settings), 0o700);
    }
    assert.deepEqual(listing(settings), Object.keys(CONTENT));
  });

  test('leaves no file behind when the disk is slower than the refusal', async (t) => {
    const settings = settingsFor(scratch(t));
    const work: Promise<unknown>[] = [];
    const { files } = await site(t, (_, response) => {
      // Files are opened by the same four threads, so opening one now has to wait.
      for (let i = 0; i < 8; i++) work.push(promisify(pbkdf2)('a', 'b', 200_000, 64, 'sha512'));
      response.end(Buffer.alloc(64_000));
      return true;
    });
    assert.equal(await download(settings, files, 10_000, false), 'failed');
    await Promise.all(work);
    await sleep(50);
    assertFailedCleanly(settings);
  });

  test('stops an answer that is too slow', async (t) => {
    const settings = settingsFor(scratch(t));
    const { files } = await site(t, (_, response) => {
      response.write('a');
      const drip = setInterval(() => response.write('a'), 50);
      response.on('close', () => clearInterval(drip));
      return true;
    });
    const start = performance.now();
    assert.equal(await download(settings, files, 600, false), 'failed');
    assert.ok(performance.now() - start < 2000);
    assertFailedCleanly(settings);
  });

  test('waits a day after a failure, unless forced', async (t) => {
    const settings = settingsFor(scratch(t));
    let broken = true;
    const { files, asked } = await site(t, (_, response) => {
      if (broken) response.writeHead(500).end();
      return broken;
    });
    assert.equal(await download(settings, files, 10_000, false), 'failed');
    assert.equal(await download(settings, files, 10_000, false), 'later');
    assert.equal(asked.length, 1);
    assert.equal(await download(settings, files, 10_000, true), 'failed');
    assert.equal(asked.length, 2);
    broken = false;
    assert.equal(await download(settings, files, 10_000, false), 'later');

    const attempt = (time: number): void =>
      inDatabase(settings, (db) => void db.prepare("UPDATE meta SET value = ? WHERE key = 'model_attempt'").run(String(time)));
    attempt(Date.now() - DAY - 1000);
    assert.equal(await download(settings, files, 10_000, false), 'ready');
    assert.deepEqual(meta(settings), { model: MODEL_ID });
  });

  test('is forced through after a failure less than a day ago', async (t) => {
    const settings = settingsFor(scratch(t));
    const { files } = await site(t);
    inDatabase(settings, (db) => void db.prepare("INSERT INTO meta VALUES ('model_attempt', ?)").run(String(Date.now())));
    assert.equal(await download(settings, files, 10_000, false), 'later');
    assert.equal(await download(settings, files, 10_000, true), 'ready');
  });

  test('is done by one of several processes at once', async (t) => {
    const settings = settingsFor(scratch(t));
    inDatabase(settings, () => {});
    const { files, asked } = await site(t, (request, response) => {
      setTimeout(() => response.end(CONTENT[request.url!.slice(1)]), 700);
      return true;
    });
    const program = `const { download } = await import(${JSON.stringify(new URL('../../src/model/files.ts', import.meta.url).href)});
      console.log(await download(${JSON.stringify(settings)}, ${JSON.stringify(files)}, 10000, true));`;
    const results = await Promise.all(
      Array.from({ length: 3 }, () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', program])),
    );
    assert.deepEqual(results.map(({ stdout }) => stdout.trim()).sort(), ['later', 'later', 'ready']);
    assert.deepEqual(asked.sort(), ['/first.json', '/second.bin']);
    assert.deepEqual(listing(settings), Object.keys(CONTENT));
  });

  test('takes files put there by hand when their hashes match, and replaces others', async (t) => {
    const settings = settingsFor(scratch(t));
    const { files, asked } = await site(t);
    mkdirSync(directory(settings), { recursive: true });
    for (const [name, content] of Object.entries(CONTENT)) writeFileSync(join(directory(settings), name), content);
    assert.equal(await download(settings, files, 10_000, false), 'ready');
    assert.deepEqual(asked, []);

    writeFileSync(join(directory(settings), 'second.bin'), Buffer.alloc(200_000, 'forged '));
    assert.equal(await download(settings, files, 10_000, false), 'ready');
    assert.deepEqual(asked, ['/second.bin']);
    assert.ok(readFileSync(join(directory(settings), 'second.bin')).equals(CONTENT['second.bin']!));
  });

  test('removes what a killed download left, and nothing else', async (t) => {
    const settings = settingsFor(scratch(t));
    const { files } = await site(t);
    mkdirSync(directory(settings), { recursive: true });
    const others = ['first.json.part', 'first.json.someone.part', 'second.bin.part', `third.zip.${randomUUID()}.part`];
    for (const name of [...others, `first.json.${randomUUID()}.part`]) writeFileSync(join(directory(settings), name), 'half');
    assert.equal(await download(settings, files, 10_000, false), 'ready');
    assert.deepEqual(listing(settings), [...Object.keys(CONTENT), ...others].sort());
  });

  test('asks nothing when the memory is off or has no directory', async (t) => {
    const { files, asked } = await site(t);
    const home = scratch(t);
    assert.equal(await download(settingsFor(home, { SEAMLESS_MEMORY: 'off' }), files, 10_000, true), 'failed');
    assert.equal(await download({ ...settingsFor(home), dataDir: undefined }, files, 10_000, true), 'failed');
    writeFileSync(join(home, 'file'), '');
    assert.equal(await download({ ...settingsFor(home), dataDir: join(home, 'file') }, files, 10_000, true), 'failed');
    assert.deepEqual(asked, []);
    assert.deepEqual(readdirSync(home), ['file']);
  });
});

describe('modelReady', () => {
  test('goes by the pinned sizes', (t) => {
    const home = scratch(t);
    const settings = settingsFor(home);
    assert.equal(modelReady(settings), false);
    hollowModel(settings, 34_014_425);
    assert.equal(modelReady(settings), false);
    hollowModel(settings);
    assert.equal(modelReady(settings), true);
    assert.equal(modelReady(settingsFor(home, { SEAMLESS_MEMORY: 'off' })), false);
  });
});
