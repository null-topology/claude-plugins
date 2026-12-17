import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { BridgeEntry } from '../../src/coexist/registry.ts';
import type { HookContext, HookInput } from '../../src/hooks/common.ts';
import { brokerSocketPath } from '../../src/mcp/broker-client.ts';
import { BRIDGE_NAME, TICKET_PREFIX, type Environment } from '../../src/paths.ts';
import { PROTOCOL_VERSION } from '../../src/version.ts';

/** Synthetic ids; no real session is involved. */
export const SESSION_ID = 'session-0000-test';
export const OTHER_SESSION_ID = 'session-1111-test';

/** A synthetic value long enough to be masked. */
export const SECRET = 'not-a-real-secret-value';

export interface Sandbox {
  readonly root: string;
  readonly stateDir: string;
  /** The shared directory of the secret bridges the test contexts use: `<root>/shared`. */
  readonly sharedDir: string;
  cleanup(): void;
}

export function sandbox(prefix = 'op-bridge-hooks-'): Sandbox {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return {
    root,
    stateDir: join(root, 'state'),
    sharedDir: join(root, 'shared'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** This bridge's registry entry for a state directory, as `runHook` builds it. */
export function selfEntry(stateDir: string, env: Environment = {}): BridgeEntry {
  return { bridge: BRIDGE_NAME, socket: brokerSocketPath(stateDir, env), v: PROTOCOL_VERSION, ticket_prefix: TICKET_PREFIX };
}

/** A context for a sandbox state directory; its shared directory is the sandbox's, beside the state directory. */
export function context(stateDir: string, input: HookInput, env: Environment = {}): HookContext {
  return { input, stateDir, sharedDir: join(dirname(stateDir), 'shared'), self: selfEntry(stateDir, env), pluginRoot: '/plugin-root', env };
}
