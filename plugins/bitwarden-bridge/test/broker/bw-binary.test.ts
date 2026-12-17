import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackendError } from '../../src/broker/backend.ts';
import { bwPathFromSetting, checkVersion, findBw, launchFor, MIN_BW_VERSION, parseVersion, SYSTEM_FILES, type FileProbe } from '../../src/broker/bw-binary.ts';
import { runBw, type RunnerOptions } from '../../src/broker/bw-runner.ts';
import type { FailureCode } from '../../src/protocol.ts';

interface FakeFile {
  executable?: boolean;
  real?: string;
  head?: string;
}

/** A probe over invented paths; nothing on disk is read. */
function probe(files: Record<string, FakeFile>): FileProbe {
  return {
    realpath: (p) => files[p]?.real ?? p,
    isExecutableFile: (p) => files[p]?.executable === true,
    head: (p, n) => (files[p]?.head ?? '').slice(0, n),
  };
}

function fails(code: FailureCode, fn: () => unknown, message?: RegExp): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof BackendError, String(err));
    assert.equal(err.code, code);
    if (message !== undefined) assert.match(err.message, message);
    return true;
  });
}

const NODE = '/opt/node/bin/node';
/** Stands for the text of a system error, which no failure message may carry. */
const NATIVE_DETAIL = 'native error detail';
const ELF = '\x7fELF\x02\x01\x01\x00';
const MACHO = '\xcf\xfa\xed\xfe\x07\x00\x00\x01';

describe('bwPathFromSetting', () => {
  test('absent, empty and a whole unsubstituted ${...} placeholder are no setting', () => {
    assert.equal(bwPathFromSetting(undefined), undefined);
    assert.equal(bwPathFromSetting(''), undefined);
    assert.equal(bwPathFromSetting('${user_config.bw_path}'), undefined);
  });

  test('an absolute path is kept as given', () => {
    assert.equal(bwPathFromSetting('/opt/homebrew/bin/bw'), '/opt/homebrew/bin/bw');
  });
});

describe('findBw', () => {
  test('a relative bw_path setting is bw_missing', () => {
    fails('bw_missing', () => findBw('bin/bw', '/usr/bin', probe({ 'bin/bw': { executable: true } })), /absolute/);
  });

  test('a bw_path setting that is not an executable file is bw_missing', () => {
    fails('bw_missing', () => findBw('/opt/bw/bw', '/usr/bin', probe({ '/opt/bw/bw': { executable: false } })), /\/opt\/bw\/bw/);
  });

  test('an executable bw_path setting gives the path as set and its real path, PATH unread', () => {
    const files = probe({ '/opt/bw/bw': { executable: true, real: '/opt/bw/lib/bw.js' }, '/usr/bin/bw': { executable: true } });
    assert.deepEqual(findBw('/opt/bw/bw', '/usr/bin', files), { path: '/opt/bw/bw', real: '/opt/bw/lib/bw.js' });
  });

  test('without a setting the first executable bw in PATH order wins; relative entries are skipped', () => {
    const files = probe({
      'rel/bw': { executable: true },
      '/first/bw': { executable: false },
      '/second/bw': { executable: true, real: '/second/real/bw.js' },
      '/third/bw': { executable: true },
    });
    assert.deepEqual(findBw(undefined, 'rel::/first:/second:/third', files), { path: '/second/bw', real: '/second/real/bw.js' });
    assert.deepEqual(findBw('', '/third:/second', files), { path: '/third/bw', real: '/third/bw' });
  });

  test('no bw anywhere is bw_missing naming the CLI to install', () => {
    fails('bw_missing', () => findBw(undefined, '/a:/b', probe({})), /@bitwarden\/cli 2026\.11\.2/);
    fails('bw_missing', () => findBw(undefined, undefined, probe({})), /@bitwarden\/cli 2026\.11\.2/);
  });

  test('a bw whose real path cannot be resolved is bw_missing naming it, without the system error', () => {
    const files: FileProbe = {
      ...probe({ '/opt/bw/bw': { executable: true }, '/usr/bin/bw': { executable: true } }),
      realpath: () => {
        throw Object.assign(new Error(`ENOENT: ${NATIVE_DETAIL}`), { code: 'ENOENT' });
      },
    };
    for (const [setting, path] of [['/opt/bw/bw', '/opt/bw/bw'], [undefined, '/usr/bin/bw']] as const) {
      fails('bw_missing', () => findBw(setting, '/usr/bin', files), new RegExp(`^The bridge could not resolve ${path}\\. .*@bitwarden/cli 2026\\.11\\.2`));
      assert.throws(() => findBw(setting, '/usr/bin', files), (err: Error) => !err.message.includes(NATIVE_DETAIL) && !err.message.includes('ENOENT'));
    }
  });
});

