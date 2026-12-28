/** The line about tasks nobody has closed, at the start of a session. */

import type { Group } from '../contract.ts';
import { daysUntouched, hasNoStatus, isUnfinished, type Task } from '../search/tasks.ts';

/** Days after which a task counts as untouched. */
const UNTOUCHED = 14;

/**
 * Counts the visible `tasks`; undefined when there is nothing to name. `complete` is false when
 * handoffs may be missing in the database.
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

  const older = tasks.filter((task) => task.group === 'own' && hasNoStatus(task)).length;
  const sentences = [
    ...(parts.length > 0 ? [`Unfinished tasks: ${complete ? '' : 'at least '}${parts.join('; ')}.`] : []),
    ...(older > 0
      ? [`${complete || parts.length > 0 ? '' : 'At least '}${older} older ${older === 1 ? 'file here has' : 'files here have'} no status.`]
      : []),
  ];
  return sentences.length > 0 ? sentences.join(' ') : undefined;
}
