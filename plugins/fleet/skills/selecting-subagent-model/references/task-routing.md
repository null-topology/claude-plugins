# Task routing — as of 2026-12-14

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
| Implementation | `claude-fable-5-2` → `gpt-6.3-astra` → `gpt-6.2-astra` | `gpt-6.3-astra` → `claude-fable-5-2` → `gpt-6.2-sol` | `gpt-6.3-astra` → `gpt-6.2-sol` → `gpt-6.2-astra` ¹ |
| Code review — find | `claude-opus-5-5` → `gpt-6.2-astra` → `gpt-6.1-terra` ² | `gpt-6.2-astra` → `claude-opus-5-5` → `gpt-6.1-terra` ² | `gpt-6.1-terra` → `gpt-6.2-astra` → `gpt-6.2-sol` ² |
| Code review — filter | `gpt-6.1-sol` → `gpt-6-astra` → `gpt-6.1-terra` ³,⁴ | `gpt-6.1-sol` → `gpt-6-astra` → `gpt-6-luna` ³,⁴ | `gpt-6-luna` → `gpt-6.2-sol` → `gpt-6.1-sol` |
| Code review — overall | `gpt-6.1-terra` → `gpt-6.2-astra` → `claude-opus-5-5` ⁵ | `gpt-6.1-terra` → `gpt-6.2-astra` → `gpt-6.2-sol` ⁵ | `gpt-6.2-sol` → `gpt-6-luna` → `gpt-6.1-sol` |
| Security review | `gpt-6.2-astra` → `gpt-6.2-sol` → `gpt-6.1-sol` ⁶ | `gpt-6.2-astra` → `gpt-6.2-sol` → `gpt-6.1-sol` ⁶ | `gpt-6-luna`* → `gpt-6.1-sol` → `gpt-6.2-sol` ⁷ |
| Codebase Q&A | `claude-fable-5-2` → `gpt-6.1-sol` → `gpt-6-astra` ⁸,⁹ | `gpt-6.1-sol` → `claude-fable-5-2` → `gpt-6.2-astra` ⁸,¹⁰ | `gpt-6.2-sol` → `gpt-6.3-astra` → `gpt-6.2-astra` |
| Terminal / infra | `gpt-6.3-astra` → `claude-sonnet-5-5` → `gpt-6.2-astra` | `gpt-6.3-astra` → `gpt-6.2-astra` → `gpt-6-astra` | `gpt-6.3-astra` → `gpt-6.2-sol` → `gpt-6.1-terra` ¹¹ |
| Refactoring | `gpt-6.3-astra` → `claude-sonnet-5-5` → `gpt-6.1-sol` ¹² | `gpt-6.3-astra` → `gpt-6-astra` → `claude-sonnet-5-5` | `gpt-6.1-sol` → `gpt-6.3-astra` → `gpt-6-astra` ¹² |
| Tool workflows | `gpt-6.3-astra` → `gpt-6.2-astra` → `claude-fable-5-2` ¹³ | `gpt-6.3-astra` → `gpt-6.2-sol` → `gpt-6.2-astra` ¹⁴ | `gpt-6.3-astra` → `gpt-6.1-terra` → `gpt-6.2-sol` ¹⁵ |
| Factual | `claude-fable-5-2` → `claude-opus-5-5` → `gpt-6-astra` ¹⁶ | `claude-fable-5-2` → `gpt-6.3-astra` → `gpt-6.1-sol` ¹⁷,¹⁸ | `gpt-6.1-terra` → `claude-haiku-5-5` → `gpt-6.3-astra` ¹⁹ |
| Knowledge work | `claude-opus-5-5` → `claude-sonnet-5-5` → `gpt-6.3-astra` | `gpt-6.3-astra` → `claude-opus-5-5` → `claude-sonnet-5-5` ²⁰ | `gpt-6.3-astra` → `gpt-6.1-sol` → `gpt-6.2-sol` ²¹,²² |
| General | `gpt-6.3-astra` → `claude-fable-5-2` → `gpt-6.2-astra` | `gpt-6.3-astra` → `gpt-6.2-astra` → `claude-fable-5-2` | `gpt-6.3-astra` → `gpt-6.2-sol` → `gpt-6.1-terra` ²³ |

