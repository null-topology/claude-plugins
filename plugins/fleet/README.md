# fleet

A fleet of executor subagents, one per model, with the reasoning effort passed as a named level on
each call (none for a model without effort control), plus the guard that keeps them inside a
policy written in one place.

## What it ships

- `agents/<model>.md` — the fleet, generated from the shipped rules (`fleet.default.json`): one
  file per model those rules mention, named by the model's id (`claude-opus-5-5`, `gpt-6.2-sol`,
  `claude-haiku-5-5`, ...). Each file fixes a model in its frontmatter and carries no effort: the
  caller passes a named `effort` on every Agent call, except to a model without effort control,
  which takes none, and the guard checks it. No hooks, no rules
  — those live elsewhere. The repository ships every agent of the shipped rules; an installed
  copy keeps only the ones your rules can reach (see [Registered agents](#registered-agents)).
- `models.json` — benchmark data, nothing more: per model its id, name, vendor and a dated
  benchmark snapshot per measured effort (`null` where a figure is not published,
  `"provisional": true` on a model whose figures the source marks as preliminary, for example a
  re-run pending or a cost that does not yet include a pricing tier; the reason is in the
  benchmark run's evidence ledger), and, on a model whose vendor states a subscription plan
  allowance that differs from its API price, a `plan` object (`usage_multiple`, `statement`,
  `plans`, `source`). It feeds the agent descriptions and the benchmark reference.
  It does not decide which models the fleet has or which efforts they take; the rules file does
  (see [The fleet](#the-fleet)). A model it describes that the rules do not mention gets no
  agent. Its format is the one the benchmark tooling writes.
- `scripts/generate-agents.sh` — regenerates `agents/*.md` from `fleet.default.json` and
  `models.json`, then rewrites the benchmark reference under
  `skills/selecting-subagent-model/references/`: the table, the escalation ladder and the
  substitutions derived from it, for the models the shipped rules mention and the efforts they
  give them. Its output is committed; the plugin ships files, not a build step. With
  `--rules <file>` it only narrows `agents/` to what that rules file reaches, with the levels that
  file gives, and leaves the reference alone. A run is all or nothing up to its install: under a
  lock it reads one copy of `models.json` and of the rules file, checks the copies, and renders
  every agent and the reference into a staging directory before it touches anything. A models
  file that is not one JSON object with a snapshot and a non-empty `models` array, a figure
  (`index`, `usd`, `tps`) that is not a number or null, a `usd` of zero, a `provisional` or
  `usd_estimated` that is not a boolean, a `plan` whose `usage_multiple` is not a positive number,
  whose `statement` or `plans` is empty or whose `source` is not one `https://` address, an
  unknown effort rung, an empty name, a name or
  snapshot string holding a control character or line break, or a model id that does not start
  with a letter or that YAML would read as a boolean (`yes`, `off`, `null`, ...) changes nothing
  (exit 3). A `default` rung beside named ones in `models.json` is one more measured point, not
  an error. A rules file changes nothing (exit 3) when it is invalid, mentions a model id of that
  last kind or two model ids that differ only in case (one file on a case-insensitive file
  system, the macOS default), gives a model an effort entry other than `low`, `medium`, `high`,
  `xhigh`, `max` and `default`, gives a model `default` beside named levels, or, for the full
  run, mentions no model; so does a failure while rendering (exit 1). The reference is
  installed last, with one rename, after the agents. Each agent's `description` is
  written as a double-quoted YAML string, so a name such as `Fable: 5.1`, `# one` or `*star`
  parses as written. Per the Claude Code subagents documentation, a plugin subagent whose
  frontmatter does not parse still loads, under its file name; the check it names for frontmatter
  that does not parse is `claude plugin validate <dir>` (Claude Code v2.1.233 or later).
- `fleet.default.json` — the default rules, and with them the shipped fleet: every model they
  mention. On the first session start the plugin copies it to
  `~/.claude/plugins/data/fleet-<marketplace>/fleet.json` and reads it from there; that copy is
  yours to edit and plugin updates never touch it. Every model id it mentions is described in
  `models.json`.
- `scripts/subagent-guard.sh` — the guard, a `PreToolUse` hook on `Agent|Bash|Skill|Workflow`
  declared in the plugin's `hooks.json`, which declares it a second time, with the argument `mcp`,
  on `^mcp__.*$` for MCP tool calls (see [MCP tool lists](#mcp-tool-lists)). It tells the caller
  from the hook payload: an
  empty `agent_id` means the main session, whatever `agent_type` says (the main session carries
  one when it runs as `claude --agent <name>`). Otherwise a fleet `agent_type` resolves to its
  definition or, when that file is gone, to a model the rules in force mention, and its model is
  the row the rules are keyed by. A fleet caller whose model the rules in force no longer mention
  (the rules changed while it ran) is refused whatever it calls, its definition on disk or not. A
  type with the plugin's prefix (`fleet:`, compared trimmed and case-insensitively, so `Fleet:`
  and ` FLEET:` are the same prefix) that resolves to neither is refused, and a type with another
  plugin's prefix is not a fleet agent. Anything else
  is a built-in subagent and passes, once the rules have been read: when they cannot be, a type
  without a definition cannot be told from a fleet agent whose file is gone, and the call is
  refused. A payload that is not one JSON object, or whose `tool_input` is not an object, is
  refused, and the guard exits 0 or 2 on every path. An Agent call to a
  fleet agent, from the main session or from a fleet agent, must pass `effort` as a level the
  rules give that model (see [The call's effort](#the-calls-effort)). The same script is the
  `SubagentStart` hook that hands a starting fleet agent its denylists and, while an MCP list is
  set, the summary of the MCP tool lists. Needs `jq`.
- `scripts/fleet-rules.sh` — the rule readers, the rules-file validity test, the fleet models and
  their levels, and the agent-type resolution, sourced by the guard, the generator, the sync and
  the brief check, so all of them read the rules and tell a fleet agent the same way.
- `scripts/mcp-policy.sh` — the MCP tool policy, sourced by the guard, the brief check and the
  sync: rule validation and matching, the global lists, the reader of the per-spawn block, the
  binding of a call to the briefs of the agents above it, the evaluation and the text of the
  summary both start contexts carry. Needs `jq`.
- `scripts/sync-agents.sh` — the `SessionStart` and `FileChanged` hook that seeds the rules file
  on startup, keeps `agents/` to what the rules reach, watches the rules file and tells each
  session when its agent list is out of date. At every session start it also adds the summary of
  the MCP tool lists to the session's context, while a list is set or the lists are invalid (then
  as one warning line).
- `scripts/seed-rules.sh` — the one-time copy of the default rules, run by the sync on startup.
- `skills/selecting-subagent-model` — how to pick a model and effort for a task: the user's
  standing overrides first, then `references/task-routing.md` (the model family per class of
  work and task complexity, from independent benchmarks); `references/vendor-guide.md` there
  covers choosing between vendors and briefing each. Its result is `subagent_type:
  fleet:<model id>` plus `effort: <named level>`, and it instructs the caller to pass that named
  level on the call.
- `skills/delegating-task` — how to write the prompt for the agent that was picked, with worked
  examples under `examples/`.
- `scripts/delegation-contract.sh` — a second `PreToolUse` hook, on `Agent` only, that checks the
  shape of that prompt when the call targets a fleet agent, and the grammar of the MCP block the
  prompt may open with. Needs `jq` and `awk`.
- `tests/delegation/` — fixture tests for the hook alone and next to the guard and the generator.
- `tests/mcp/` — fixture tests for the MCP policy: `test_policy.py` for the matcher, the lists and
  the evaluation, `test_guard.py` for the guard's supervisor and the global lists at a call,
  `test_binding.py` for the per-spawn block and the binding to the agents above.
- `tests/sync/` — fixture tests for the sync, with the guard as the oracle for reachability.

## Why one file per model

A subagent's model can come from three places, in this order: the `model` parameter of the Agent
tool call, the `model:` key of the agent's frontmatter, or the process-wide
`CLAUDE_CODE_SUBAGENT_MODEL` variable. Only the frontmatter takes an arbitrary model id:

- the call-time `model` is a closed enum, `sonnet | opus | haiku | fable`. Nothing extends it,
  not an agent definition, not a model picker entry, and a `PreToolUse` hook that rewrites the
  call's input is checked against the same enum and rejected;
- the environment variable applies to every subagent of the process at once and is read at
  start-up, so it cannot pick a model per call.

So a model outside that enum is reachable in exactly one way: an agent definition that names it.
That is what the fleet is, one definition per model. The effort is not part of the definition:
the Agent tool takes an `effort` parameter, documented as one of
`lower | higher | low | medium | high | xhigh | max`, and a named level passed on the call was
observed to set the effort the subagent ran at, overriding an effort in the agent's frontmatter.
`lower` and `higher` were observed to have no effect. The tool passes a named level only when the
user or instructions such as a skill ask for it, so `fleet:selecting-subagent-model` instructs
the caller to pass the level it chose, and the guard refuses a call that does not (see
[The call's effort](#the-calls-effort)).

The files are dull on purpose: three frontmatter keys and a shared body. The rules file says which
models there are and at which efforts, `models.json` adds the benchmark figures, the generator
holds what does not vary, and adding a model is a rules entry plus one run of the generator, not a
hand-written definition. Each description lists the efforts the rules give the model, with the
benchmark figures `models.json` has for them, so the agent list shows what each level costs. A
model `models.json` does not describe gets a plain description: `Executor subagent on <id>.`,
the effort instruction with its levels, and no figures.

The shared body also says how the final report reaches the caller. A background subagent of an
interactive session hands its report over through the built-in `SubagentHandback` tool, and its
plain final text is discarded, while Claude Code's own subagent prompt says to return findings
directly as the final assistant message. GPT-6.2 Sol at effort low was observed to follow that
line and decline the tool, 2 runs of 2, even with the tool named in its brief. The body therefore
tells every fleet agent, of either vendor, to deliver the final report, blockers included, through
`SubagentHandback` whenever that tool exists, loading it with ToolSearch when it is deferred, and
reads the built-in line as carried out by that call; without the tool, the report is the final
message. With the body line, GPT-6.2 Sol at effort low delivered its report through the tool in
one trial of one (2026-11-22), with a brief that did not name the tool; one trial is not a rate.
Built-in agents do not get this line.

The guard is not in the agent files either, and not by choice: `hooks:` in the frontmatter of
an agent shipped by a plugin is ignored (the loader says so at startup). The plugin's own
`hooks.json` hooks do run inside subagents, and the payload there names the agent type, which is
all the guard needs.

A model with no effort control (Claude Haiku 4.5, which a user's rules may still carry; the shipped
rules no longer do) is listed in the rules with `["default"]` alone. A call to it passes no
`effort`.

### Adding a model

1. Mention it in `fleet.default.json` with the efforts it may be called at, in `main.fleet` or in
   the rows of the callers that may start it (and give it a row of its own if it may start
   others). For an installed plugin, mention it in your own `fleet.json`: that file decides the
   fleet of your sessions.

   Mind `main.fleet` when it is empty, as shipped: empty, it lets the main session start every
   fleet model, and one entry turns it into an allowlist of that one model. To add a model
   without narrowing the main session, either mention it only in `rules`, for example as a
   caller key with an empty row (`"rules": {"new-model": {}}`: the main session may start it at
   any named level, and it may start nothing) or in the rows of the callers that may start it, or
   list every model the main session may start in `main.fleet`, the new one included. `rules`
   works the same way: while it is empty every fleet agent may start every fleet model, and its
   first entry narrows that too.
2. Add its benchmark figures to `models.json` if you have them; without them its description is
   the plain one and the reference leaves it out. The shipped rules mention only models
   `models.json` describes.
3. Run `sh scripts/generate-agents.sh` and review the diff under `agents/` and `references/`.
4. Agent definitions load at session start; start a new session.

## The rules file

### The fleet

The rules file in force is the only place that says which models the fleet has and at which
efforts; there is no separate list. The fleet is every model the file mentions: the keys of
`main.fleet`, the keys of `rules` (the callers) and the keys of every row of `rules`. Each gets
one agent, named by its id; a model the file does not mention gets none and is refused as a
target, even when `models.json` describes it. An effort entry is one of the strings `low`,
`medium`, `high`, `xhigh`, `max` and `default`, written exactly so. A model's levels are all the
entries listed for it anywhere in `main.fleet` and the rows:

- named levels (`low`, `medium`, ...): a call to it passes one of them;
- `["default"]` alone: a model without effort control, a call passes no `effort`;
- `default` beside named levels is a configuration error: the generator leaves `agents/` as it is
  (exit 3, and the sync says so) and the guard refuses every call to that model;
- any other entry (`lower`, `higher`, `ultra`, a string holding a line break, a number) is a
  configuration error the same way: it is never a level, and the error names the model and the
  entry;
- none at all (a model named only as a caller, or only with empty lists): it takes any named
  level, which a call can use only where the section that applies is empty and so allows every
  pair, in practice from the main session while `main.fleet` is empty.

A rules file that mentions no model (`{}`, `null`, only the denylists) has an empty fleet. The
shipped default mentions only models `models.json` describes.

### Sections

Every section is optional. `main.fleet`, `main.builtin_agent_models` and `rules` are allowlists:
missing or empty, they allow everything (for `main.fleet` and `rules`, every fleet model at its
levels); non-empty, they allow only what they list.
`disallowed_skills` and `disallowed_commands` are denylists: what they list is refused, and an
empty list refuses nothing. `allowed_mcp_tools` and `disallowed_mcp_tools` are an allowlist and a
denylist of the same kind for MCP tools: missing or empty, the first restricts nothing and the
second refuses nothing.

```json
{
  "main": {
    "fleet": {
      "gpt-6-astra": ["low"],
      "gpt-6-luna": ["medium", "high", "xhigh", "max"]
    },
    "builtin_agent_models": ["opus", "fable"]
  },
  "rules": {
    "gpt-6.1-sol": {
      "gpt-6-luna": ["medium", "high", "xhigh", "max"],
      "claude-haiku-4-5": ["default"]
    }
  },
  "disallowed_skills": ["code-review", "ultrareview", "simplify", "security-review"],
  "disallowed_commands": ["sudo", "doas", "claude"]
}
```

The fleet of this example is `gpt-6-astra` (level `low`), `gpt-6-luna` (`medium` to `max`),
`gpt-6.1-sol` (a caller only, so no levels) and `claude-haiku-4-5` (`default`). Nothing here can
start a sol agent, and only a sol agent could start haiku, so the sync registers neither (see
[Registered agents](#registered-agents)); the guard would refuse both.

- `main` — the main session, unrestricted by default.
  - `fleet`: fleet agents it may spawn, model → the efforts a call to it may pass.
  - `builtin_agent_models`: the `model` values it may pass to a built-in agent
    (`general-purpose`, `Explore`, `Plan`, ...). The Agent tool accepts only the aliases `sonnet`,
    `opus`, `haiku`, `fable`. A call without `model` runs on the session model and always passes.
    The call's value must equal one entry exactly; every entry must be a string, and any other
    entry (`null`, a number) is a configuration error that refuses every call with a `model`.
- `rules` — fleet subagents: caller model → callee model → efforts the caller may request. A
  caller with no row may spawn nothing. Built-in agents are not fleet agents and are never
  reachable from a fleet subagent while this section is non-empty. The shipped default lets each
  model call the tiers below its own at every effort; trim it in your copy.
- `disallowed_skills` — skills a fleet subagent may not invoke, each compared with the call's
  skill exactly. The shipped entries fork the
  session onto a model of their own choosing and spawn their own agents, which would lift the
  subagent above its tier; add any skill here for any reason.
- `disallowed_commands` — commands a fleet subagent may not run from Bash. Each entry is matched
  literally, as a whole word or phrase in the command line: `rm -rf` refuses `rm -rf x` and not
  `rm -r x`, and a character such as `.` or `(` is itself, not a pattern. `claude` is listed
  because a nested session would start with none of these rules.
- `allowed_mcp_tools` and `disallowed_mcp_tools` — the global MCP tool lists of fleet subagents, a
  list of rules each, both `[]` in the shipped default. A missing key or `null` reads as `[]`. While
  no allow rule is in force, every MCP tool that no deny rule matches is allowed; an empty deny
  list refuses nothing. A list holds at most 256 rules, each a string of 1 to 256 bytes (the form
  of a rule is in [MCP tool lists](#mcp-tool-lists)). A list of another type, an entry that is not
  a valid rule (a `null` entry too, unlike in the two denylists above) or more than 256 rules makes
  both lists invalid, never truncated: every MCP call of a fleet subagent is then refused with
  `FLEET_MCP_ERROR: invalid MCP rules in <path>` until the file is fixed, and the start contexts
  say so. The rest of the rules file is not affected.

An entry of `disallowed_skills` or `disallowed_commands` is a string; a `null` entry denies
nothing, and any other entry (a number, a list) is a configuration error that refuses every call
that reads that list.

Regardless of the sections, a fleet subagent may never pass `model` to the Agent tool (the model
belongs to the agent definition) and may not use `Workflow`. A refusal names what the caller may
do instead, read from the rules file.

The format of this file did not change when the fleet moved from one agent per model and effort
to one agent per model: each list still names the efforts a caller may request, and now the call
names one in its `effort` parameter instead of picking an agent that fixed it. Nor did it change
when the file became the source of the fleet: the models and levels are read from the sections
above, with no list of its own.

### The call's effort

Every Agent call to a fleet agent, from the main session or from a fleet agent, is checked against
the target model's levels in the rules (see [The fleet](#the-fleet)) before the pair is
authorized, and also when the section that applies is empty and so allows every pair:

- a model the rules do not mention is refused, whatever definition the session lists;
- a model with named levels needs `effort` set to one of them. A missing effort is refused (the
  agent would run at whatever effort it inherits, which no rule was asked about), and so are
  `lower` and `higher`, and any value that is not one of that model's levels, so a typo does not
  pass for a level;
- a model the rules give no levels takes any named level (`low`, `medium`, `high`, `xhigh`,
  `max`), still by name and still refusing a missing or relative effort;
- a model the rules give only `default` refuses any `effort`; the call leaves it out;
- a model the rules give `default` beside named levels, or an effort entry that is not one of
  the six words, refuses every call as a configuration error until the rules are fixed;
- a fleet agent type given a `model` is refused before anything else, also while the section
  that applies is empty;
- the pair (model, the named level, or `default`) is then authorized exactly as before: against
  `main.fleet` from the main session, against the caller model's row in `rules` from a fleet
  agent.

A refusal for a missing, relative or off-level effort, or for an effort given to a model that
takes none, is one the caller corrects and calls again. When the section that applies
(`main.fleet` from the main session, the caller's row from a fleet agent) lists the model, the
refusal lists the levels that section allows, which may be fewer than the levels the agent's
description names, so the corrected call does not land on a refusal of the pair. A level of the
model that the section does not allow is refused for good. Where the section allows the model no
level at all (it lists the model with `[]` or not at all, or the caller has no row, while
`main.fleet` or `rules` is non-empty), the call gets that final refusal straight away, whatever
effort it passed, and no levels are offered.

The caller's own effort plays no part: rules are keyed by the caller's model. Calls from a
built-in subagent are not governed, as before.

A fleet agent learns both denylists when it starts: the `SubagentStart` hook adds them to its
context, read from the rules file in force at that moment, so the agent does not try what would be
refused. A refused skill closes only that skill: the agent carries on with its other tools and
skills. A step that needs a refused command is a blocker the agent reports. Built-in agents get
nothing.

To read the rules from somewhere else, set `FLEET_RULES` to the file's path. It must exist: when
it does not, the guard refuses every call it matches rather than falling back to another file.

The rules file must hold exactly one JSON document, an object (`null` reads as an empty object).
An empty or whitespace-only file, a file with several documents, a top-level array or string, and
text that is not JSON are all invalid. An invalid file is refused the same way wherever the guard
reads the rules: every checked call is refused with a message that the rules file is invalid, and
a fleet agent that starts meanwhile gets the error shown to the user instead of its limits; the
main session's calls other than `Agent` still pass. A subagent whose type has no definition and
no other plugin's prefix (a built-in one, or a fleet agent whose file is gone) is refused too:
without the rules the two cannot be told apart. The guard, the generator and the sync share
this one test (`fleet_rules_valid` in `scripts/fleet-rules.sh`).

The guard reads the rules file once per call: it copies the file to a private temporary file,
checks that copy and answers every question from it, so a file saved or removed while it decides
cannot change the answer halfway. A section of the wrong type (a denylist that is a string, a
`main` that is a list, an allowlist such as `main.fleet` or `rules` that is `""`, `0` or `false`)
makes its query fail, and a failed query refuses the call with a message that the rules could not
be read; it never reads as an empty list, so it never opens an allowlist. Only a missing (or
`null`) allowlist, an empty object or an empty list counts as empty. The sync reads the rules the
same way: a query its closure needs that fails leaves `agents/` as it is (exit 3 from the
generator), and the session is told like for any invalid rules file.

## Registered agents

The session's agent list shows only the fleet agents your rules can reach. On every session
start (startup, resume, clear, compact, fork) and whenever the rules file changes,
`scripts/sync-agents.sh` runs `generate-agents.sh --rules <file>`, where the file is
`<data-dir>/fleet.json`, or the shipped default while that is missing (`FLEET_RULES` is not
synced; see below). That renders one agent per model that file mentions (see
[The fleet](#the-fleet)), its description naming the levels that file gives, keeps those the
guard would let someone start, and deletes the rest from the installed plugin's `agents/`.
"Someone" is the main session through `main.fleet`, then, model by model, every agent it can
reach through `rules`. A model's agent is reached when the section lists one of that model's
levels for it. The readers are the guard's own (`scripts/fleet-rules.sh`), so the reading is the
same:

- an empty or missing allowlist allows every fleet model, a model with no levels too;
- a model listed with an empty list is reached by nothing through that section;
- a model the file does not mention gets no agent, whatever `models.json` describes; a file that
  mentions no model empties `agents/`;
- a missing data-directory file falls back to the shipped default.

Only `agents/` changes; the benchmark reference stays as shipped. A file is written only when it
is missing or differs, so a sync with nothing to change writes nothing to `agents/` and says
nothing.

- **`FLEET_RULES`.** The installed `agents/` is shared by every session of that plugin version,
  so a session with `FLEET_RULES` set does not narrow it to its own file and watches nothing for
  it; its context says so at session start. The guard still applies `FLEET_RULES` to every
  checked call of that session, so a listed agent the file does not allow is refused.
- **Watching.** The hook hands Claude Code a `watchPaths` list: `<data-dir>/fleet.json`, plus the
  shipped default while that is the file in force. Saving the file fires `FileChanged`, and the
  sync runs again. Every `SessionStart` source syncs, for two reasons. The hooks documentation
  does not say whether a later `SessionStart` keeps an earlier watch list. And an edit made while
  no session was watching is picked up on the next start. A sync costs about a second.
- **Taking turns.** The generator changes `agents/` only while it holds a lock
  (`agents/.sync.lock`), from copying `models.json` and the rules to the last deletion, and it
  writes the whole new set before deleting anything. Syncs from several sessions therefore run
  one after another; the last one leaves the set its rules reach, never an empty or mixed one. A
  `models.json` saved during a run does not reach that run: it reads only the copy it took, so
  the agents and the reference come from one version of the file. A lock whose holder has exited,
  or that is older than two minutes, is broken; a run refreshes the lock's age once it has
  rendered, and a run whose lock was broken and taken over meanwhile installs nothing (exit 75).
  A run that waits 20 seconds (`FLEET_SYNC_LOCK_WAIT`) without getting the lock changes nothing,
  and its session is told the sync was skipped as busy. Temporary files an interrupted run left
  in `agents/` or beside the reference are removed by the next run.
- **Reloading.** Agent definitions load at session start. When the agent set differs from the
  one a session was last told about, that session gets a notice with the counts and
  `Run /reload-plugins`; until then it keeps the list it loaded. The hook keeps, per session, the
  set it last told it about (`<data-dir>/sessions/<session_id>`), so every session watching the
  file hears of a change, also those whose own run found the directory already synced by
  another session. A session that has just loaded `agents/` (startup, resume, fork) compares
  with the directory as it found it; after a compaction it compares with its record. `/clear`
  starts a new session with a new session id, so it normally has no record and compares like a
  startup, with the directory as it found it (a record under that id, if one exists, is used).
  The accepted residual: when another session changed `agents/` before the clear, the cleared
  session is not told, the same as a startup after such a change.
  Every sync a session runs refreshes the age of its record (and of its missing-git stamp, below),
  and a session start prunes the records of sessions that have run no sync for thirty days, never
  its own. A session that finds no record of its own on a rules change or a compaction (pruned
  meanwhile, or never written) cannot tell which set it loaded, since another session may
  already have synced the directory; it gets one notice that its loaded set is unknown and
  `Run /reload-plugins`, and a record from then on.
- **Where the notice appears.** On `FileChanged` it is the hook's `systemMessage`. On
  `SessionStart` it is both the `systemMessage` and part of `additionalContext`, because the hooks
  documentation does not say whether `SessionStart` shows a `systemMessage`; from the context the
  assistant can pass it on. Without `jq` on `PATH` the hook cannot sync; it says so the same way
  (both fields on `SessionStart`, `systemMessage` on `FileChanged`).
- **After a plugin update.** An update installs a new versioned directory holding every agent
  of the shipped rules. The first session on it registers that set, its start-up sync narrows the
  directory to your rules (adding the agents of models only your rules mention), and the notice
  asks for `/reload-plugins`. Later sessions start with the synced set.
- **A broken rules or models file.** A rules file that is missing or invalid (see
  [The rules file](#the-rules-file): empty, several documents, not one JSON object) leaves
  `agents/` as it is, and the notice says so. The sync runs again when the file changes. An
  editor saving the file can leave it briefly empty or half-written; that must not wipe the
  fleet. So does a valid rules file the fleet cannot be read from: a section of the wrong type, a
  model id that cannot be an agent name, two ids that differ only in case, an effort entry that
  is not one of the six words, `default` beside named levels. A `models.json` that
  fails the generator's shape check leaves `agents/` as it is too; the notice says a fixed
  `models.json` is picked up at the next session start or rules change. A session whose record is behind the directory still gets a notice
  then, worded as "agents/ differs from the set this session loaded", since the directory does
  not follow the invalid file.
- **A convenience, not the enforcement.** Filtering decides only which agent types the session
  lists. The guard still checks every call against the rules in force, whatever is registered.
  - A fleet agent whose file a sync removed has no definition to resolve. That covers one that
    was running at the time and one its session loaded before the sync. The guard resolves it
    by name, a model id, against the models the rules in force mention and applies its model's
    row; as a target, its levels come from the same rules.
  - A type with the plugin's prefix that resolves neither way is refused, never passed as
    built-in. A type without the prefix whose definition is gone and whose model the rules no
    longer mention cannot be told from a built-in agent and passes as one. That holds only for
    rules that were read: when the rules are invalid or a query on them fails, such a type is
    refused instead. A type with another plugin's prefix is never a fleet agent.
- **A git checkout loaded with `--plugin-dir`.** The plugin root is the checkout, and git tracks
  `agents/` there. The sync leaves the directory alone (filtering it would show up as deleted
  files) and watches nothing; seeding still runs.
  - `FLEET_SYNC_AGENTS=1` syncs a checkout anyway. Run `sh scripts/generate-agents.sh` before
    committing to restore the full set.
  - `FLEET_SYNC_AGENTS=0` switches the sync off everywhere.
  - A checkout is a plugin root with a `.git` above it whose `agents/` git tracks, or any `.git`
    above it when git is not on `PATH`. In that second case the session's context says once that
    the sync was skipped because git could not be asked.

```sh
uv run tests/sync/test_sync.py --fleet-root . --shell /bin/sh
```

## The delegation brief

A spawned agent sees none of the caller's conversation, so the prompt has to carry the target,
the limits and the finish line. `fleet:delegating-task` tells the caller how to write it, and the
hook refuses an `Agent` call to a fleet agent whose prompt lacks the shape. A fleet agent is a
`subagent_type` the guard treats as one: a definition under `agents/` or a model the rules in force
mention (the hook gets the data directory to find them), prefixed or bare, or any type with the
plugin's prefix, so an agent a sync removed is still inspected. Calls to any other agent type, and
calls without a type, are not inspected, except that a prompt whose line 1 is `---` and whose line
2 starts with `allow:` or `deny:` is refused there (see [MCP tool lists](#mcp-tool-lists)). A
prompt to a fleet agent may open with such a block before its headings; the hook checks its
grammar and the form of each rule, and nothing else of it.

Required `##` sections, each once and nonempty: `Objective`, `Context and Evidence`,
`Scope Boundary`, `Acceptance Criteria`, `Return and Stop`. Optional, but unique and nonempty when
present: `Epistemic Boundary`, `Constraints`, `Additional Context`. The skill still expects
`Epistemic Boundary` unless every claim in the result is checked directly by the acceptance
criteria and all the data is in the brief; the hook leaves that judgment to the caller.
Spelling is exact, order is free, other headings are allowed. Headings inside code fences or HTML comments do not count, so a
brief wrapped in a fence is refused; a section holding only a rule, a subheading, an empty fence or
a comment is empty.

The hook is silent on success and never grants a permission: every other check still runs. A
refusal starts with `FLEET_DELEGATION_INVALID` and lists what is missing, empty or duplicated; the
caller fixes the brief from what it already knows and repeats the call. Two kinds of refusal may
be acted on that way, and no others: `FLEET_DELEGATION_INVALID`, and the guard's refusals of a
malformed effort (missing, relative, not a level of the model, or given to a model that takes
none; see [The call's effort](#the-calls-effort)). `FLEET_DELEGATION_ERROR` marks a malformed payload or a
missing dependency and is to be reported. Of the call, the hook reads the target and the prompt and
nothing else, and it reads the rules file only to tell whether the target is a fleet agent: it
opens no file the brief names, runs nothing, rewrites nothing and keeps no state.

```sh
uv run tests/delegation/test_contract.py --shell /bin/sh
uv run tests/delegation/test_integration.py --fleet-root . --shell /bin/sh
```

The tests use the Python standard library only and any Python 3.9+ runs them; the hook itself
never calls Python.

## MCP tool lists

Two lists in the rules file and an optional block at the head of a brief decide which MCP tools a
fleet subagent may call. The guard reads them at every MCP tool call. They are a guard for
cooperating agents and trusted local files, not a security boundary (see [Limits](#limits)).

### What is governed

- Calls to MCP tools, whose names start with `mcp__`, by fleet subagents. Built-in tools are not
  governed by these lists; `disallowed_commands` and `disallowed_skills` cover commands and skills.
- The main session and every subagent that is not a fleet agent pass.
- The lists are in the rules file as `allowed_mcp_tools` and `disallowed_mcp_tools`, both `[]` in
  the shipped default (see [Sections](#sections) for what a missing, empty or invalid list does).

### Rules

A rule is either a complete tool name, such as `mcp__hub__docs__search`, or a mask in which `*`
stands for any run of characters, none included; several `*` in a row count as one. Matching is
case-sensitive and covers the whole tool name. A rule is 1 to 256 bytes of letters, digits, `_`,
`.`, `*` and `-`, and starts with `mcp__` or `*`. There is no `?`, no regular expression and no
server shorthand: a whole server is the mask `mcp__<server>__*`. A mask without the closing `__`
reaches further than a server: `mcp__hub*` also matches every server whose name starts with `hub`,
such as `hub2`, and `mcp__hub__*` also matches a server named `hub_` and a server whose own name
begins with `hub__`. A tool name with a character outside printable ASCII is refused with
`FLEET_MCP_ERROR: invalid tool name`.

### The block for one spawn

A brief to a fleet agent may open with a block of rules for that spawn. Its allow rules join that
agent's own allow list and are not handed down to the agents it spawns; a fleet agent below it is
still held to what every fleet agent above it may call, so an agent whose allow list is not empty
narrows the fleet agents below it too (see [How a call is decided](#how-a-call-is-decided)). Its
deny rules also bind the fleet agents below it. The block is YAML-like front matter with a fixed
grammar:

```
---
allow:
  - "mcp__tickets__*"
deny:
  - "mcp__tickets__create_*"
  - "mcp__tickets__update_*"
---
## Objective
...
```

- Line 1 is exactly `---`; CRLF line endings are accepted.
- Then `allow:` and `deny:`, either or both, each at most once, in either order.
- Each key is followed by at least one line of exactly two spaces, `- ` and one double-quoted JSON
  string holding a valid rule.
- A line that is exactly `---` closes the block and ends in a line break. The task follows it.
- Nothing else is allowed inside: no comments, blank lines, inline lists or other keys. A key
  holds at most 256 rules, and a block that starts at line 1 is read within the first 520 lines
  of the brief. A block that does not start at line 1, a second block after the first included,
  is looked for separately, down to the first `## ` heading with no line limit, and refused.

For the agent that receives the brief, the `allow` rules of the block add to the global allow list
and its `deny` rules to the global deny list. The block belongs to the message that starts the
agent: the guard reads it from the agent's stored first message, the first record of its
transcript, at every MCP call, so a follow-up message cannot change it; spawn a new agent for other
lists. That transcript is a local file the plugin trusts (see [Limits](#limits)). The block works
for fleet agents only: a brief to any other agent type, or to none, whose line 1 is `---` and
whose line 2 starts with `allow:` or `deny:` is refused. A brief to a fleet agent that opens with
`---` for another purpose is refused too, as is a block that sits below other text but above the
first `## ` heading.

### How a call is decided

A call passes only when the calling agent and every fleet agent above it, up to the main session,
permit the tool; agents that are not fleet agents add nothing. An agent permits a tool when no rule
of the global deny list or of its own block's `deny` matches it, and the global allow list together
with its own block's `allow` is empty or holds a rule that matches it. A deny always wins, a deny
above binds every fleet agent below, and a grant reaches only the agent that received it, never
beyond its caller. A grant that a deny cancels, or that the caller lacks, is not an error at the
spawn: the call is refused when it is made.

The cases below take the global allow list `mcp__hub*` and an empty global deny list, unless a row
says otherwise.

| # | Block of the agent, or other setting / tool called | Result |
|---|---|---|
| 1 | none / `mcp__hub__docs__search` | passes: the global allow list matches |
| 2 | none / `mcp__mail__send` | refused: no allow rule matches |
| 3 | deny `mcp__hub__docs__search` / that tool | refused: the deny removes a tool the global list allows |
| 4 | deny `*__search` / `mcp__hub__wiki__search` | refused: the mask in the deny matches |
| 5 | allow `mcp__mail__read` / `mcp__mail__read` | passes: the allow adds to the global list |
| 6 | global deny `mcp__mail__*`; allow `mcp__mail__send` / `mcp__mail__send` | the spawn goes through, the call is refused: the deny wins |
| 7 | global deny `mcp__mail__send`; allow `mcp__mail__*` | `mcp__mail__read` passes, `mcp__mail__send` is refused at the call |
| 8 | both global lists empty; none / any MCP tool | passes: nothing is listed |
| 9 | both global lists empty; allow `mcp__mail__read` | only `mcp__mail__read` passes: it is the one allow rule in force |
| 10 | the parent's block denies `mcp__hub__docs__search`; the child has no block / that tool | refused: a deny above binds below |
| 11 | the parent was granted `mcp__mail__read`; the child has no block / `mcp__mail__read` | refused: the child's own allow set (the global list) lacks it; with the same grant in its own block it passes |
| 12 | a subagent that is not a fleet agent / any tool | not governed |
| 13 | both global lists empty; the parent's block allows `mcp__mail__read`; the child has no block | `mcp__mail__read` passes: the child's allow set is empty and the parent permits it; any other tool is refused by the parent's frame |

### Refusals

- `FLEET_MCP_DENIED: "<tool>": <reason>` names the rule that decided, each rule and tool quoted as
  JSON. The reason is one of: `the global rule "<rule>" denies it.`; `the deny rule "<rule>" of
  this agent's brief matches it.`; `the deny rule "<rule>" of the brief of agent <id> above matches
  it.`; `no allow rule matches it (global and this agent's brief).`; `no allow rule of agent <id>
  above matches it.` A second line follows: `The refusal is final: do not retry the call or reach
  the tool another way; report what needed it.`
- `FLEET_MCP_ERROR: <text>` marks a call that could not be checked, followed by `The tool is not
  available until this is fixed: do not retry the call or reach the tool another way; report the
  error.` The texts are `invalid MCP rules in <path>` (a global list is invalid), `invalid tool
  name`, `agent type missing` (the host's payload names a subagent without its type, so the guard
  cannot tell whether it is a fleet agent), `invalid transcript binding` (an unsafe agent id or
  transcript path, a path that holds a control character included, or metadata that names a type
  that is not a fleet agent's), `agent brief unavailable` (a missing, symlinked,
  oversized or wrongly shaped metadata file or transcript record), `agent ancestry unavailable` (a
  missing parent, a repeated id, more than 32 agents, no string `agentType`, or metadata whose
  `spawnDepth` is not a number or is over 1 while it names no agent above), `invalid agent
  brief` (the block of a fleet agent in the chain is invalid) and `the policy could not be
  evaluated`. The global deny list is checked before the agent's files are read, so a call that a
  global deny rule matches gets `FLEET_MCP_DENIED` whatever the state of those files.
- A brief refused at the spawn gets `FLEET_DELEGATION_INVALID` with a detail line that starts
  `MCP policy:`: `MCP policy: line <n>: <reason>.`, where the reason is `expected allow or deny`,
  `duplicate key`, `expected a double-quoted rule`, `invalid rule <json-string>`, `a key needs at
  least one rule`, `missing closing ---` or `the policy block must start at line 1`; `MCP policy:
  more than 256 rules, or a rule longer than 256 bytes.`; or `MCP policy: per-spawn rules work only
  for fleet agents.`
- A guard that does not finish within its 3 seconds ends the call with `Refused: the fleet guard
  did not finish within 3 seconds, so the call could not be checked.`

Nothing is hidden from an agent's context: a denied tool stays visible, and its call is refused
when made. The plugin generates no `disallowedTools` from these lists.

### What the plugin puts into contexts

A summary of the global lists goes into the context of a session when it starts and into the
context of a fleet agent when it starts, and only while a list is not empty or the lists are
invalid. In the second case it is one line saying that the MCP rules in the file are invalid or
could not be read, so that every MCP call of a fleet subagent is refused until the file is fixed.
When the rules file itself is missing or invalid, only the session gets that line: a fleet agent
gets no summary at its start, and the guard reports the rules file there as it does at every call
it checks. Otherwise it names the rules file in force, shows the two lists, and restates who is
governed, how a call is decided, the two rule forms, the block syntax and the chain rule. At most
4 rules of each list are shown and the rest are counted, with a pointer to the rules file; the
summary stays under 5,000 characters for a path of up to 1,600 bytes. It is made when the context
is made and is not refreshed when the file changes during the session, while enforcement reads
the file at every call. If the sync cannot make the session's summary, it reports `fleet: the
summary of the MCP tool rules in <path> could not be made.`

The summary holds the global lists only. An agent sees its own lists in its brief. It sees the
lists of the fleet agents above it only when its caller repeated them in its block; otherwise it
learns of them from a refusal, which names the agent and the rule. So an agent whose own brief
carries a block should repeat the rules that bind the agent it spawns in that agent's block, as
the `fleet:delegating-task` skill says.

### The delegation brief stays whole

The definition of every generated agent carries a standing instruction: the task message that
started the agent is its delegation brief, and it must never compress, summarize, truncate or
rewrite that message, even when asked to or when a tool lists it as a candidate. An agent whose
first message is transformed may no longer know its own lists. This is an instruction a model
follows, not a mechanism, and it was measured on one model at one effort level. Enforcement does
not depend on it, because the guard reads the stored
transcript, not what the agent holds in its context.

```sh
uv run tests/mcp/test_policy.py --fleet-root . --shell /bin/sh
uv run tests/mcp/test_guard.py --fleet-root . --shell /bin/sh
uv run tests/mcp/test_binding.py --fleet-root . --shell /bin/sh
```

## Limits

- The brief check looks at shape, not meaning: a brief naming the wrong account, or filled with
  `TODO`, passes. It covers the `Agent` tool only, not messages sent to an agent already running.
  It parses a small Markdown subset, not CommonMark.
- Agent definitions load at session start. The guard reads the rules file on every call, but a
  new, changed or removed agent file reaches a running session only through `/reload-plugins`
  or a new session. The first session after a plugin update lists every agent until then.
- Sessions share the installed `agents/` directory, and it follows the data-directory rules
  file only. A session with `FLEET_RULES` lists that set, not its own; the guard applies its own
  file to each call.
- `watchPaths` replaces a session's dynamic watch list. The documentation does not say whether
  each plugin keeps its own list, so another plugin that sets watch paths may replace the fleet's
  list, or the fleet may replace its.
- Editors that save by deleting and recreating the file can trigger two syncs, the first against
  the shipped default; the second puts the right set back.
- Plugin updates leave `fleet.json` alone, but `claude plugin uninstall` removes the plugin's
  data directory with it. Copy the file aside before uninstalling if the rules took work.
- Built-in subagents (`general-purpose`, `Explore`, forked skills, ...) are not governed when they
  are the caller: whatever they spawn or run passes, while the rules file can be read. Spawning them is governed on the caller's
  side — `main.builtin_agent_models` for the main session, and a fleet subagent cannot reach
  them at all while `rules` is non-empty.
- The benchmark figures in the agent descriptions and in the reference table are a dated
  snapshot from `models.json`, not live data.
- The guard checks the effort a call names; the effort the subagent then runs at is the host's
  doing. A named call-time level was observed to override an agent's frontmatter effort and
  `lower`/`higher` to change nothing; that is the extent of what was observed.
- Upgrading from 0.9.0: there an empty or denylist-only `fleet.json`, such as `{}`, allowed every
  model of `models.json`. From 0.10.0 the fleet is the models the rules file mentions, so such a
  file gives an empty fleet: the sync removes every agent and every call to a fleet agent is
  refused. Mention the models you use (see [Adding a model](#adding-a-model)), or start again
  from a copy of `fleet.default.json`.
- Agent type names changed in 0.10.0 from `<model>-<effort>` to `<model>`. A session still
  holding a definition loaded from an older version is refused when it calls or is called by an
  old `fleet:` type (the old name resolves to nothing) until it reloads.
- The command check is literal word and phrase matching over the command line. It stops a
  cooperating agent from drifting; it is not a security boundary.
- A rules file of 0 bytes or holding only white space is invalid, not an empty fleet: the guard
  refuses every checked call and the sync leaves `agents/` as it is, as for any invalid file (see
  [The rules file](#the-rules-file)). An empty fleet is written `{}` or `null`.
- The MCP tool lists guard cooperating agents and trusted local files; they are not a security
  boundary. They decide MCP calls and nothing else. An agent that also has a shell or a tool that
  writes files can get around them: it can rewrite its own transcript or metadata, change or
  remove the rules file (once `<data dir>/fleet.json` is gone, the shipped default with its empty
  lists is in force), edit the plugin's scripts, start a session of its own, which is a main
  session and not governed, or ask an agent that is not governed to make the call. Where the MCP
  access of an agent matters, keep such tools from it by the host's own means. A damaged file that
  still parses cannot be told from a valid one, and a tool name says nothing about what the tool
  does, so a tool that dispatches other tools, or a built-in tool that reaches the same service,
  is outside the policy.
- The main session, subagents that are not fleet agents and built-in tools are not governed by the
  MCP lists. An agent of a built-in type (`general-purpose`, `Explore` and the like) or of another
  plugin calls any MCP tool, a globally denied one included.
- Fleet has no inventory of MCP tools. A rule that matches nothing, a misspelled one included, is
  not reported, and neither is a grant that can never work.
- The binding of a call to the briefs above it reads the host's transcript layout: the metadata
  file `agent-<id>.meta.json` and the transcript `agent-<id>.jsonl` in the directory
  `<session transcript path without .jsonl>/subagents/`. If that layout changes, every MCP call
  of a fleet subagent is refused with a reason and none passes.
- Without `jq` or a readable rules file, the MCP calls of subagents are refused. The main
  session's MCP calls pass without either, unless a tool argument has a key named `agent_id`:
  the guard then needs `jq` and a rules file that exists to tell whose call it is, and refuses
  the call without them.
- The guard's 3-second deadline is wall-clock time, so on a stalled machine a valid MCP call can
  be refused. The time grows with the length of the chain and with the sizes of briefs and lists,
  and their stated maxima taken together exceed the limit.
- A brief whose first transcript record exceeds 1 MiB passes the spawn, and every MCP call of that
  agent, and of the fleet agents it spawns, is then refused: with `agent brief unavailable`, unless
  a global deny rule refuses the call first. A brief of more than about a million lines can outrun
  the host's 5-second limit on the spawn check and is then spawned unchecked; the same refusals
  follow.
- A hook the host kills or skips, or a signal the guard cannot trap, ends the check without a
  decision and does not block: the call goes through.
- The spawn check reads the prompt as the caller wrote it; the guard reads the first message the
  host stored for the agent. If another plugin's hook rewrites the prompt after the check, or the
  host alters it, the two differ and the stored message is the one that counts.
- When the guard cannot make its private temporary directory, it refuses every call its hooks
  see, the main session's included (`Agent`, `Bash`, `Skill`, `Workflow` and MCP tools). A
  transcript on a file system that returns a short read (some network and FUSE mounts) is refused
  as unavailable.
- A brief to a fleet agent that opens with `---` for another purpose is refused, because the line
  starts the block. A block works for fleet agents only.
- A block is recognised only by the exact lines described under
  [The block for one spawn](#the-block-for-one-spawn). Text that merely looks like one (`----`, an
  invisible character before `---`, other dash characters, lines not separated by a line feed, a
  block below the first `## ` heading) is plain text of the brief: the brief is accepted and those
  rules do not apply.
- Measured on Claude Code 2.1.325, in the CLI and under an SDK host: agents started in the
  foreground and in the background, nested agents, and a chain that passes through an agent that
  is not a fleet agent. Not verified: forks, teammates, the host's own compaction inside a
  subagent, and a main session resumed while a subagent runs.
- Upgrading from 0.10.0: an existing `fleet.json` has neither MCP key, so both lists read as empty
  and no rule refuses an MCP call by name until a list or a block is set. Two things apply
  regardless: the guard now sees every MCP call of a subagent, so such a call is refused where
  `jq` or a readable rules file is missing, and a brief to a fleet agent that opens with `---` is
  refused. Plugin updates leave `fleet.json` alone, so add the keys to use them.
