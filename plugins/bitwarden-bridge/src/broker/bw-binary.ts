/**
 * Which `bw` the broker runs, and how. A `bw` whose real path is a Node script (the npm build of
 * @bitwarden/cli, however it was installed) runs with the broker's own node, so `bw` sees that
 * node as its executable. Anything else runs by the path found, not its real path: a standalone
 * binary, a shim that picks its tool by the name it was started under, or a wrapper script for
 * another interpreter.
 */

import { accessSync, closeSync, constants, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { BackendError } from './backend.ts';

export const MIN_BW_VERSION: readonly [number, number, number] = [2026, 11, 2];

/** A `bw` found through the setting or PATH: the path as given, and where it really lives. */
export interface FoundBw {
  readonly path: string;
  readonly real: string;
}

export interface BwLaunch {
  readonly runtime: string;
  readonly prefix: readonly string[];
  /** The path of the `bw` found, as the setting or PATH gave it; shown in messages and login commands. */
  readonly bw: string;
  /** Its real path. */
  readonly real: string;
}

export interface FileProbe {
  realpath(path: string): string;
  isExecutableFile(path: string): boolean;
  head(path: string, bytes: number): string;
}

export const SYSTEM_FILES: FileProbe = {
  realpath: (p) => realpathSync(p),
  isExecutableFile: (p) => {
    try {
      if (!statSync(p).isFile()) return false;
      accessSync(p, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  head: (p, n) => {
    const fd = openSync(p, 'r');
    try {
      const buf = Buffer.alloc(n);
      return buf.subarray(0, readSync(fd, buf, 0, n, 0)).toString('latin1');
    } finally {
      closeSync(fd);
    }
  },
};

const INSTALL_HINT = 'Install @bitwarden/cli 2026.11.2 or later, or set the bw_path setting.';

/** A found `bw` with its real path; a failure is `bw_missing` with a fixed text, never the system's. */
function found(path: string, files: FileProbe): FoundBw {
  try {
    return { path, real: files.realpath(path) };
  } catch {
    throw new BackendError('bw_missing', `The bridge could not resolve ${path}. ${INSTALL_HINT}`);
  }
}

/**
 * The bw_path setting as given, or undefined for no setting (the first bw on PATH): absent, empty,
 * or a whole `${...}` placeholder left unsubstituted for an optional setting the user never set.
 */
export function bwPathFromSetting(raw: string | undefined): string | undefined {
  return raw === undefined || raw === '' || /^\$\{[^}]*\}$/.test(raw) ? undefined : raw;
}

/** The `bw` to run: the `bw_path` setting when given, else the first executable `bw` on PATH. */
export function findBw(setting: string | undefined, path: string | undefined, files: FileProbe = SYSTEM_FILES): FoundBw {
  if (setting !== undefined && setting !== '') {
    if (!isAbsolute(setting)) throw new BackendError('bw_missing', 'The bw_path setting must be an absolute path.');
    if (!files.isExecutableFile(setting)) throw new BackendError('bw_missing', `No executable file at the bw_path setting (${setting}).`);
    return found(setting, files);
  }
  for (const dir of (path ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const candidate = join(dir, 'bw');
    if (files.isExecutableFile(candidate)) return found(candidate, files);
  }
  throw new BackendError('bw_missing', `The Bitwarden CLI (bw) was not found on PATH. ${INSTALL_HINT}`);
}

/** How to start `bw`: a Node script as `<node> <real path>`, anything else by the path found. */
export function launchFor(bw: FoundBw, node: string, files: FileProbe = SYSTEM_FILES): BwLaunch {
  let head: string;
  try {
    head = files.head(bw.real, 256);
  } catch {
    throw new BackendError('bw_missing', `The bridge could not read ${bw.path}. ${INSTALL_HINT}`);
  }
  const first = head.startsWith('#!') ? (head.split('\n', 1)[0] ?? '') : '';
  if (/[/ ]node(\s|$)/.test(first)) return { runtime: node, prefix: [bw.real], bw: bw.path, real: bw.real };
  return { runtime: bw.path, prefix: [], bw: bw.path, real: bw.real };
}

export function parseVersion(text: string): [number, number, number] | undefined {
  const m = /^(\d{4})\.(\d{1,2})\.(\d{1,3})\b/.exec(text.trim());
  return m === null ? undefined : [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** The version `bw --version` printed, when it is 2026.11.2 or later. */
export function checkVersion(text: string): string {
  const v = parseVersion(text);
  if (v === undefined) throw new BackendError('bw_missing', `bw --version printed no version. ${INSTALL_HINT}`);
  for (let i = 0; i < 3; i++) {
    if (v[i]! > MIN_BW_VERSION[i]!) break;
    if (v[i]! < MIN_BW_VERSION[i]!) throw new BackendError('bw_too_old', `bw ${v.join('.')} is too old: unlocking through Bitwarden Desktop needs 2026.11.2 or later.`);
  }
  return v.join('.');
}
