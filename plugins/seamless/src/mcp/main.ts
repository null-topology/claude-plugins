/**
 * Entry of `dist/server.js`, the MCP server `seamless` that Claude Code starts once per session
 * (.mcp.json). Stdout carries the protocol only. The same file is the thread that looks for the
 * session's handoff directories: that is one walk without a pause, which in a large tree takes seconds.
 */

import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { embed, fillVectors } from '../model/client.ts';
import { downloadModel, modelReady } from '../model/files.ts';
import { resolveScope, sessionDirectories } from '../scope.ts';
import { readSettings, type Settings } from '../settings.ts';
import { openStore } from '../store/store.ts';
import { backgroundWork, keepWorking } from './background.ts';
import { createServer } from './tools.ts';

const WALK_MS = 10_000;

if (isMainThread) await serve();
else parentPort!.postMessage(sessionDirectories(resolveScope(workerData as Settings), Date.now() + WALK_MS).dirs);

async function serve(): Promise<void> {
  const settings = readSettings(process.env, process.env['CLAUDE_PROJECT_DIR'] || process.cwd());
  // With a data directory that cannot exist only that is told which holds for all of them: whether
  // the memory is switched off, and whether this Node can keep it.
  const { state } = openStore({ ...settings, dataDir: '/dev/null' });
  const offered = state !== 'off' && state !== 'no-fts5';
  const server = createServer({ settings, cli: fileURLToPath(new URL('cli.js', import.meta.url)), embed }, offered);

  // Claude Code closes stdin when it ends the session. A worker for vectors ends with this process.
  process.stdin.on('end', () => process.exit(0));
  process.stdin.on('close', () => process.exit(0));

  if (offered) {
    const round = backgroundWork(settings, { walk: () => walk(settings), modelReady, downloadModel, fillVectors });
    server.oninitialized = () => void keepWorking(round);
  }
  await server.connect(new StdioServerTransport());
}

/** The session's handoff directories, found by a thread. */
function walk(settings: Settings): Promise<readonly string[]> {
  return new Promise((resolve, reject) => {
    const thread = new Worker(new URL(import.meta.url), { workerData: settings });
    thread.unref();
    thread.on('message', resolve);
    thread.on('error', reject);
    thread.on('exit', () => reject(new Error('the walk ended without a result')));
  });
}
