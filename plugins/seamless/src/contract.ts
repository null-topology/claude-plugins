/** Names and shapes that every part of the memory shares. */

/** The sentence lists of a handoff, in the order of the front matter. */
export const LABELS = ['subject', 'need', 'work', 'setting', 'finding', 'decision'] as const;
export type Label = (typeof LABELS)[number];
export type Lists = Record<Label, string[]>;

export const STATUSES = ['active', 'frozen', 'done', 'dropped'] as const;
export type Status = (typeof STATUSES)[number];

/** Where a handoff directory lies, seen from a session. */
export type Group = 'own' | 'above' | 'other';
export const GROUPS: readonly Group[] = ['own', 'above', 'other'];

/** A handoff file as the parser reads it. A missing text is ''. */
export interface Handoff {
  /** The front matter's date, else the date in the file name, else ''. */
  readonly date: string;
  readonly status: Status | '';
  readonly task: string;
  readonly ticket: string;
  readonly started: string;
  readonly previous: string;
  readonly next: string;
  readonly standing: boolean;
  /** The H1 without its mark. */
  readonly title: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly related: readonly string[];
  readonly keyPoints: readonly string[];
  readonly lists: Readonly<Lists>;
  /** Everything after the front matter, the H1 included. */
  readonly body: string;
}

/** One row of the table `handoff`, with its directory's path. */
export interface HandoffRow {
  readonly id: number;
  readonly path: string;
  readonly dir: string;
  readonly file: string;
  readonly date: string;
  readonly status: Status | '';
  readonly task: string;
  readonly ticket: string;
  readonly started: string;
  readonly previous: string;
  readonly next: string;
  readonly standing: boolean;
  readonly title: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly related: readonly string[];
  /** Hash of the file's content alone: equal in two clones of one repository. */
  readonly contentHash: string;
}

/** The embedding model that fills the table `vector`. */
export const MODEL_ID = 'gte-small-q8-5927d17';
export const DIMENSIONS = 384;

/**
 * Closeness from which an earlier task is offered as a hint. Between projects equally close tasks
 * help less often: from 0.85 about a third of such hints were useful, from 0.87 two thirds or more.
 */
export const HINT_CLOSENESS: Readonly<Record<Group, number>> = { own: 0.85, above: 0.85, other: 0.87 };

/**
 * Closeness from which a handoff answers a query. The answer to a question was at 0.83 or more, the
 * nearest handoff to a question about something else never above 0.81.
 */
export const SEARCH_CLOSENESS = 0.82;
