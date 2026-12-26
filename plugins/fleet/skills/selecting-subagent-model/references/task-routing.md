# Task routing — as of 2026-12-26

Which model family to use for a class of work, by the task's complexity, and which family replaces it
when it is unavailable. Each cell is computed from independent, published measurements: benchmarks run
by their own operators, never a lab's numbers about its own models. Artificial Analysis is the primary
source wherever it measures the class; the other sources are cross-checks there. Cells name a family by
its API id; the effort is chosen per task and is not implied by the table. Security work also depends
on the account; read "Security work and account access" in `../SKILL.md` before using the Security
review row.

## Anthropic + OpenAI

| Class | Hard | Normal | Simple |
|---|---|---|---|
| Implementation | `claude-opus-5-6` → `claude-sonnet-5-6` → `claude-fable-5-2` | `claude-sonnet-5-6` → `claude-opus-5-6` → `gpt-6.3-astra` | `gpt-6.3-astra` → `claude-sonnet-5-6` → `gpt-6.2-sol` ¹ |
| Code review — find | `claude-opus-5-5` → `claude-sonnet-5-6` → `claude-opus-5-6` ² | `claude-sonnet-5-6` → `claude-opus-5-6` → `gpt-6.2-astra` ³ | `gpt-6.3-astra` → `gpt-6.1-terra` → `gpt-6.2-astra` ⁴ |
| Code review — filter | `gpt-6.1-sol` → `gpt-6-astra` → `claude-opus-5-6` ⁵,⁶ | `gpt-6.1-sol` → `gpt-6-astra` → `gpt-6-luna` ⁵,⁶ | `gpt-6-luna` → `gpt-6.3-astra` → `gpt-6.2-sol` ⁷ |
| Code review — overall | `gpt-6.1-terra` → `claude-sonnet-5-6` → `claude-opus-5-6` | `gpt-6.3-astra` → `gpt-6.1-terra` → `gpt-6.2-astra` ⁸ | `gpt-6.3-astra` → `gpt-6.2-sol` → `gpt-6-luna` ⁹ |
| Security review | `gpt-6.2-astra` → `gpt-6.2-sol` → `gpt-6.1-sol` ¹⁰ | `gpt-6.2-astra` → `gpt-6.2-sol` → `gpt-6.1-sol` ¹⁰ | `gpt-6-luna`* → `gpt-6.1-sol` → `gpt-6.2-sol` ¹¹ |
| Tests | `claude-opus-5-6`† → `claude-sonnet-5-6`† → `claude-fable-5-2` ¹²,¹³ | `claude-opus-5-6`† → `claude-sonnet-5-6`† → `claude-fable-5-2` ¹²,¹³ | `claude-opus-5-6`† → `claude-sonnet-5-6`† → `claude-fable-5-2` ¹²,¹³ |
| Codebase Q&A | `claude-fable-5-2` → `gpt-6.1-sol` → `claude-opus-5-6` ¹⁴ | `gpt-6.1-sol` → `claude-opus-5-6` → `claude-opus-5-5` ¹⁴ | `gpt-6.2-sol` → `gpt-6.3-astra` → `claude-sonnet-5-6` ¹⁵ |
| Terminal / infra | `claude-opus-5-6` → `gpt-6.3-astra` → `claude-sonnet-5-5` ¹⁶ | `gpt-6.3-astra` → `claude-opus-5-6` → `claude-sonnet-5-6` ¹⁷ | `gpt-6.3-astra` → `gpt-6.2-sol` → `claude-sonnet-5-6` ¹⁸ |
| Refactoring | `gpt-6.3-astra`† → `claude-sonnet-5-6`† → `claude-opus-5-6`† ¹⁹,²⁰,²¹ | `gpt-6.3-astra`† → `claude-sonnet-5-6`† → `claude-opus-5-6`† ²² | `gpt-6.1-terra` → `gpt-6.2-sol` → `gpt-6.3-astra` |
| Tool workflows | `claude-opus-5-6` → `gpt-6.3-astra` → `claude-sonnet-5-6` ²³ | `gpt-6.3-astra` → `claude-sonnet-5-6` → `claude-opus-5-6` ²⁴ | `gpt-6.3-astra` → `gpt-6.1-terra` → `gpt-6.2-sol` ²⁵ |
| Factual | `claude-opus-5-6` → `claude-sonnet-5-6` → `claude-fable-5-2` | `claude-opus-5-6` → `claude-sonnet-5-6` → `claude-fable-5-2` | `gpt-6.1-terra` → `gpt-6.3-astra` → `claude-haiku-5-5` ²⁶ |
| Knowledge work | `claude-opus-5-5` → `claude-sonnet-5-5` → `claude-fable-5-2` ²⁷,²⁸ | `gpt-6.3-astra` → `claude-opus-5-5` → `claude-sonnet-5-5` ²⁷,²⁸,²⁹ | `gpt-6.3-astra` → `gpt-6.2-sol` → `claude-sonnet-5-6` ³⁰ |
| General | `claude-opus-5-6` → `gpt-6.3-astra` → `claude-fable-5-2` | `gpt-6.3-astra` → `claude-opus-5-6` → `claude-sonnet-5-6` ³¹ | `gpt-6.3-astra` → `gpt-6.2-sol` → `gpt-6.1-terra` ³² |

