# claude-plugins

A Claude Code plugin marketplace.

```
claude plugin marketplace add null-topology/claude-plugins
claude plugin install <plugin>@null-topology
```

## Plugins

| Plugin | What it does |
|---|---|
| [1password-bridge](plugins/1password-bridge/) | Hands 1Password fields to Claude Code commands through one-use tickets: Claude issues a ticket for a field by reference and reason and puts `"$(op-bridge redeem <ticket>)"` into the command that needs the value, and you approve each use in a window that shows the command. Secret values are masked in Bash output by hooks (other tools' output is not masked), as a safety net against accidental exposure, not a barrier against the agent. Needs Node.js 22, the 1Password desktop app with SDK integration on, and `zenity` on Linux. |
| [bitwarden-bridge](plugins/bitwarden-bridge/) | Hands Bitwarden fields to Claude Code commands through one-use tickets: Claude finds the item, issues a ticket for a field with a reason and puts `"$(bw-bridge redeem <ticket>)"` into the command that needs the value, and you approve each use in a window that shows the command. Secret values are masked in Bash output by hooks (other tools' output is not masked), as a safety net against accidental exposure, not a barrier against the agent. Works beside 1password-bridge 0.4.0 or later. Needs Node.js 22.18, the Bitwarden CLI 2026.11.2 or later, Bitwarden Desktop with biometric unlock, and `zenity` on Linux. |
| [fleet](plugins/fleet/) | Executor subagents, one per model with the reasoning effort named on each call (none for a model without effort control), held to a single rules file: which model may spawn which at what effort, which skills and commands a subagent may not use, and which agents the main session may spawn. One skill picks the model for a task, another shapes the brief, and a hook refuses a fleet spawn whose prompt lacks the brief's structure. |
| [kiro-sidecar](plugins/kiro-sidecar/) | Delegates work to Kiro CLI agent sessions over the Agent Client Protocol, in a Docker container that sees only the mounted directories or locally on the host. Each call returns at once; when a turn ends, a hook pushes its result into the conversation, and the same session takes the next prompt. Needs Node.js 22 and, for Docker mode, the Kiro image. |
| [seamless](plugins/seamless/) | `/clear` at any time and the next session carries on: a living handoff document with a fixed front matter and heading contract, one file per task per day, a skill that restores it, and a `SessionStart` hook that hands the fresh session the previous one's context. All handoffs also go into a local memory: a new task hears of similar earlier work, also from other projects, and Claude finds past tasks by meaning, word, date, status or ticket. `SEAMLESS_ANCESTORS=0` limits a session to its own project. The memory needs Node.js 22.16; the rest works without it. |

## Layout

Each plugin lives in `plugins/<name>/` with its own `.claude-plugin/plugin.json` and README.
`.claude-plugin/marketplace.json` at the root lists them.

To try a plugin from a local checkout instead of GitHub:

```
claude plugin marketplace add /path/to/claude-plugins
claude plugin install <plugin>@null-topology
```