## Anthropic only

| Class | Hard | Normal | Simple |
|---|---|---|---|
| Implementation | `claude-fable-5-2` → `claude-opus-5-5` → `claude-sonnet-5-5` | `claude-fable-5-2` → `claude-opus-5-5` → `claude-sonnet-5-5` | `claude-fable-5-2` → `claude-sonnet-5-5` → `claude-opus-5-5` |
| Code review — find | `claude-opus-5-5` → `claude-fable-5-2` → `claude-sonnet-5-5` ²⁴ | `claude-opus-5-5` → `claude-fable-5-2` → `claude-sonnet-5-5` ²⁵ | `claude-fable-5-2` → `claude-opus-5-5` |
| Code review — filter | `claude-fable-5-2` → `claude-opus-5-5` → `claude-sonnet-5-5` ²⁶,²⁷ | `claude-fable-5-2` → `claude-opus-5-5` → `claude-sonnet-5-5` ²⁶,²⁷ | `claude-fable-5-2` |
| Code review — overall | `claude-opus-5-5` → `claude-fable-5-2` → `claude-sonnet-5-5` ²⁸ | `claude-fable-5-2` → `claude-opus-5-5` → `claude-sonnet-5-5` ²⁸ | `claude-fable-5-2` → `claude-opus-5-5` |
| Security review | `claude-sonnet-5-5` → `claude-opus-5-5` ²⁹ | `claude-sonnet-5-5` → `claude-opus-5-5` ³⁰ | `claude-sonnet-5-5` → `claude-opus-5-5` ³¹ |
| Codebase Q&A | `claude-fable-5-2` → `claude-haiku-5-5` ³² | `claude-fable-5-2` → `claude-haiku-5-5` ³² | `claude-fable-5-2` |
| Terminal / infra | `claude-sonnet-5-5` → `claude-fable-5-2` → `claude-opus-5-5` | `claude-opus-5-5` → `claude-fable-5-2` → `claude-sonnet-5-5` | `claude-sonnet-5-5` → `claude-opus-5-5` → `claude-fable-5-2` |
| Refactoring | `claude-sonnet-5-5` → `claude-fable-5-2` → `claude-haiku-5-5` ³³ | `claude-sonnet-5-5` → `claude-fable-5-2` → `claude-haiku-5-5` ³³ | `claude-fable-5-2` → `claude-sonnet-5-5` |
| Tool workflows | `claude-fable-5-2` → `claude-sonnet-5-5` → `claude-opus-5-5` | `claude-fable-5-2` → `claude-sonnet-5-5` → `claude-opus-5-5` | `claude-sonnet-5-5` → `claude-opus-5-5` → `claude-fable-5-2` |
| Factual | `claude-fable-5-2` → `claude-opus-5-5` → `claude-sonnet-5-5` | `claude-fable-5-2` → `claude-opus-5-5` → `claude-sonnet-5-5` | `claude-haiku-5-5` → `claude-sonnet-5-5` → `claude-opus-5-5` |
| Knowledge work | `claude-opus-5-5` → `claude-sonnet-5-5` → `claude-fable-5-2` | `claude-opus-5-5` → `claude-sonnet-5-5` → `claude-fable-5-2` | `claude-haiku-5-5` → `claude-sonnet-5-5` → `claude-opus-5-5` |
| General | `claude-fable-5-2` → `claude-opus-5-5` → `claude-sonnet-5-5` | `claude-fable-5-2` → `claude-opus-5-5` → `claude-sonnet-5-5` | `claude-sonnet-5-5` → `claude-opus-5-5` → `claude-fable-5-2` |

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
- **\*** — a source shows an anomaly for this model in this class; see Anomalies.
- Not in the table, no measured data: Tests. Use the General row.

## Mapping a task to a class