## Anthropic only

| Class | Hard | Normal | Simple |
|---|---|---|---|
| Implementation | `claude-opus-5-6` → `claude-sonnet-5-6` → `claude-fable-5-2` | `claude-sonnet-5-6` → `claude-opus-5-6` → `claude-fable-5-2` | `claude-sonnet-5-6` → `claude-opus-5-6` → `claude-fable-5-2` |
| Code review — find | `claude-opus-5-5` → `claude-sonnet-5-6` → `claude-opus-5-6` ² | `claude-sonnet-5-6` → `claude-opus-5-6` → `claude-opus-5-5` | `claude-sonnet-5-6` → `claude-opus-5-6` → `claude-fable-5-2` |
| Code review — filter | `claude-opus-5-6` → `claude-sonnet-5-6` → `claude-fable-5-2` | `claude-opus-5-6` → `claude-sonnet-5-6` → `claude-fable-5-2` | `claude-sonnet-5-6` → `claude-opus-5-6` → `claude-fable-5-2` |
| Code review — overall | `claude-sonnet-5-6` → `claude-opus-5-6` → `claude-opus-5-5` | `claude-sonnet-5-6` → `claude-opus-5-6` → `claude-fable-5-2` | `claude-sonnet-5-6` → `claude-opus-5-6` → `claude-fable-5-2` |
| Security review | `claude-sonnet-5-5` → `claude-opus-5-5` ³³,³⁴,³⁵ | `claude-sonnet-5-5` → `claude-opus-5-5` ³⁶ | `claude-sonnet-5-5` → `claude-opus-5-5` ³⁷ |
| Tests | `claude-opus-5-6`† → `claude-sonnet-5-6`† → `claude-fable-5-2` ¹²,¹³ | `claude-opus-5-6`† → `claude-sonnet-5-6`† → `claude-fable-5-2` ¹²,¹³ | `claude-opus-5-6`† → `claude-sonnet-5-6`† → `claude-fable-5-2` ¹²,¹³ |
| Codebase Q&A | `claude-fable-5-2` → `claude-opus-5-6` → `claude-opus-5-5` | `claude-opus-5-6` → `claude-opus-5-5` → `claude-fable-5-2` | `claude-sonnet-5-6` → `claude-sonnet-5-5` → `claude-opus-5-6` |
| Terminal / infra | `claude-opus-5-6` → `claude-sonnet-5-5` → `claude-sonnet-5-6` ¹⁶ | `claude-opus-5-6` → `claude-sonnet-5-6` → `claude-fable-5-2` | `claude-sonnet-5-6` → `claude-opus-5-6` → `claude-opus-5-5` |
| Refactoring | `claude-sonnet-5-6`† → `claude-opus-5-6`† → `claude-fable-5-2` ²⁰,²¹ | `claude-sonnet-5-6`† → `claude-opus-5-6`† → `claude-fable-5-2` ²⁰,²¹ | `claude-fable-5-2` → `claude-opus-5-6`† → `claude-sonnet-5-6`† ²⁰,²¹ |
| Tool workflows | `claude-opus-5-6` → `claude-sonnet-5-6` → `claude-fable-5-2` | `claude-sonnet-5-6` → `claude-opus-5-6` → `claude-fable-5-2` | `claude-sonnet-5-6` → `claude-opus-5-6` → `claude-fable-5-2` |
| Factual | `claude-opus-5-6` → `claude-sonnet-5-6` → `claude-fable-5-2` | `claude-opus-5-6` → `claude-sonnet-5-6` → `claude-fable-5-2` | `claude-haiku-5-5` → `claude-sonnet-5-6` → `claude-sonnet-5-5` |
| Knowledge work | `claude-opus-5-5` → `claude-sonnet-5-5` → `claude-fable-5-2` ²⁷,²⁸ | `claude-opus-5-5` → `claude-sonnet-5-5` → `claude-sonnet-5-6` ²⁷,²⁸ | `claude-sonnet-5-6` → `claude-haiku-5-5` → `claude-opus-5-6` |
| General | `claude-opus-5-6` → `claude-fable-5-2` → `claude-sonnet-5-6` | `claude-opus-5-6` → `claude-sonnet-5-6` → `claude-fable-5-2` | `claude-sonnet-5-6` → `claude-opus-5-6` → `claude-sonnet-5-5` |

