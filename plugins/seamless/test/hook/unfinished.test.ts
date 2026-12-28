import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Group, HandoffRow, Status } from '../../src/contract.ts';
import { unfinishedLine } from '../../src/hook/unfinished.ts';
import type { Task } from '../../src/search/tasks.ts';

const today = new Date(2026, 2, 20);

function tasks(count: number, group: Group, file: { status?: Status | ''; date?: string; standing?: boolean } = {}): Task[] {
  return Array.from({ length: count }, (_, i) => {
    const row = { status: 'active', date: '2026-03-19', standing: false, next: '', file: `${i}.md`, ...file } as HandoffRow;
    return { dir: '/d', group, name: `${i}`, files: [row] };
  });
}
const old = { date: '2026-03-06' };
const none = { status: '' } as const;

describe('the line about unfinished tasks', () => {
  const says = (list: Task[], complete = true): string | undefined => unfinishedLine(list, complete, today);

  test('has every part', () => {
    const list = [...tasks(7, 'own'), ...tasks(5, 'own', old), ...tasks(3, 'above'), ...tasks(41, 'other', old), ...tasks(30, 'own', none)];
    const line = '12 here, 5 of them untouched for 14 days or more; 3 above; 41 in other projects.';
    assert.equal(says(list), `Unfinished tasks: ${line} 30 tasks here have no valid status.`);
    assert.equal(says(list, false), `Unfinished tasks: ${line} 30 tasks here have no valid status. Not all handoffs were read in time.`);
  });

  test('leaves out what is zero', () => {
    assert.equal(says([]), undefined);
    assert.equal(says([], false), undefined);
    assert.equal(says(tasks(2, 'own')), 'Unfinished tasks: 2 here.');
    assert.equal(says(tasks(2, 'above')), 'Unfinished tasks: 2 above.');
    assert.equal(says(tasks(2, 'other'), false), 'Unfinished tasks: 2 in other projects. Not all handoffs were read in time.');
    assert.equal(says([...tasks(1, 'own'), ...tasks(2, 'other')]), 'Unfinished tasks: 1 here; 2 in other projects.');
    assert.equal(says(tasks(2, 'own', none)), '2 tasks here have no valid status.');
    assert.equal(says(tasks(1, 'own', none), false), '1 task here has no valid status. Not all handoffs were read in time.');
  });

  test('counts neither closed nor standing work, nor tasks without a status elsewhere, and a day more or less matters', () => {
    const closed = (['done', 'dropped'] as const).flatMap((status) => tasks(1, 'own', { status }));
    assert.equal(says([...closed, ...tasks(1, 'own', { standing: true }), ...tasks(1, 'other', none), ...tasks(1, 'above', none)]), undefined);
    assert.equal(says(tasks(1, 'own', { date: '2026-03-07' })), 'Unfinished tasks: 1 here.');
    assert.equal(says(tasks(1, 'own', { date: '' })), 'Unfinished tasks: 1 here.');
  });
});