describe('launchFor', () => {
  test('a bw whose first bytes cannot be read is bw_missing naming it, without the system error', () => {
    const files: FileProbe = {
      ...probe({}),
      head: () => {
        throw Object.assign(new Error(`EACCES: ${NATIVE_DETAIL}`), { code: 'EACCES' });
      },
    };
    const found = { path: '/opt/bw/bw', real: '/opt/bw/lib/bw' };
    fails('bw_missing', () => launchFor(found, NODE, files), /^The bridge could not read \/opt\/bw\/bw\. .*@bitwarden\/cli 2026\.11\.2/);
    assert.throws(() => launchFor(found, NODE, files), (err: Error) => !err.message.includes(NATIVE_DETAIL) && !err.message.includes('EACCES'));
  });

  test('a Node script runs with the broker node and its real path as the first argument; bw is the path found', () => {
    for (const head of ['#!/usr/bin/env node\n// bw', '#!/usr/bin/node\n', '#!/usr/local/bin/node --no-deprecation\n']) {
      const files = probe({ '/opt/bw/lib/bw.js': { head } });
      assert.deepEqual(launchFor({ path: '/usr/local/bin/bw', real: '/opt/bw/lib/bw.js' }, NODE, files), { runtime: NODE, prefix: ['/opt/bw/lib/bw.js'], bw: '/usr/local/bin/bw', real: '/opt/bw/lib/bw.js' }, head);
    }
  });

  test('a script for another interpreter runs by the path found', () => {
    for (const head of ['#!/bin/sh\nexec node bw.js\n', '#!/usr/bin/env bash\n', '#!/usr/bin/env nodejs-wrapper\n', '#!/nix/store/x-bash/bin/bash -e\n']) {
      const files = probe({ '/opt/shims/lib/bw': { head } });
      assert.deepEqual(launchFor({ path: '/opt/shims/bw', real: '/opt/shims/lib/bw' }, NODE, files), { runtime: '/opt/shims/bw', prefix: [], bw: '/opt/shims/bw', real: '/opt/shims/lib/bw' }, head);
    }
  });

  test('a file without a #! line (an ELF or Mach-O binary, or a shim binary) runs by the path found, not its real path', () => {
    for (const head of [ELF, MACHO]) {
      const files = probe({ '/opt/shim/bin/shim': { head } });
      assert.deepEqual(launchFor({ path: '/opt/tool/bin/bw', real: '/opt/shim/bin/shim' }, NODE, files), { runtime: '/opt/tool/bin/bw', prefix: [], bw: '/opt/tool/bin/bw', real: '/opt/shim/bin/shim' });
    }
  });
});

describe('versions', () => {
  test('parseVersion reads year, month and patch', () => {
    assert.deepEqual(parseVersion('2026.11.2\n'), [2026, 11, 2]);
    assert.deepEqual(parseVersion('  2027.1.0  '), [2027, 1, 0]);
    for (const text of ['', 'garbage', 'v2026.11.2', '26.11.2', '2026.11']) assert.equal(parseVersion(text), undefined, text);
  });

  test('checkVersion refuses an older bw and names its version; 2026.11.2 and later pass', () => {
    assert.deepEqual(MIN_BW_VERSION, [2026, 11, 2]);
    fails('bw_too_old', () => checkVersion('2026.10.0\n'), /2026\.10\.0/);
    fails('bw_too_old', () => checkVersion('2026.11.1'), /2026\.11\.1/);
    fails('bw_too_old', () => checkVersion('2025.12.9'), /2025\.12\.9/);
    assert.equal(checkVersion('2026.11.2\n'), '2026.11.2');
    assert.equal(checkVersion('2026.12.0'), '2026.12.0');
    assert.equal(checkVersion('2027.1.0'), '2027.1.0');
  });

  test('checkVersion of output without a version is bw_missing', () => {
    fails('bw_missing', () => checkVersion('not a version'));
  });
});