## How to read

- Use the table that matches the vendors you can call: Anthropic + OpenAI when both are available, Anthropic only when OpenAI is not.
- **Hard** — long, ambiguous or high-stakes work.
- **Normal** — the default.
- **Simple** — well-scoped, easily verified subtasks and high-volume fan-out.
- **→** — the replacement order. Take the first family your rules allow and that is available now (quota, outage); when one is not, take the next. When the whole chain is unavailable, use the column to its left, then the General row.
- **—** — no model is recommended for this cell.
- The effort level comes from the task, not from the effort at which a model was measured.
- Hard and Normal consider only models that pass the class gate and were measured by at least two independent sources; when none was, the models that pass the gate; when none passes, all.
- Normal is the cheapest model that is at most 10% behind the Hard pick on every signal both were measured on (Elo: 0.10 of rank percentile); Simple is the cheapest model that passes the class gate. Later entries of a chain apply the same rule to the families left.
- **Cost basis** — fleet is aimed at subscription plan users, so cost is an estimate of the plan usage a task takes, not the API bill: the sources' API cost per task, divided by the usage multiple a vendor publishes for its plans: `gpt-6.3-astra` at 1/3 of its API cost on ChatGPT Plus, Pro and Business (included usage, Standard speed) (3x the GPT-6.2 Astra usage at the same API price; not on Enterprise, Edu, the API and credits; since 2026-12-11; source: https://openai.com/index/introducing-gpt-6-3-astra/). Every other family, every Anthropic one included, keeps its API cost, since no vendor publishes a plan rate for it that differs from its API price. A cell whose chain differs at API prices says so in a note.
- A class with a primary source is ranked on that source alone; the other sources are listed under Cross-checks and do not vote.
- **†** — an assumption, not a measurement. The class's sources do not measure this model, or fewer of them do than measure its predecessor, so it takes the predecessor's place in the order. The mark goes away once the sources measure it.
- **\*** — a source shows an anomaly for this model in this class; see Anomalies.

## Mapping a task to a class

| If the subagent will… | Class |
|---|---|
| implement a feature, fix a bug, write non-trivial code in a repo | Implementation |
| review a diff or PR for bugs | Code review: find (surface candidates), filter (confirm and drop noise), or overall (both) |
| review code for vulnerabilities | Security review |
| write or extend tests | Tests |
| read many files, grep, find usages, answer "where/how is X done", summarise a module | Codebase Q&A |
| run shell work: builds, migrations, Terraform, Kubernetes, CI debugging | Terminal / infra |
| refactor or migrate code between APIs, versions or languages | Refactoring |
| drive multi-step tool or API workflows | Tool workflows |
| answer factual questions where a wrong confident answer is costly | Factual |
| produce office deliverables for a reader: briefs, memos, reports, spreadsheets, slide content, analysis | Knowledge work |
| anything else | General |

