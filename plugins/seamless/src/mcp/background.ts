/**
 * What the server does while nobody asks: takes in the handoffs the hooks had no time for, gets the
 * model, adds missing vectors. It runs in the process that answers the tools, so it never keeps the
 * event loop for more than a moment, and never keeps the database open.
 */

import { setTimeout as sleep } from 'node:timers/promises';
import type { downloadModel, modelReady } from '../model/files.ts';
import type { fillVectors } from '../model/client.ts';
import { resolveScope, todayGroup } from '../scope.ts';
import type { Settings } from '../settings.ts';
import { recordFailure } from '../store/directory.ts';
import { openStore } from '../store/store.ts';
import { catchUp, knownDirectories } from '../store/sync.ts';

/** Milliseconds from one round to the next. */
const ROUND_MS = 60_000;
/** Milliseconds a slice of the catch-up may take at first. */
const SLICE_MS = 50;
const LONGEST_SLICE_MS = 800;
/** Milliseconds a slice waits for the lock. The tools may wait longer: somebody asked them. */
const LOCK_MS = 50;
/** Milliseconds between two slices, for tool calls and for other processes. */
const PAUSE_MS = 10;
const PAUSE_WHEN_LOCKED_MS = 200;
/** Slices in a row that got nothing done, after which the rest waits for the next round. */
const MOST_IDLE = 8;
/** Milliseconds for one call; the worker stays loaded that long at most. */
const FILL_MS = 60_000;

export interface Work {
  /** The session's handoff directories. */
  walk(): Promise<readonly string[]>;
  readonly modelReady: typeof modelReady;
  readonly downloadModel: typeof downloadModel;
  readonly fillVectors: typeof fillVectors;
}

export interface Background {
  /** Does one round, of which the first has the most to do. Never throws. */
  round(): Promise<void>;
  /** Whether all handoffs have been taken in that were there at the start. */
  caughtUp(): boolean;
}

export function backgroundWork(settings: Settings, work: Work): Background {
  const scope = resolveScope(settings);
  /** The directories still to be taken in; undefined before the walk. */
  let left: string[] | undefined;
  let modelIsWhole = false;
  const round = async (): Promise<void> => {
    try {
      // Before anything else in the directory is looked at: it may be another system's.
      const opened = openStore(settings);
      if (opened.state !== 'open') return;
      let known: string[] = [];
      try {
        // In a large tree the walk may end before it comes to these.
        if (!left) known = knownDirectories(opened.db).filter((dir) => todayGroup(scope, dir) !== undefined);
      } finally {
        opened.db.close();
      }

      left ??= [...new Set([scope.location, ...known, ...(await work.walk())])];
      await takeIn(settings, left);
      // `modelReady` goes by the sizes alone, and a worker ends at once when the content is wrong.
      if (!modelIsWhole || !work.modelReady(settings)) modelIsWhole = (await work.downloadModel(settings)) === 'ready';
      if (modelIsWhole) while (((await work.fillVectors(settings, FILL_MS)) ?? 0) > 0);
    } catch (error) {
      recordFailure(settings, error);
    }
  };
  return { round, caughtUp: () => left?.length === 0 };
}

/** Rounds until the process ends, which they do not keep alive. */
export async function keepWorking(round: () => Promise<void>): Promise<never> {
  for (;;) {
    await round();
    await sleep(ROUND_MS, undefined, { ref: false });
  }
}

/** Stores what is new or changed in `dirs` and takes the directories off the list that are done. */
async function takeIn(settings: Settings, dirs: string[]): Promise<void> {
  let slice = SLICE_MS;
  for (let idle = 0; dirs.length > 0 && idle < MOST_IDLE; ) {
    const opened = openStore(settings);
    if (opened.state !== 'open') return;
    let result;
    try {
      opened.db.exec(`PRAGMA busy_timeout=${LOCK_MS}`);
      result = catchUp(opened.db, dirs.slice(0, 1), Date.now() + slice);
    } finally {
      opened.db.close();
    }
    if (result.complete) dirs.shift();
    if (result.complete || result.stored > 0) {
      idle = 0;
    } else {
      idle++;
      // A slice looks at the files from the first one again, and in a large directory the known ones
      // alone may take longer than it lasts.
      slice = Math.min(slice * 2, LONGEST_SLICE_MS);
    }
    await sleep(idle > 0 ? PAUSE_WHEN_LOCKED_MS : PAUSE_MS, undefined, { ref: false });
  }
}
