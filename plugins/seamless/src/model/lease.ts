/** One process on the system at a time for a job. A lease nobody renews runs out by itself. */

import type { DatabaseSync } from '../store/sqlite.ts';

/** `vectors`: fills the table `vector`. `model`: downloads the model. */
export type LeaseName = 'vectors' | 'model';

/** Milliseconds. Longer than a slow machine needs for one batch of the longest texts. */
export const LEASE_MS = 60_000;

/** Takes the lease, or renews it for the same holder. To be called inside `write`. */
export function holdLease(db: DatabaseSync, name: LeaseName, holder: string): boolean {
  const now = Date.now();
  // A lease that ends later than any could was made before the clock went back.
  const { changes } = db
    .prepare(
      `INSERT INTO lease (name, holder, until) VALUES (?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, until = excluded.until
       WHERE lease.holder = excluded.holder OR lease.until <= ? OR lease.until > excluded.until`,
    )
    .run(name, holder, now + LEASE_MS, now);
  return Number(changes) === 1;
}

/** Gives the lease back if `holder` has it. To be called inside `write`. */
export function freeLease(db: DatabaseSync, name: LeaseName, holder: string): void {
  db.prepare('DELETE FROM lease WHERE name = ? AND holder = ?').run(name, holder);
}
