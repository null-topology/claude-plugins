/**
 * What the environment says about the memory. An empty variable counts as unset: the MCP
 * configuration hands on `${NAME:-}`, which is empty when the user has not set it.
 */

export interface Settings {
  /** SEAMLESS_MEMORY=off: store, download, hint and count nothing. */
  readonly off: boolean;
  /** $HOME, cleaned; '/' when unset, as in handoff-paths.sh. */
  readonly home: string;
  /** The session's startup directory, cleaned. */
  readonly start: string;
  /** Where the database lives; undefined when neither SEAMLESS_DATA_DIR nor HOME says so. */
  readonly dataDir: string | undefined;
  /** SEAMLESS_HANDOFF_DIR, cleaned. */
  readonly handoffDir: string | undefined;
  /** AGENT_WORKING_DIR, cleaned. */
  readonly agentDir: string | undefined;
  /** SEAMLESS_SEARCH_ROOT, cleaned. Whether it counts is decided in scope.ts. */
  readonly searchRoot: string | undefined;
  /** SEAMLESS_ANCESTORS=0: only the session's own level and deeper. */
  readonly limited: boolean;
}

export type Environment = Readonly<Record<string, string | undefined>>;

/**
 * An absolute path without empty, "." or ".." segments and without a trailing slash. Lexical, as
 * clean_path in handoff-paths.sh: the path need not exist, and links are not resolved.
 */
export function cleanPath(path: string): string {
  const kept: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') kept.pop();
    else kept.push(segment);
  }
  return `/${kept.join('/')}`;
}

/** Whether cleaned path `path` is `parent` or lies below it. */
export function isWithin(path: string, parent: string): boolean {
  return path === parent || path.startsWith(parent === '/' ? '/' : `${parent}/`);
}

/** Where the database lives when SEAMLESS_DATA_DIR says nothing else. */
export const defaultDataDir = (home: string): string => cleanPath(`${home}/.local/share/seamless`);

/**
 * Settings of a session that started in `start`. A relative `start` is taken from the current
 * directory, a relative handoff directory or search root from `start`, a relative data directory
 * from $HOME, so that every session of the user means the same one.
 */
export function readSettings(env: Environment, start: string): Settings {
  const home = env['HOME'] ?? '';
  const cleanStart = cleanPath(start.startsWith('/') ? start : `${process.cwd()}/${start}`);

  const resolve = (value: string | undefined, base: string): string | undefined => {
    if (!value) return undefined;
    if (value.startsWith('/')) return cleanPath(value);
    if (value === '~' || value.startsWith('~/')) return cleanPath(home + value.slice(1));
    return cleanPath(`${base}/${value}`);
  };
  const agentDir = env['AGENT_WORKING_DIR'];

  return {
    off: env['SEAMLESS_MEMORY'] === 'off',
    home: cleanPath(home),
    start: cleanStart,
    dataDir: resolve(env['SEAMLESS_DATA_DIR'], home) ?? (home === '' ? undefined : defaultDataDir(home)),
    handoffDir: resolve(env['SEAMLESS_HANDOFF_DIR'], cleanStart),
    // handoff-paths.sh does not expand "~" here.
    agentDir: agentDir ? cleanPath(agentDir.startsWith('/') ? agentDir : `${cleanStart}/${agentDir}`) : undefined,
    searchRoot: resolve(env['SEAMLESS_SEARCH_ROOT'], cleanStart),
    limited: env['SEAMLESS_ANCESTORS'] === '0',
  };
}
