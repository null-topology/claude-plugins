import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VERSION } from '../src/version.ts';

function readJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8')) as T;
}

interface PackageJson {
  name: string;
  version: string;
  description: string;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}

interface CommandHook {
  readonly type: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly timeout: number;
}

interface HooksFile {
  readonly hooks: Record<string, readonly { readonly matcher?: string; readonly hooks: readonly CommandHook[] }[]>;
}

const PACKAGE = readJson<PackageJson>('package.json');
const DIST = '${CLAUDE_PLUGIN_ROOT}/dist/';

describe('package', () => {
  test('package.json, the manifest and src/version.ts carry the same version', () => {
    const manifest = readJson<{ name: string; version: string }>('.claude-plugin/plugin.json');
    assert.equal(PACKAGE.name, 'bitwarden-bridge');
    assert.equal(manifest.name, 'bitwarden-bridge');
    assert.equal(manifest.version, PACKAGE.version);
    assert.equal(VERSION, PACKAGE.version);
  });

  test('every dependency is pinned to an exact version', () => {
    const all = { ...PACKAGE.dependencies, ...PACKAGE.devDependencies };
    assert.ok(Object.keys(all).length > 0);
    for (const [name, range] of Object.entries(all)) {
      assert.match(range, /^\d+\.\d+\.\d+$/, `${name} is not pinned exactly: ${range}`);
    }
  });

  test('the runtime dependencies are the MCP SDK and zod; neither file names the 1Password SDK', () => {
    assert.deepEqual(Object.keys(PACKAGE.dependencies).sort(), ['@modelcontextprotocol/sdk', 'zod']);
    for (const path of ['package.json', 'package-lock.json']) {
      const text = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
      assert.equal(text.includes('@1password'), false, path);
    }
  });
});

describe('plugin files', () => {
  test('the MCP config starts the bundled server from dist/ and maps the user options', () => {
    const config = readJson<{ mcpServers: Record<string, { args: string[] }> }>('.mcp.json');
    assert.deepEqual(config, {
      mcpServers: {
        bw: {
          command: 'node',
          args: ['${CLAUDE_PLUGIN_ROOT}/dist/server.js'],
          env: {
            BW_BRIDGE_IDLE_MINUTES: '${user_config.idle_window_minutes}',
            BW_BRIDGE_BW_PATH: '${user_config.bw_path}',
            BW_BRIDGE_LANGUAGE: '${user_config.language}',
          },
        },
      },
    });
    for (const server of Object.values(config.mcpServers)) {
      for (const arg of server.args) {
        assert.ok(arg.startsWith(DIST), `${arg} does not point into dist/`);
      }
    }
  });

  test('the settings are the idle window, the path to bw and the language', () => {
    const manifest = readJson<{ userConfig: Record<string, { type: string; description: string; default?: unknown }> }>('.claude-plugin/plugin.json');
    assert.deepEqual(Object.keys(manifest.userConfig), ['idle_window_minutes', 'bw_path', 'language']);
    assert.equal(manifest.userConfig['idle_window_minutes']?.default, 60);
    assert.equal(manifest.userConfig['bw_path']?.type, 'string');
    assert.equal(manifest.userConfig['bw_path']?.default, undefined, 'bw_path is optional');
    assert.equal(manifest.userConfig['bw_path']?.description, 'Absolute path to bw; empty means the first bw on PATH');
  });

  test('every hook runs the bundled hook from dist/ with a timeout', () => {
    const { hooks } = readJson<HooksFile>('hooks/hooks.json');
    assert.deepEqual(Object.keys(hooks), [
      'SessionStart',
      'PreToolUse',
      'PostToolUse',
      'PostToolUseFailure',
      'Stop',
      'SubagentStop',
      'SessionEnd',
    ]);
    for (const [event, groups] of Object.entries(hooks)) {
      for (const group of groups) {
        for (const hook of group.hooks) {
          assert.equal(hook.type, 'command', event);
          assert.equal(hook.command, 'node', event);
          assert.deepEqual(hook.args, [`${DIST}hook.js`], event);
          assert.ok(hook.timeout > 0 && hook.timeout <= 15, `${event} timeout`);
        }
      }
    }
  });
});

