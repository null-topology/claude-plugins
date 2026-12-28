/** The line about tasks nobody has closed, at the start of a session. */

import type { Group } from '../contract.ts';
import { daysUntouched, hasNoStatus, isUnfinished, type Task } from '../search/tasks.ts';

/** Days after which a task counts as untouched. */
const UNTOUCHED = 14;

/**
 * Counts the visible `tasks`; undefined when there is nothing to name. `complete` is false when the
 * database may be behind the files.
 */
export function unfinishedLine(tasks: readonly Task[], complete: boolean, today = new Date()): string | undefined {
  const open = tasks.filter(isUnfinished);
  const count = (group: Group): number => open.filter((task) => task.group === group).length;
  const untouched = open.filter((task) => task.group === 'own' && (daysUntouched(task, today) ?? 0) >= UNTOUCHED).length;
  const parts = [
    [count('own'), `here${untouched > 0 ? `, ${untouched} of them untouched for ${UNTOUCHED} days or more` : ''}`],
    [count('above'), 'above'],
    [count('other'), 'in other projects'],
  ].flatMap(([number, where]) => (number === 0 ? [] : [`${number} ${where}`]));

  const unknown = tasks.filter((task) => task.group === 'own' && hasNoStatus(task)).length;
  const sentences = [
    ...(parts.length > 0 ? [`Unfinished tasks: ${parts.join('; ')}.`] : []),
    ...(unknown > 0 ? [`${unknown} ${unknown === 1 ? 'task here has' : 'tasks here have'} no valid status.`] : []),
  ];
  if (sentences.length === 0) return undefined;
  // No "at least": a task that is counted may be closed in a file that was not read.
  return [...sentences, ...(complete ? [] : ['Not all handoffs were read in time.'])].join(' ');
}