## How much evidence each row rests on

| Class | Scored source | Signals | Cross-check sources |
|---|---|---:|---:|
| Implementation | Artificial Analysis | 1 | 4 |
| Code review — find, filter, overall | MacroscopeBench | 1–2 | 0 |
| Security review | Vercel DeepSecBench | 1 | 0 |
| Tests | Scale AI | 1 | 0 |
| Codebase Q&A | Artificial Analysis | 1 | 0 |
| Terminal / infra | Artificial Analysis | 2 | 1 |
| Refactoring | Vals AI, Scale AI | 2 | 0 |
| Tool workflows | Artificial Analysis | 1 | 1 |
| Factual | Artificial Analysis | 2 | 0 |
| Knowledge work | Artificial Analysis | 2 | 0 |
| General | Artificial Analysis | 1 | 0 |

Every row except Refactoring is ranked on one source: one operator's view of the class. Treat its
cells as a starting point and compare pairs in `benchmark.md` when the choice matters. Knowledge work
is graded by LLM judges only, and both of its signals also feed the general Index.

Two rows need care:

- **Tests** rests on one benchmark that ran every model at max effort. Its first six models are within
  the noise band of each other, and every cheaper model falls below them, so the three columns are the
  same and Simple names no cheap model; for routine tests, compare pairs in `benchmark.md`. Opus 5.6
  and Sonnet 5.6 are not measured: they hold the places of Opus 5.5 and Sonnet 5.5 (†).
- **Refactoring** puts models that both sources measure ahead of models that one measures. Opus 5.6 and
  Sonnet 5.6 are measured by neither, and GPT-6.3 Astra only by Vals, whose benchmark it leads: where
  they are marked †, they hold their predecessors' places. Scale's benchmarks are graded by GPT-6.1
  Sol, a model they also rank.

## Notes