describe('release 0.1.0', () => {
  test('the version is 0.1.0 everywhere, the marketplace entry included', () => {
    const manifest = readJson<{ version: string; description: string }>('.claude-plugin/plugin.json');
    const market = readJson<{ plugins: { name: string; version: string; description: string; source: string }[] }>('../../.claude-plugin/marketplace.json');
    const entry = market.plugins.find((p) => p.name === 'bitwarden-bridge');
    const lock = readJson<{ name: string; version: string; packages: Record<string, { name?: string; version?: string }> }>('package-lock.json');
    assert.equal(VERSION, '0.1.0');
    assert.equal(PACKAGE.version, '0.1.0');
    assert.equal(manifest.version, '0.1.0');
    assert.equal(entry?.version, '0.1.0');
    assert.equal(entry?.source, './plugins/bitwarden-bridge');
    assert.equal(lock.name, 'bitwarden-bridge');
    assert.equal(lock.packages['']?.name, 'bitwarden-bridge');
    assert.equal(lock.version, '0.1.0');
    assert.equal(lock.packages['']?.version, '0.1.0');
    for (const text of [manifest.description, PACKAGE.description, entry?.description ?? '']) {
      assert.match(text, /ticket/, text);
      assert.match(text, /Bitwarden/, text);
      assert.doesNotMatch(text, /environment variable|1Password/, text);
    }
    assert.match(entry?.description ?? '', /not a barrier against the agent/);
  });

  test('the README describes tickets and nothing of the copied backend', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    for (const needle of ['issue_tickets', 'bw-bridge redeem', '<masked ticket=bwt_', '[exit N]', 'release', 'bw://']) assert.ok(readme.includes(needle), needle);
    assert.doesNotMatch(readme, /op-bridge|op:\/\/|1Password (app|SDK|desktop)|`accounts`|<masked:|`get`|\$NAME|tkt_/);
  });

  test('the README states its limits generically', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    const limits = readme.slice(readme.indexOf('## Limits'), readme.indexOf('\n## ', readme.indexOf('## Limits') + 1));
    for (const needle of ['not a barrier against the agent', 'shorter than 8 characters', 'Bash output', 'TOTP', 'plain text']) {
      assert.ok(limits.includes(needle), needle);
    }
    assert.doesNotMatch(readme, /`trap … EXIT`|`exec`|by elimination|any process running as you|not recognised/);
  });

  test('the README describes the use beside 1password-bridge, the shared directory and peer_outdated', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    for (const needle of ['## Using it beside 1password-bridge', '0.4.0', 'claude-secret-bridges', 'CLAUDE_SECRET_BRIDGES_DIR', 'peer_outdated', 'broker-v1.sock', 'masked/bitwarden-bridge']) {
      assert.ok(readme.includes(needle), needle);
    }
    assert.doesNotMatch(readme, /broker-v(?!1\.sock)\d/);
  });

  test('the README opens the refs with the address form of this plugin and lists the field paths', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    assert.match(readme, /`bw:\/\/` is this plugin's own address form, which Bitwarden itself does not have/);
    for (const needle of ['`~`', '`login/password`', '`login/totp`', '`login/uri/<n>`', '`card/number`', '`identity/<key>`', '`ssh/private-key`', '`notes`', '`fields/<name>`', '`fields/#<n>`', '`bank/', '`license/', '`passport/']) {
      assert.ok(readme.includes(needle), needle);
    }
  });

  test('the README gives the requirements and the first login with the user\'s own bw', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    for (const needle of [
      'Bitwarden Desktop',
      'biometric unlock',
      '`@bitwarden/cli` 2026.11.2 or later',
      'Node.js 22.18',
      'zenity',
      '`bw_path`',
      '```sh\nbw login\n```',
      '```sh\nbw config server <url>\nbw login\n```',
      '`not_logged_in`',
      'your own `bw` login',
      '`BITWARDENCLI_APPDATA_DIR`',
      '`CLAUDE_PLUGIN_DATA`',
      '`$XDG_STATE_HOME/bitwarden-bridge`',
      '`~/.local/state/bitwarden-bridge`',
    ]) {
      assert.ok(readme.includes(needle), needle);
    }
  });

  test('README, skill, manifest and tool texts name no data directory of the bridge and no locking by the broker', () => {
    const texts = {
      readme: readFileSync(new URL('../README.md', import.meta.url), 'utf8'),
      skill: readFileSync(new URL('../skills/using-secrets/SKILL.md', import.meta.url), 'utf8'),
      manifest: readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8'),
      tools: readFileSync(new URL('../src/mcp/tools.ts', import.meta.url), 'utf8'),
    };
    for (const [name, text] of Object.entries(texts)) {
      assert.doesNotMatch(text, /data directory|<state>\/bw|BITWARDENCLI_APPDATA_DIR=|bw_portable|bw-data|locks the vault|idle lock|after a lock|vault was locked/i, name);
    }
    const limits = texts.readme.slice(texts.readme.indexOf('## Limits'), texts.readme.indexOf('\n## ', texts.readme.indexOf('## Limits') + 1));
    assert.match(limits, /one unlocked session per account/);
    assert.match(texts.readme, /never runs `bw lock`/);
    assert.match(texts.manifest, /until the broker forgets its key/);
  });
});