| If the subagent will… | Class |
|---|---|
| implement a feature, fix a bug, write non-trivial code in a repo | Implementation |
| review a diff or PR for bugs | Code review: find (surface candidates), filter (confirm and drop noise), or overall (both) |
| review code for vulnerabilities | Security review |
| write or extend tests | Tests (General row) |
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
| Codebase Q&A | Artificial Analysis | 1 | 0 |
| Terminal / infra | Artificial Analysis | 2 | 1 |
| Refactoring | Vals AI | 1 | 0 |
| Tool workflows | Artificial Analysis | 1 | 1 |
| Factual | Artificial Analysis | 2 | 0 |
| Knowledge work | Artificial Analysis | 2 | 0 |
| General | Artificial Analysis | 1 | 0 |

Every row is ranked on one source: one operator's view of the class. Treat its cells as a starting
point and compare pairs in `benchmark.md` when the choice matters. Knowledge work is graded by LLM
judges only, and both of its signals also feed the general Index.

## Notes

¹ Implementation · Simple: at API prices, without the plan factors, the chain is `gpt-6.2-sol` → `gpt-6.3-astra` → `gpt-6.2-astra`.
² Code review — find: `gpt-6.2-astra` stands in for its successor `gpt-6.3-astra`, which is not measured by this class's sources.
³ Code review — filter: `gpt-6.1-sol` stands in for its successor `gpt-6.2-sol`, which ranks lower under this column's rule.
⁴ Code review — filter: `gpt-6-astra` stands in for its successor `gpt-6.3-astra`, which is not measured by this class's sources.
⁵ Code review — overall: `gpt-6.2-astra` stands in for its successor `gpt-6.3-astra`, which is not measured by this class's sources.
⁶ Security review: `gpt-6.2-astra` stands in for its successor `gpt-6.3-astra`, which is not measured by this class's sources.
⁷ Security review: `gpt-6.1-sol` stands in for its successor `gpt-6.2-sol`, which ranks lower under this column's rule.
⁸ Codebase Q&A: `gpt-6.1-sol` stands in for its successor `gpt-6.2-sol`, which ranks lower under this column's rule.
⁹ Codebase Q&A: `gpt-6-astra` stands in for its successor `gpt-6.3-astra`, which ranks lower under this column's rule.
¹⁰ Codebase Q&A: `gpt-6.2-astra` stands in for its successor `gpt-6.3-astra`, which ranks lower under this column's rule.
¹¹ Terminal / infra · Simple: at API prices, without the plan factors, the chain is `gpt-6.2-sol` → `gpt-6.1-terra` → `gpt-6.1-sol`.
¹² Refactoring: `gpt-6.1-sol` stands in for its successor `gpt-6.2-sol`, which is not measured by this class's sources.
¹³ Tool workflows · Hard: at API prices, without the plan factors, the chain is `gpt-6.2-astra` → `gpt-6.3-astra` → `claude-fable-5-2`.
¹⁴ Tool workflows · Normal: at API prices, without the plan factors, the chain is `gpt-6.2-sol` → `gpt-6.2-astra` → `gpt-6.3-astra`.
¹⁵ Tool workflows · Simple: at API prices, without the plan factors, the chain is `gpt-6.1-terra` → `gpt-6.2-sol` → `gpt-6.1-sol`.
¹⁶ Factual: `gpt-6-astra` stands in for its successor `gpt-6.3-astra`, which ranks lower under this column's rule.
¹⁷ Factual: `gpt-6.1-sol` stands in for its successor `gpt-6.2-sol`, which ranks lower under this column's rule.
¹⁸ Factual · Normal: at API prices, without the plan factors, the chain is `claude-fable-5-2` → `gpt-6.1-sol` → `gpt-6.3-astra`.
¹⁹ Factual · Simple: at API prices, without the plan factors, the chain is `gpt-6.1-terra` → `claude-haiku-5-5` → `gpt-6.1-sol`.
²⁰ Knowledge work · Normal: at API prices, without the plan factors, the chain is `claude-opus-5-5` → `claude-sonnet-5-5` → `gpt-6.3-astra`.
²¹ Knowledge work: `gpt-6.1-sol` stands in for its successor `gpt-6.2-sol`, which ranks lower under this column's rule.
²² Knowledge work · Simple: at API prices, without the plan factors, the chain is `gpt-6.1-sol` → `gpt-6.2-sol` → `claude-haiku-5-5`.
²³ General · Simple: at API prices, without the plan factors, the chain is `gpt-6.2-sol` → `gpt-6.1-terra` → `gpt-6.1-sol`.
²⁴ Code review — find: `claude-sonnet-5-5@high` does not meet the class gate (recall ≥ 65%: 59).
²⁵ Code review — find: `claude-sonnet-5-5@low` does not meet the class gate (recall ≥ 65%: 53.7).
²⁶ Code review — filter: `claude-opus-5-5@xhigh` does not meet the class gate (precision ≥ 85%: 83.2).
²⁷ Code review — filter: `claude-sonnet-5-5@high` does not meet the class gate (precision ≥ 85%: 79).
²⁸ Code review — overall: `claude-sonnet-5-5@high` does not meet the class gate (score ≥ 70: 67.6; precision ≥ 80%: 79).
²⁹ Security review: `claude-opus-5-5@max` does not meet the class gate (DeepSecBench precision ≥ 85%: 81).
³⁰ Security review: no Normal pick in the Anthropic only scenario; the chain of the column to its left applies.
³¹ Security review: no Simple pick in the Anthropic only scenario; the chain of the column to its left applies.
³² Codebase Q&A: `claude-haiku-5-5@max` does not meet the class gate (SWE-Atlas-QnA ≥ 40%: 34).
³³ Refactoring: `claude-haiku-5-5@max` does not meet the class gate (score < 0.30).