¹ Implementation · Simple: at API prices, without the plan factors, the chain is `claude-sonnet-5-6` → `gpt-6.2-sol` → `gpt-6.3-astra`.
² Code review — find: `claude-opus-5-5` stands in for its successor `claude-opus-5-6`, which ranks lower under this column's rule.
³ Code review — find: `gpt-6.2-astra` stands in for its successor `gpt-6.3-astra`, which ranks lower under this column's rule.
⁴ Code review — find · Simple: at API prices, without the plan factors, the chain is `gpt-6.1-terra` → `gpt-6.2-astra` → `gpt-6.2-sol`.
⁵ Code review — filter: `gpt-6.1-sol` stands in for its successor `gpt-6.2-sol`, which ranks lower under this column's rule.
⁶ Code review — filter: `gpt-6-astra` stands in for its successor `gpt-6.3-astra`, which ranks lower under this column's rule.
⁷ Code review — filter · Simple: at API prices, without the plan factors, the chain is `gpt-6-luna` → `gpt-6.2-sol` → `gpt-6.1-sol`.
⁸ Code review — overall · Normal: at API prices, without the plan factors, the chain is `gpt-6.1-terra` → `gpt-6.2-astra` → `gpt-6.2-sol`.
⁹ Code review — overall · Simple: at API prices, without the plan factors, the chain is `gpt-6.2-sol` → `gpt-6-luna` → `gpt-6.1-sol`.
¹⁰ Security review: `gpt-6.2-astra` stands in for its successor `gpt-6.3-astra`, which is not measured by this class's sources.
¹¹ Security review: `gpt-6.1-sol` stands in for its successor `gpt-6.2-sol`, which ranks lower under this column's rule.
¹² Tests: `claude-opus-5-6`† takes the place of its predecessor `claude-opus-5-5`; this class's sources do not measure it.
¹³ Tests: `claude-sonnet-5-6`† takes the place of its predecessor `claude-sonnet-5-5`; this class's sources do not measure it.
¹⁴ Codebase Q&A: `gpt-6.1-sol` stands in for its successor `gpt-6.2-sol`, which ranks lower under this column's rule.
¹⁵ Codebase Q&A · Simple: at API prices, without the plan factors, the chain is `gpt-6.2-sol` → `claude-sonnet-5-6` → `claude-sonnet-5-5`.
¹⁶ Terminal / infra: `claude-sonnet-5-5` stands in for its successor `claude-sonnet-5-6`, which ranks lower under this column's rule.
¹⁷ Terminal / infra · Normal: at API prices, without the plan factors, the chain is `claude-opus-5-6` → `gpt-6.3-astra` → `claude-sonnet-5-6`.
¹⁸ Terminal / infra · Simple: at API prices, without the plan factors, the chain is `gpt-6.2-sol` → `claude-sonnet-5-6` → `gpt-6.3-astra`.
¹⁹ Refactoring: `gpt-6.3-astra`† takes the place of its predecessor `gpt-6-astra`; only 1 of this class's 2 sources measures it.
²⁰ Refactoring: `claude-sonnet-5-6`† takes the place of its predecessor `claude-sonnet-5-5`; this class's sources do not measure it.
²¹ Refactoring: `claude-opus-5-6`† takes the place of its predecessor `claude-opus-5-5`; this class's sources do not measure it.
²² Refactoring: no Normal pick in the Anthropic + OpenAI scenario; the chain of the column to its left applies.
²³ Tool workflows · Hard: at API prices, without the plan factors, the chain is `claude-opus-5-6` → `claude-sonnet-5-6` → `gpt-6.3-astra`.
²⁴ Tool workflows · Normal: at API prices, without the plan factors, the chain is `claude-sonnet-5-6` → `claude-opus-5-6` → `gpt-6.3-astra`.
²⁵ Tool workflows · Simple: at API prices, without the plan factors, the chain is `gpt-6.1-terra` → `gpt-6.3-astra` → `gpt-6.2-sol`.
²⁶ Factual · Simple: at API prices, without the plan factors, the chain is `gpt-6.1-terra` → `claude-haiku-5-5` → `gpt-6.3-astra`.
²⁷ Knowledge work: `claude-opus-5-5` stands in for its successor `claude-opus-5-6`, which ranks lower under this column's rule.
²⁸ Knowledge work: `claude-sonnet-5-5` stands in for its successor `claude-sonnet-5-6`, which ranks lower under this column's rule.
²⁹ Knowledge work · Normal: at API prices, without the plan factors, the chain is `claude-opus-5-5` → `claude-sonnet-5-5` → `claude-sonnet-5-6`.
³⁰ Knowledge work · Simple: at API prices, without the plan factors, the chain is `gpt-6.2-sol` → `claude-sonnet-5-6` → `gpt-6.1-terra`.
³¹ General · Normal: at API prices, without the plan factors, the chain is `claude-opus-5-6` → `gpt-6.3-astra` → `claude-sonnet-5-6`.
³² General · Simple: at API prices, without the plan factors, the chain is `gpt-6.2-sol` → `gpt-6.1-terra` → `gpt-6.3-astra`.
³³ Security review: `claude-sonnet-5-5` stands in for its successor `claude-sonnet-5-6`, which is not measured by this class's sources.
³⁴ Security review: `claude-opus-5-5@max` does not meet the class gate (DeepSecBench precision ≥ 85%: 81).
³⁵ Security review: `claude-opus-5-5` stands in for its successor `claude-opus-5-6`, which is not measured by this class's sources.
³⁶ Security review: no Normal pick in the Anthropic only scenario; the chain of the column to its left applies.
³⁷ Security review: no Simple pick in the Anthropic only scenario; the chain of the column to its left applies.

## Cross-checks

Signals from sources other than the class's primary source, ranked the same way and not scored. A cross-check that disagrees with a pick is a reason to read the class's evidence, not to change the pick.

