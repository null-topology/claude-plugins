/** What goes in and out of the hook. */

/** The fields of a hook event the memory uses. They come from outside: check before use. */
export interface HookEvent {
  readonly hook_event_name?: unknown;
  readonly cwd?: unknown;
  /** SessionStart */
  readonly source?: unknown;
  /** PostToolUse */
  readonly tool_name?: unknown;
  readonly tool_input?: { readonly file_path?: unknown } | null;
}

export interface HookOutput {
  /** For the session: additionalContext. */
  readonly context?: string;
  /** For the user: systemMessage. */
  readonly message?: string;
}