## Cross-checks

Signals from sources other than the class's primary source, ranked the same way and not scored. A cross-check that disagrees with a pick is a reason to read the class's evidence, not to change the pick.

- Implementation (primary: aa): cognition · frontiercode · main score (7 variants) ranks first `claude-opus-5-5@medium`, `gpt-6-astra@max`, `claude-sonnet-5-5@xhigh`, `claude-fable-5-1@medium`, `gpt-6.1-sol@medium`, `claude-haiku-5-5@max`; epoch · mirrorcode · best score (14 variants) ranks first `claude-fable-5-2@max`, `claude-sonnet-5-5@max`, `claude-opus-5-5@max`, `claude-fable-5-1@max`, `claude-haiku-5-5@max`, `claude-opus-5-5@high`, `gpt-6.1-terra@max`, `claude-fable-5-1@high`; frontierswe · frontierswe · score (6 variants) ranks first `claude-fable-5-2@max`, `gpt-6-astra@max`, `claude-opus-5-5@max`, `claude-sonnet-5-5@max`; vals · programbench · fully resolved (9 variants) ranks first `gpt-6.3-astra@max`, `claude-fable-5-2@high`, `claude-opus-5-5@max`; vals · vcb 1-100 v1.1 · accuracy (4 variants) ranks first `gpt-6.2-astra@max`, `gpt-6.3-astra@max`, `gpt-6.2-sol@max`; vals · vibe code bench v1.1.1 · accuracy (12 variants) ranks first `gpt-6.3-astra@max`, `claude-fable-5-2@high`, `claude-sonnet-5-5@max`, `gpt-6.2-sol@max`, `claude-fable-5-1@max`, `gpt-6.2-astra@max`, `claude-opus-5-5@max`, `gpt-6-astra@max`, `claude-haiku-5-5@max`, `gpt-6.1-terra@max`.
- Terminal / infra (primary: aa): vals · terminal-bench 4.1 · accuracy (9 variants) ranks first `gpt-6.3-astra@max`, `claude-fable-5-2@high`, `gpt-6.2-astra@max`.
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
[VCB 1-100 v1.1](https://www.vals.ai/benchmarks/vcb-1-100-v1-1), ProgramBench), [MacroscopeBench](https://www.macroscope.com/benchmark),
[Vercel DeepSecBench](https://vercel.com/ai-gateway/leaderboards/deepsecbench), and, through
[Epoch AI's benchmark data](https://epoch.ai/data/benchmark_data.zip), FrontierCode, FrontierSWE,
MirrorCode and APEX-Agents. Figures belong to their operators; follow the links for the numbers.
The plan allowance in the cost basis is the vendor's own statement about its plans, not a
measurement: [OpenAI, Introducing GPT-6.3 Astra](https://openai.com/index/introducing-gpt-6-3-astra/).
