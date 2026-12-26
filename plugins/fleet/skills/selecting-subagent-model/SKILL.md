---
name: selecting-subagent-model
description: Use when choosing or revising a sub-agent model and reasoning effort for an assigned task, which every Agent call to a fleet agent needs (its agent type, and its named effort parameter unless the model has no effort control and takes none), and when the user states which models to use or avoid for some work. Covers the user's standing overrides, the per-class routing table, security work and account access, vendor tendencies, and benchmark comparisons under subscription-based execution.
---

# Selecting a sub-agent model and reasoning effort

Pick a model family for the kind of work from measured evidence, set the effort from the task,
and apply what the user has said about their own fleet. This skill carries data and the rules for
reading it. The only judgment in it is marked as such in the routing table: a starred cell, and a
model marked †, which takes its predecessor's place before it has been measured for the class. How a
user wants their fleet used differs between users and is kept as their overrides, not here.

The fleet is the set of models the fleet rules file in force mentions (the user's `fleet.json`),
and each model's levels are the efforts that file lists for it; `models.json` only supplies the
benchmark figures. The shipped rules mention: Anthropic — Claude Fable 5.2, Claude Fable 5.1,
Claude Opus 5.6, Claude Opus 5.5, Claude Sonnet 5.6, Claude Sonnet 5.5, Claude Haiku 5.5; OpenAI —
GPT-6.3 Astra, GPT-6.2 Astra, GPT-6 Astra, GPT-6.2 Sol, GPT-6.1 Sol, GPT-6.1 Terra, GPT-6 Luna. A
user's rules may name fewer or other models. Each
model is one agent type, `fleet:<model id>` (`fleet:claude-opus-5-6`, `fleet:gpt-6.2-sol`, ...);
the effort is a parameter of each call, not part of the type. Use the
agent types the session actually lists: each one's description names the levels its call may
pass. The guard's rules decide which model and effort pairs a caller may spawn.

## Order of selection

1. **User overrides.** Apply every stored override that names the model, the effort or the kind of
   work (next section). They come before everything below.
2. **The task's own requirements.** A model, an effort or a minimum the task states explicitly.
3. **The routing table.** In `references/task-routing.md`, take the table for the vendors you can
   call (Anthropic + OpenAI, or Anthropic only), then map the work to a class and a column. The
   cell is a replacement chain: take the first family your rules allow and that is available now.
   For security work, read the account rule below first.
4. **The effort.** Set it from the task: interacting parts, real decision points, easy-to-miss
   details and the cost of a mistake raise it (the levels are described under
   [Effort levels](#effort-levels)). The table names families only; the effort at which a model
   was measured does not carry over.
5. **Compare pairs when the cell is thin or the class is General.** `references/benchmark.md` has
   the general Index, cost and speed per model and effort of the shipped fleet, the escalation
   ladder and the substitutions; the agent descriptions carry the same figures for the fleet the
   session lists. Compare a higher effort on one model with another model at a lower effort; the
   choice is the pair.
6. **Availability and the brief.** When a family is unavailable (its quota is spent, the service
   is down) or your rules refuse it, take the next family in the same cell's chain. When the whole
   chain is out, use the column to its left, then the General row; when nothing there is
   available either, compare pairs in `references/benchmark.md` among the families you can call
   and say the table offered none. `references/vendor-guide.md` covers what each vendor's
   tendencies cost a task and how to brief each.
7. **State the choice**: `subagent_type: fleet:<model id>`, `effort: <named level>` and a
   one-line reason, in the orchestration's existing format. Name material uncertainty: a thin or
   starred cell, a model marked †, a conflict with an override. Then make the call as
   [Passing the choice](#passing-the-choice) says.

## Passing the choice

This skill explicitly instructs you to set the Agent tool's `effort` parameter. On the call:

- `subagent_type` is `fleet:<model id>` of the chosen model.
- `effort` is the named level you chose: `low`, `medium`, `high`, `xhigh` or `max`, one of the
  levels the agent's description names (the levels the rules give that model; the benchmark
  reference shows them for the shipped rules). Always pass it by name. Never pass a relative
  value (`lower`, `higher`), a level the description does not name, or no effort at all: the
  guard refuses each of them.
- The description lists every level the rules give the model, from any caller. Your own row in
  the rules (or `main.fleet`, from the main session) may allow fewer of them, and a level outside
  it is refused for good. An effort refusal that asks you to correct the call lists the levels
  available to you; pick from those.
- A model without effort control (its description says the caller passes no effort, and its
  effort is `n/a` in `references/benchmark.md`; none in the shipped rules) takes no `effort`:
  leave the parameter out. The guard refuses one.
- Never pass `model`: each fleet type carries its own.

## Effort levels

The same for every model that has them:

| Level | Use for |
|---|---|
| `low` | Straightforward tasks of any size, where the steps are clear and there are no real decision points. |
| `medium` | Tasks of moderate complexity, with a few interacting parts and shallow decision points. |
| `high` | Tasks where interactions must be held in mind and easy-to-miss details noticed. |
| `xhigh` | Intricate tasks, where the reasoning is visibly tangled or a lower effort has already fallen short. |
| `max` | When `xhigh` was not enough; this is the model's reasoning ceiling. |

## User overrides

The user decides how their fleet is used: a model not to use for some work, one to prefer, effort
levels to avoid, what their subscription can sustain. Such a preference outranks the table.

- When the user states one ("do not use X for Y", "use X for Z", "never above high on X"), persist
  it at once, in their words and with the date, wherever later runs in this environment will read
  it: a memory store, the user's or the project's standing instructions, a rules file they keep. If
  nothing in the environment survives the session, tell the user the override lasts for this run
  only.
- Before selecting, read the overrides already stored. Apply them literally, to what they name,
  without widening them.
- When an override conflicts with the table, the override wins; mention the conflict once in the
  stated choice so the user can revisit it.
- An override narrows the choice; it cannot widen what the guard allows. A refused spawn stays
  refused.

## Security work and account access

Anthropic models screen cyber-security requests. Unless the account has Anthropic's access for
security work, a flagged request is refused or served by an older model, depending on the surface
and its fallback setting (`references/vendor-guide.md`, section 1). For security review,
vulnerability research and exploit-related work:

- **The account has that access:** route by the table.
- **It does not, or it is unknown:** use the Anthropic + OpenAI table and take the first OpenAI
  family in the cell's chain. Ask the user once whether the account has the access and persist the
  answer as an override.
- OpenAI models refuse security work too. Vals CyberBench counts GPT-6.1 Sol's provider refusals,
  60 of 116 tasks, as failures ([Vals](https://www.vals.ai/models/openai_gpt-6.1-sol)). Check a
  security result for refusals before reading a gap in it as an absence of findings.

## Subscription boundary

Execution usually uses a subscription whose plan and effective economics are not visible from
inside the session. Do not infer the plan, the remaining allowance or the marginal price of a call
from model names, tokens or API prices.

The cost per task in `references/benchmark.md` and in the agent descriptions is a comparative
signal from API prices. On a subscription a task draws on the plan's included usage instead, and a
vendor sometimes states an allowance for a model that differs from its API price. Such a statement
is the only published bridge between the two:

- The routing tables already rank on it: their cost basis divides a model's API cost by the usage
  multiple its vendor states for the plans named there ("Cost basis" under How to read in
  `references/task-routing.md`), and a note gives the chain at API prices wherever it differs.
- `references/benchmark.md` lists each such allowance under "Plan usage", with its plans and source,
  and the model's agent description repeats it beside its figures.
- When you compare models by cost outside the table, apply the stated allowance to the model it
  names, on the plans it names; every other model's only published comparison is its API cost.

A vendor multiple estimates relative usage; it is not a meter. Do not compute dollar objectives or
claim that a cheaper point saves a given share of the allowance. What the user's subscription
sustains is theirs to say, as an override.

## Reading the figures

- Artificial Analysis cost per task includes cache pricing at each model's measured typical cache
  hit rate ([methodology](https://artificialanalysis.ai/methodology)). It remains an API-price
  comparison.
- Anthropic models are measured with Anthropic's default fallback, so their figures include answers
  served by older models. For Fable 5.1 about 4% of output tokens across the v4.3 index came from
  older models; no share is published per effort or for Opus 5.5. Do not disable safeguards to
  compare.
- Speed and time to first token are rolling measurements that vary 10–15% between snapshots.
  Output tokens per second leaves out reasoning time, tool calls and rework; Fable max takes about
  295 s and Astra max about 340 s to the first token (v4.3 figures). When end-to-end time for a task
  is unknown, say so instead of estimating it.
- `null` in `models.json` means not published, never zero. A model marked `provisional` has figures
  the benchmark announced it will re-run.
- The general Index is not task competence. The per-class table decides first; the Index compares
  pairs within what the table leaves open.
- When the benchmark version, a model, a price, the fallback or the harness changes, refresh the
  whole snapshot; until then keep old values with their date and call them dated.

## Revising a selection

- Diagnose an unsatisfactory result before changing the pair. Missing evidence or unavailable tools
  need better inputs or access, not more reasoning effort.
- When the reasoning itself fell short, compare a higher effort on the same model with a more
  capable model. Do not walk every effort level or repeat an unchanged request expecting a better
  answer.
- Keep the surrounding workflow's retry and stop rules; this skill adds no attempt counts, budgets
  or approval flows.
- A cheaper benchmark point is not a reason to downgrade on its own; lower the pair only when the
  work and its verification support it.
- When the user reacts to a result with a standing preference ("not this model for that again"),
  it is an override: persist it.

## Examples

| Situation | Selection |
|---|---|
| Summarise how a module handles retries, both vendors available | Codebase Q&A, Normal: `gpt-6.1-sol`; Simple for a narrow lookup: `gpt-6.2-sol` |
| The same with OpenAI unavailable | The Anthropic only table, Codebase Q&A, Normal: `claude-opus-5-6` |
| A security review of a diff on an account without Anthropic's security access | The Security row of the Anthropic + OpenAI table: `gpt-6.2-astra`; for a narrow, easily checked pass, Luna at xhigh or above (starred cell) |
| Fable's quota is spent, Codebase Q&A Hard | The next family in the chain: `gpt-6.1-sol` with both vendors, `claude-opus-5-6` with Anthropic only, at an effort set by the task |
| Two candidates compared by cost on a ChatGPT Plus plan, one with a "Plan usage" entry in `benchmark.md` that names Plus | Divide that model's API cost per task by its stated multiple before comparing; the other keeps its API cost |
| The chain says Astra; the user said earlier "no Astra for reviews" | The override wins: take the next family in the chain and mention the conflict |
| Writing routine tests | The Tests row names the same models in every column and no cheap one: compare pairs in `benchmark.md` for a cheaper model and say the evidence is thin |
| A cell rests on one source (see the evidence table) | Take it as a starting point, compare pairs in `benchmark.md`, say the evidence is thin |
| A result failed because an input file was absent | Obtain the input; do not raise the effort to guess its contents |
| A cache-heavy invocation | Do not compute subscription charges from API cache prices; only a vendor's stated plan allowance adjusts a comparison |
| Faster token output but no end-to-end timing | Treat the completion-time advantage as unknown |

## Compact selection instructions

Read the stored user overrides and apply them first. Apply the task's explicit requirements. In
`references/task-routing.md`, take the table for the vendors you can call, then map the work to a
class and a column; for security work, check the account's access first. Take the first family in
the cell's chain that your rules allow and that is available; when it is not, take the next. Set
the effort from the task. When the cell is thin or the class is General, compare pairs in
`references/benchmark.md`. Brief each vendor per `references/vendor-guide.md`. Persist every new preference
the user states. State the choice in the existing orchestration format, then call the Agent tool
with `subagent_type: fleet:<model id>` and `effort: <the named level>`; never a relative effort,
never a `model`, and no effort for a model without effort control.