- Implementation (primary: aa): cognition · frontiercode · main score (7 variants) ranks first `claude-opus-5-5@medium`, `gpt-6-astra@max`, `claude-sonnet-5-5@xhigh`, `claude-fable-5-1@medium`, `gpt-6.1-sol@medium`, `claude-haiku-5-5@max`; epoch · mirrorcode · best score (14 variants) ranks first `claude-fable-5-2@max`, `claude-sonnet-5-5@max`, `claude-opus-5-5@max`, `claude-fable-5-1@max`, `claude-haiku-5-5@max`, `claude-opus-5-5@high`, `gpt-6.1-terra@max`, `claude-fable-5-1@high`; frontierswe · frontierswe · score (6 variants) ranks first `claude-fable-5-2@max`, `gpt-6-astra@max`, `claude-opus-5-5@max`, `claude-sonnet-5-5@max`; vals · programbench · fully resolved (11 variants) ranks first `claude-opus-5-6@max`, `gpt-6.3-astra@max`, `claude-fable-5-2@high`; vals · vcb 1-100 v1.1 · accuracy (6 variants) ranks first `gpt-6.2-astra@max`, `gpt-6.3-astra@max`, `claude-sonnet-5-6@max`, `gpt-6.2-sol@max`; vals · vibe code bench v1.1.1 · accuracy (14 variants) ranks first `gpt-6.3-astra@max`, `claude-fable-5-2@high`, `claude-sonnet-5-6@high`, `claude-sonnet-5-5@max`, `claude-opus-5-6@high`, `gpt-6.2-sol@max`, `claude-fable-5-1@max`, `gpt-6.2-astra@max`, `claude-opus-5-5@max`, `gpt-6-astra@max`, `claude-haiku-5-5@max`, `gpt-6.1-terra@max`.
- Terminal / infra (primary: aa): vals · terminal-bench 4.1 · accuracy (11 variants) ranks first `gpt-6.3-astra@max`, `claude-fable-5-2@high`, `gpt-6.2-astra@max`, `claude-sonnet-5-5@max`, `claude-sonnet-5-6@high`, `claude-opus-5-5@max`.
- Tool workflows (primary: aa): mercor · apex-agents · pass@1 (11 variants) ranks first `claude-sonnet-5-5@max`, `claude-opus-5-5@max`, `gpt-6.2-astra@max`, `gpt-6.1-terra@max`, `gpt-6.2-sol@max`.

## Anomalies

A starred recommendation is a judgment, not a measurement, and it rests on a fixed rule: the independent sources that measure the same variants vote, the majority wins, arithmetic (list price × tokens, time × speed) identifies the wrong value, and quality evidence outweighs cost roughly 70/30. The vote for each entry is kept in the anomaly register.

\* Security review · `gpt-6-luna` (A1, open since 2026-09-30): DeepSecBench's price makes Luna medium look like an option for security review, but every source measures xhigh as better and the price inversion does not survive the cross-check. Judgment, not a measurement: for security review use Luna at xhigh or above, not at medium or low.

## Sources

Artificial Analysis ([Intelligence Index](https://artificialanalysis.ai/methodology),
[Coding Agent Index](https://artificialanalysis.ai/agents/coding-agents/comparisons/claude-code-vs-codex),
AA-Omniscience, AutomationBench-AA, [AA-Briefcase](https://artificialanalysis.ai/evaluations/aa-briefcase),
[GDPval-AA](https://artificialanalysis.ai/evaluations/gdpval-aa)), Vals AI ([Terminal-Bench 4.1](https://www.vals.ai/benchmarks/terminal-bench-4-1),
Vibe Code Bench, [Code Migration v1.1](https://www.vals.ai/benchmarks/code-migration-v1-1),
[VCB 1-100 v1.1](https://www.vals.ai/benchmarks/vcb-1-100-v1-1), ProgramBench), Scale AI
([SWE Atlas v1.1](https://labs.scale.com/leaderboard/swe-atlas), Test Writing and Refactoring),
[MacroscopeBench](https://www.macroscope.com/benchmark), [Vercel DeepSecBench](https://vercel.com/ai-gateway/leaderboards/deepsecbench), and, through
[Epoch AI's benchmark data](https://epoch.ai/data/benchmark_data.zip), FrontierCode, FrontierSWE,
MirrorCode and APEX-Agents. Figures belong to their operators; follow the links for the numbers.
The plan allowance in the cost basis is the vendor's own statement about its plans, not a
measurement: [OpenAI, Introducing GPT-6.3 Astra](https://openai.com/index/introducing-gpt-6-3-astra/).