describe('SYSTEM_FILES', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bw-binary-')));
  after(() => rmSync(root, { recursive: true, force: true }));

  test('finds an executable bw on a PATH of temporary directories, through a symlink, and reads its head', () => {
    const lib = join(root, 'lib');
    const bin = join(root, 'bin');
    const empty = join(root, 'empty');
    mkdirSync(lib);
    mkdirSync(bin);
    mkdirSync(empty);
    const script = join(lib, 'bw.js');
    writeFileSync(script, '#!/usr/bin/env node\nprocess.exit(0);\n');
    chmodSync(script, 0o755);
    symlinkSync(script, join(bin, 'bw'));
    // A directory named bw is not an executable file.
    mkdirSync(join(empty, 'bw'));
    const found = findBw(undefined, `${empty}:${bin}`);
    assert.deepEqual(found, { path: join(bin, 'bw'), real: script });
    assert.deepEqual(launchFor(found, NODE), { runtime: NODE, prefix: [script], bw: join(bin, 'bw'), real: script });
  });

  test('a #!/bin/sh stand-in reached through a symlink named bw runs and sees bw as the base name of $0', async () => {
    const dir = join(root, 'sh-shim');
    mkdirSync(join(dir, 'lib'), { recursive: true });
    mkdirSync(join(dir, 'bin'));
    const tool = join(dir, 'lib', 'tool-shim');
    writeFileSync(tool, '#!/bin/sh\nprintf \'%s\' "${0##*/}"\n');
    chmodSync(tool, 0o755);
    symlinkSync(tool, join(dir, 'bin', 'bw'));
    const launch = launchFor(findBw(undefined, join(dir, 'bin')), NODE);
    assert.deepEqual(launch, { runtime: join(dir, 'bin', 'bw'), prefix: [], bw: join(dir, 'bin', 'bw'), real: tool });
    const outcome = await runBw(launch, { PATH: '/usr/bin:/bin' }, { args: [], deadline: Date.now() + 10_000 });
    assert.deepEqual(outcome, { kind: 'exit', code: 0, stdout: 'bw', stderr: '' });
  });

  test('a file without a #! line reached through a symlink is spawned by the symlink path', async () => {
    const dir = join(root, 'bin-shim');
    mkdirSync(join(dir, 'lib'), { recursive: true });
    mkdirSync(join(dir, 'bin'));
    const binary = join(dir, 'lib', 'shim');
    writeFileSync(binary, ELF);
    chmodSync(binary, 0o755);
    symlinkSync(binary, join(dir, 'bin', 'bw'));
    const launch = launchFor(findBw(join(dir, 'bin', 'bw'), undefined), NODE);
    const spawned: string[] = [];
    const spawn = ((command: string) => {
      spawned.push(command);
      throw new Error('not started in this test');
    }) as unknown as NonNullable<RunnerOptions['spawn']>;
    assert.deepEqual(await runBw(launch, {}, { args: ['status'], deadline: Date.now() + 10_000 }, { spawn }), { kind: 'failed', reason: 'spawn' });
    assert.deepEqual(spawned, [join(dir, 'bin', 'bw')]);
  });

  test('a file without the execute bit is not taken', () => {
    const dir = join(root, 'noexec');
    mkdirSync(dir);
    writeFileSync(join(dir, 'bw'), '#!/usr/bin/env node\n');
    chmodSync(join(dir, 'bw'), 0o644);
    assert.equal(SYSTEM_FILES.isExecutableFile(join(dir, 'bw')), false);
    assert.equal(SYSTEM_FILES.isExecutableFile(join(dir, 'missing')), false);
  });
});
