/** scripts/memory-hook.sh in every shell that may be /bin/sh, with a stand-in for Node. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { put, temporary } from '../store/support.ts';
import { commandsWithoutNode, environment, installPlugin, run, SYSTEM_PATH, type Result } from './plugin.ts';

const plugin = await installPlugin();
const bare = commandsWithoutNode();
const places = [...SYSTEM_PATH.split(':'), ...(process.env['PATH'] ?? '').split(delimiter)];

for (const [name, ...options] of [['sh'], ['dash'], ['bash'], ['zsh', '--emulate', 'sh']] as [string, ...string[]][]) {
  const shell = places.map((place) => join(place, name)).find((path) => existsSync(path));

  test(`the hook script in ${name}`, { skip: shell === undefined && 'not installed' }, async () => {
    const home = temporary();
    const project = join(home, 'p');
    const seen = join(home, 'seen');
    mkdirSync(project);
    const bin = join(home, 'bin');
    put(join(bin, 'node'), '#!/bin/sh\nprintf "%s\\n" "$1" >"$HOME/seen"\ncat >>"$HOME/seen"\nprintf "%s" "$ANSWER"\nexit "${CODE:-0}"\n');
    chmodSync(join(bin, 'node'), 0o755);

    const hook = (kind: string, input: unknown, env: Record<string, string> = {}): Promise<Result> => {
      rmSync(seen, { force: true });
      return run([shell!, ...options, join(plugin, 'scripts/memory-hook.sh'), kind], {
        env: environment(home, { PATH: `${bin}:${SYSTEM_PATH}`, ...env }),
        cwd: project,
        input,
      });
    };
    const says = async (result: Promise<Result>, out: string): Promise<void> => {
      const { code, out: actual, err } = await result;
      assert.deepEqual([code, actual, err], [0, out, '']);
    };
    const silent = (result: Promise<Result>): Promise<void> => says(result, '');
    const command = (text: string): object => ({ tool_name: 'Bash', tool_input: { command: text } });

    const event = command('printf "a\\tb\\\\n %s $HOME `id`" .seamless/handoffs/*');
    await silent(hook('tool', event));
    const [script, ...input] = readFileSync(seen, 'utf8').split('\n');
    assert.match(script!, /\/dist\/hook\.js$/);
    assert.equal(input.join('\n'), JSON.stringify(event));

    await silent(hook('tool', command('ls')));
    assert.ok(!existsSync(seen), 'no Node for a call that has nothing to do with handoffs');
    await silent(hook('tool', command('ls notes'), { SEAMLESS_HANDOFF_DIR: 'notes/log' }));
    assert.ok(!existsSync(seen));
    await silent(hook('tool', command(`ls ${project}/notes/log`), { SEAMLESS_HANDOFF_DIR: 'notes/log' }));
    assert.ok(existsSync(seen));
    await silent(hook('tool', command('ls "$SEAMLESS_HANDOFF_DIR"')));
    assert.ok(existsSync(seen));

    await says(hook('start', {}, { ANSWER: '{"a":"b\\\\n"}' }), '{"a":"b\\\\n"}\n');
    await silent(hook('start', {}, { SEAMLESS_MEMORY: 'off' }));
    assert.ok(!existsSync(seen));

    for (const env of [{ CODE: '1', ANSWER: 'half' }, { PATH: bare }] as Record<string, string>[]) {
      const { code, out, err } = await hook('start', {}, env);
      assert.deepEqual([code, err], [0, '']);
      const { systemMessage, hookSpecificOutput } = JSON.parse(out);
      assert.match(systemMessage, /^seamless: the handoff memory is not working: it needs Node 22\.16 or later as "node"/);
      assert.deepEqual(hookSpecificOutput, { hookEventName: 'SessionStart', additionalContext: systemMessage });
      await silent(hook('tool', event, env));
    }
  });
}
