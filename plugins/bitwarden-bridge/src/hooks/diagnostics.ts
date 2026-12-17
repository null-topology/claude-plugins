/**
 * SessionStart dependency check: what issuing and redeeming tickets need on
 * this machine, and how to fix what is missing. Nothing here runs a program;
 * it only looks for files.
 *
 * It looks for `bw` the way the broker does (bw-binary.ts): the bw_path
 * setting, else PATH. Its version and login state need `bw` to run, so the
 * broker reports them on first use. The window backends are the ones the
 * approval dialog uses: `osascript` on macOS, `zenity` on Linux.
 */

import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { BackendError } from '../broker/backend.ts';
import { bwPathFromSetting, findBw, type FileProbe } from '../broker/bw-binary.ts';
import type { Environment } from '../paths.ts';
import type { HookOutput } from './common.ts';

export interface SystemProbe {
  readonly platform: NodeJS.Platform;
  /** True when `path` is a regular file, following symlinks. */
  isFile(path: string): boolean;
  /** True when `path` is a regular file this process may execute. */
  isExecutable(path: string): boolean;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export const SYSTEM_PROBE: SystemProbe = {
  platform: process.platform,
  isFile,
  isExecutable(path) {
    if (!isFile(path)) return false;
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
};

const INSTALL_COMMAND = 'install it with `npm install -g @bitwarden/cli` (2026.11.2 or later)';

/** The bw_path setting as Claude Code exports it to plugin hooks, else as the MCP server gets it. */
export function bwPathSetting(env: Environment): string | undefined {
  for (const name of ['CLAUDE_PLUGIN_OPTION_BW_PATH', 'BW_BRIDGE_BW_PATH']) {
    const value = bwPathFromSetting(env[name]);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** Why no `bw` can be found, as findBw sees it with the hook's probe; undefined when one is found. */
function bwMissing(env: Environment, probe: SystemProbe): string | undefined {
  const files: FileProbe = {
    // Only whether an executable file is there matters here; the broker resolves the real path.
    realpath: (p) => p,
    isExecutableFile: (p) => probe.isExecutable(p),
    head: () => '',
  };
  const setting = bwPathSetting(env);
  try {
    findBw(setting, env['PATH'], files);
    return undefined;
  } catch (err) {
    if (!(err instanceof BackendError)) throw err;
    return setting === undefined
      ? `the Bitwarden CLI (bw) was not found on PATH; ${INSTALL_COMMAND}, or set the bw_path setting to its absolute path.`
      : `the bw_path setting (${setting}) does not name an executable file; correct the setting, or ${INSTALL_COMMAND}.`;
  }
}

function onPath(command: string, env: Environment, probe: SystemProbe): boolean {
  const dirs = (env['PATH'] ?? '').split(delimiter).filter((dir) => dir !== '');
  return dirs.some((dir) => probe.isExecutable(join(dir, command)));
}

/**
 * A missing dependency: its sentence, and what it stops. Without the window
 * only redeeming stops (issuing opens no window); without `bw` or on an
 * unsupported platform, issuing stops as well.
 */
export interface MissingDependency {
  readonly text: string;
  readonly stops: 'redeem' | 'all';
}

/** One entry per missing dependency; empty when tickets can be issued and redeemed. */
export function missingDependencies(env: Environment, probe: SystemProbe): MissingDependency[] {
  const missing: MissingDependency[] = [];
  switch (probe.platform) {
    case 'darwin': {
      if (!probe.isExecutable('/usr/bin/osascript')) {
        missing.push({
          text: '/usr/bin/osascript is missing, so the approval window cannot open; it ships with macOS, so check the system installation.',
          stops: 'redeem',
        });
      }
      break;
    }
    case 'linux': {
      if (!onPath('zenity', env, probe)) {
        missing.push({
          text: 'zenity is not on PATH, so the approval window cannot open; install it with the package manager (for example `apt install zenity` or `dnf install zenity`).',
          stops: 'redeem',
        });
      }
      break;
    }
    default:
      missing.push({ text: `this platform (${probe.platform}) is not supported; only macOS and Linux are.`, stops: 'all' });
      return missing;
  }
  const bw = bwMissing(env, probe);
  if (bw !== undefined) missing.push({ text: bw, stops: 'all' });
  return missing;
}

/** The SessionStart output for `missing`: shown to the user and given to the model; nothing when empty. */
export function diagnosticsOutput(missing: readonly MissingDependency[]): HookOutput | undefined {
  if (missing.length === 0) return undefined;
  const message = `bitwarden-bridge: ${missing.map((m) => m.text).join(' ')}`;
  const effect = missing.some((m) => m.stops === 'all')
    ? 'bitwarden-bridge tickets cannot be issued or redeemed.'
    : 'bitwarden-bridge tickets can be issued but not redeemed: every redeem needs the approval window.';
  return {
    systemMessage: message,
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: `${message} Until this is fixed, ${effect}`,
    },
  };
}
