/**
 * Runs the fake `bw` (test/fixtures/fake-bw.mjs) in a temporary directory. The fake is started
 * through `launchFor` with the fixture's own path, never looked up on PATH. The broker's
 * environment the tests pass (`env`) has a temporary HOME and a temporary
 * BITWARDENCLI_APPDATA_DIR, which the broker passes on to every bw child, so no test reaches a
 * real bw, the real home directory or the real bw data directory.
 */

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchFor, type BwLaunch } from '../../src/broker/bw-binary.ts';

export const FAKE_BW = fileURLToPath(new URL('../fixtures/fake-bw.mjs', import.meta.url));

/** An invented session key in the shape `bw unlock --raw` prints. */
export const FAKE_KEY = Buffer.from('invented session key for the bridge tests').toString('base64');

export interface FakeStep {
  stdout?: string | object;
  stderr?: string;
  exit?: number;
  sleepMs?: number;
  requireKey?: string;
  ignoreTerm?: boolean;
}

export type Scenario = Record<string, FakeStep | FakeStep[]>;

export interface CallRecord {
  event: 'start' | 'end';
  pid: number;
  at: number;
  argv?: string[];
  envNames?: string[];
  hasKey?: boolean;
  stdinNull?: boolean;
}

export interface FakeBw {
  readonly root: string;
  /** The temporary bw data directory: BITWARDENCLI_APPDATA_DIR in `env`; the fake keeps its scenario and call log there. */
  readonly dataDir: string;
  /** The broker's environment: a temporary HOME, TMPDIR and BITWARDENCLI_APPDATA_DIR. */
  readonly env: Record<string, string>;
  readonly launch: BwLaunch;
  scenario(s: Scenario): void;
  records(): CallRecord[];
  /** The start records, in order. */
  starts(): CallRecord[];
  cleanup(): void;
}

export function fakeBw(prefix = 'fake-bw-'): FakeBw {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const dataDir = join(root, 'bw');
  const home = join(root, 'home');
  mkdirSync(dataDir, { mode: 0o700 });
  mkdirSync(home);
  const records = (): CallRecord[] => {
    let text: string;
    try {
      text = readFileSync(join(dataDir, 'fake-calls.jsonl'), 'utf8');
    } catch {
      return [];
    }
    return text
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as CallRecord);
  };
  return {
    root,
    dataDir,
    env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: root, LANG: 'C', BITWARDENCLI_APPDATA_DIR: dataDir },
    launch: launchFor({ path: FAKE_BW, real: realpathSync(FAKE_BW) }, process.execPath),
    scenario: (s) => {
      writeFileSync(join(dataDir, 'fake-scenario.json'), JSON.stringify(s));
      rmSync(join(dataDir, 'fake-state.json'), { force: true });
    },
    records,
    starts: () => records().filter((r) => r.event === 'start'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** Waits until the fake has started `n` times; fails after `ms`. */
export async function waitForStarts(bw: FakeBw, n = 1, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (bw.starts().length < n) {
    if (Date.now() > end) throw new Error(`the fake bw did not start ${n} time(s) within ${ms} ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** True while a process with this pid exists. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: unknown }).code !== 'ESRCH';
  }
}
