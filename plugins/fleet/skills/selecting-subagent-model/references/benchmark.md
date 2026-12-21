# Artificial Analysis Intelligence Index v5.1, snapshot 2026-12-21

Historical routing priors, not live measurements. Index is higher-is-better; cost is USD per
benchmark task; est. marks a cost the benchmark did not publish; (provisional) marks a model
whose figures the source marks as preliminary, for example a re-run pending or a cost that does
not yet include a pricing tier; the reason is in the benchmark run's evidence ledger.
Agent type is the call's `subagent_type`, one per model; Effort is the named `effort` the call
passes with it (n/a: the model has no effort control, so the call passes none).
Lists the models the shipped rules (fleet.default.json) mention, at the efforts those rules give
them (every named level for a model they give none); the figures come from models.json.

| Model | Agent type | Effort | Index | $ per task | Index per $ | Output tokens/s |
|---|---|---|---:|---:|---:|---:|
| Claude Fable 5.1 | `fleet:claude-fable-5-1` | low | not published | not published | n/a | 82 |
| Claude Fable 5.1 | `fleet:claude-fable-5-1` | medium | not published | not published | n/a | 81 |
| Claude Fable 5.1 | `fleet:claude-fable-5-1` | high | not published | not published | n/a | 83 |
| Claude Fable 5.1 | `fleet:claude-fable-5-1` | xhigh | not published | not published | n/a | 86 |
| Claude Fable 5.1 | `fleet:claude-fable-5-1` | max | not published | not published | n/a | 87 |
| Claude Opus 5.5 | `fleet:claude-opus-5-5` | low | 32 | 1.16 | 27.6 | 109 |
| Claude Opus 5.5 | `fleet:claude-opus-5-5` | medium | 45 | 2.91 | 15.5 | 111 |
| Claude Opus 5.5 | `fleet:claude-opus-5-5` | high | 48 | 4.17 | 11.5 | 110 |
| Claude Opus 5.5 | `fleet:claude-opus-5-5` | xhigh | 54 | 7.40 | 7.3 | 114 |
| Claude Opus 5.5 | `fleet:claude-opus-5-5` | max | 55 | 12.22 | 4.5 | 119 |
| Claude Sonnet 5.5 (provisional) | `fleet:claude-sonnet-5-5` | low | 23 | 0.63 | 36.5 | 134 |
| Claude Sonnet 5.5 (provisional) | `fleet:claude-sonnet-5-5` | medium | 28 | 0.94 | 29.8 | 143 |
| Claude Sonnet 5.5 (provisional) | `fleet:claude-sonnet-5-5` | high | 38 | 1.98 | 19.2 | 142 |
| Claude Sonnet 5.5 (provisional) | `fleet:claude-sonnet-5-5` | xhigh | 46 | 4.96 | 9.3 | 142 |
| Claude Sonnet 5.5 (provisional) | `fleet:claude-sonnet-5-5` | max | 52 | 12.25 | 4.2 | 153 |
| Claude Haiku 5.5 (provisional) | `fleet:claude-haiku-5-5` | low | 17 | 0.18 | 94.4 | 228 |
| Claude Haiku 5.5 (provisional) | `fleet:claude-haiku-5-5` | medium | 22 | 0.46 | 47.8 | 230 |
| Claude Haiku 5.5 (provisional) | `fleet:claude-haiku-5-5` | high | 26 | 0.84 | 31 | 231 |
| Claude Haiku 5.5 (provisional) | `fleet:claude-haiku-5-5` | xhigh | 31 | 1.33 | 23.3 | 242 |
| Claude Haiku 5.5 (provisional) | `fleet:claude-haiku-5-5` | max | 34 | 2.28 | 14.9 | 260 |
| Claude Fable 5.2 | `fleet:claude-fable-5-2` | low | 51 | 3.74 | 13.6 | 110 |
| Claude Fable 5.2 | `fleet:claude-fable-5-2` | medium | 54 | 4.61 | 11.7 | 108 |
| Claude Fable 5.2 | `fleet:claude-fable-5-2` | high | 58 | 11.00 | 5.3 | 110 |
| Claude Fable 5.2 | `fleet:claude-fable-5-2` | xhigh | 59 | 18.26 | 3.2 | 110 |
| Claude Fable 5.2 | `fleet:claude-fable-5-2` | max | 62 | 32.63 | 1.9 | 110 |
| Claude Opus 5.6 | `fleet:claude-opus-5-6` | low | 59 | 1.42 | 41.5 | not published |
| Claude Opus 5.6 | `fleet:claude-opus-5-6` | medium | 59 | 1.58 | 37.3 | not published |
| Claude Opus 5.6 | `fleet:claude-opus-5-6` | high | 61 | 2.12 | 28.8 | not published |
| Claude Opus 5.6 | `fleet:claude-opus-5-6` | xhigh | 62 | 3.35 | 18.5 | not published |
| Claude Opus 5.6 | `fleet:claude-opus-5-6` | max | 65 | 11.37 | 5.7 | not published |
| Claude Sonnet 5.6 | `fleet:claude-sonnet-5-6` | low | 46 | 0.55 | 83.6 | not published |
| Claude Sonnet 5.6 | `fleet:claude-sonnet-5-6` | medium | 49 | 0.73 | 67.1 | not published |
| Claude Sonnet 5.6 | `fleet:claude-sonnet-5-6` | high | 54 | 1.40 | 38.6 | not published |
| Claude Sonnet 5.6 | `fleet:claude-sonnet-5-6` | xhigh | 57 | 2.80 | 20.4 | not published |
| Claude Sonnet 5.6 | `fleet:claude-sonnet-5-6` | max | 59 | 7.82 | 7.5 | not published |
| GPT-6 Astra | `fleet:gpt-6-astra` | low | not published | not published | n/a | 60 |
| GPT-6 Astra | `fleet:gpt-6-astra` | medium | not published | not published | n/a | 66 |
| GPT-6 Astra | `fleet:gpt-6-astra` | high | not published | not published | n/a | 63 |
| GPT-6 Astra | `fleet:gpt-6-astra` | xhigh | not published | not published | n/a | 61 |
| GPT-6 Astra | `fleet:gpt-6-astra` | max | not published | not published | n/a | 63 |
| GPT-6.1 Sol | `fleet:gpt-6.1-sol` | low | not published | not published | n/a | 44 |
| GPT-6.1 Sol | `fleet:gpt-6.1-sol` | medium | not published | not published | n/a | 46 |
| GPT-6.1 Sol | `fleet:gpt-6.1-sol` | high | not published | not published | n/a | 47 |
| GPT-6.1 Sol | `fleet:gpt-6.1-sol` | xhigh | not published | not published | n/a | 46 |
| GPT-6.1 Sol | `fleet:gpt-6.1-sol` | max | not published | not published | n/a | 48 |
| GPT-6 Luna | `fleet:gpt-6-luna` | low | 9 | 0.0048 | 1875 | 123 |
| GPT-6 Luna | `fleet:gpt-6-luna` | medium | 16 | 0.0524 | 305.3 | 131 |
| GPT-6 Luna | `fleet:gpt-6-luna` | high | 19 | 0.11 | 172.7 | 133 |
| GPT-6 Luna | `fleet:gpt-6-luna` | xhigh | 21 | 0.16 | 131.3 | 131 |
| GPT-6 Luna | `fleet:gpt-6-luna` | max | 24 | 0.27 | 88.9 | 144 |
| GPT-6.1 Terra | `fleet:gpt-6.1-terra` | low | 25 | 0.0783 | 319.3 | 59 |
| GPT-6.1 Terra | `fleet:gpt-6.1-terra` | medium | 34 | 0.20 | 170 | 56 |
| GPT-6.1 Terra | `fleet:gpt-6.1-terra` | high | 38 | 0.31 | 122.6 | 59 |
| GPT-6.1 Terra | `fleet:gpt-6.1-terra` | xhigh | 41 | 0.46 | 89.1 | 58 |
| GPT-6.1 Terra | `fleet:gpt-6.1-terra` | max | 47 | 1.08 | 43.5 | 60 |
| GPT-6.2 Astra | `fleet:gpt-6.2-astra` | low | not published | not published | n/a | 52 |
| GPT-6.2 Astra | `fleet:gpt-6.2-astra` | medium | not published | not published | n/a | 53 |
| GPT-6.2 Astra | `fleet:gpt-6.2-astra` | high | not published | not published | n/a | 57 |
| GPT-6.2 Astra | `fleet:gpt-6.2-astra` | xhigh | not published | not published | n/a | 52 |
| GPT-6.2 Astra | `fleet:gpt-6.2-astra` | max | not published | not published | n/a | 58 |
| GPT-6.2 Sol | `fleet:gpt-6.2-sol` | low | 36 | 0.22 | 163.6 | 65 |
| GPT-6.2 Sol | `fleet:gpt-6.2-sol` | medium | 48 | 0.47 | 102.1 | 69 |
| GPT-6.2 Sol | `fleet:gpt-6.2-sol` | high | 51 | 0.65 | 78.5 | 69 |
| GPT-6.2 Sol | `fleet:gpt-6.2-sol` | xhigh | 52 | 0.73 | 71.2 | 69 |
| GPT-6.2 Sol | `fleet:gpt-6.2-sol` | max | 54 | 1.14 | 47.4 | 68 |
| GPT-6.3 Astra | `fleet:gpt-6.3-astra` | low | 39 | 0.41 | 95.1 | 55 |
| GPT-6.3 Astra | `fleet:gpt-6.3-astra` | medium | 54 | 1.20 | 45 | 57 |
| GPT-6.3 Astra | `fleet:gpt-6.3-astra` | high | 58 | 2.39 | 24.3 | 57 |
| GPT-6.3 Astra | `fleet:gpt-6.3-astra` | xhigh | 59 | 3.37 | 17.5 | 54 |
| GPT-6.3 Astra | `fleet:gpt-6.3-astra` | max | 61 | 8.06 | 7.6 | 55 |

## Plan usage

The $ per task above, Index per $ and the escalation ladder below are API prices. On a
subscription a task draws on the plan's included usage instead; where a vendor states an
allowance that differs from the API price, it is listed here:

- GPT-6.3 Astra: on ChatGPT Plus, Pro and Business (included usage, Standard speed) the vendor gives it 3x the GPT-6.2 Astra usage at the same API price, so a task there costs about 1/3 of its $ per task. Source: https://openai.com/index/introducing-gpt-6-3-astra/

## Escalation ladder

Every measured point, cheapest first; a point is a step when its Index beats every cheaper point.
A point off the ladder is dominated on this benchmark: some step reaches at least its Index for no
more cost per task. The general Index is not task competence; the per-class table decides first.

| Step | Model and effort | Index | $ per task |
|---:|---|---:|---:|
| 1 | GPT-6 Luna low | 9 | 0.0048 |
| 2 | GPT-6 Luna medium | 16 | 0.0524 |
| 3 | GPT-6.1 Terra low | 25 | 0.0783 |
| 4 | GPT-6.1 Terra medium | 34 | 0.20 |
| 5 | GPT-6.2 Sol low | 36 | 0.22 |
| 6 | GPT-6.1 Terra high | 38 | 0.31 |
| 7 | GPT-6.3 Astra low | 39 | 0.41 |
| 8 | GPT-6.1 Terra xhigh | 41 | 0.46 |
| 9 | GPT-6.2 Sol medium | 48 | 0.47 |
| 10 | GPT-6.2 Sol high | 51 | 0.65 |
| 11 | GPT-6.2 Sol xhigh | 52 | 0.73 |
| 12 | GPT-6.2 Sol max | 54 | 1.14 |
| 13 | Claude Opus 5.6 low | 59 | 1.42 |
| 14 | Claude Opus 5.6 high | 61 | 2.12 |
| 15 | Claude Opus 5.6 xhigh | 62 | 3.35 |
| 16 | Claude Opus 5.6 max | 65 | 11.37 |

## Substitutions

Each point off the ladder, with the cheapest step whose Index is at least as high.

| Point | Index / $ per task | Substitute on this benchmark | Index / $ per task |
|---|---|---|---|
| GPT-6 Luna high | 19 / 0.11 | GPT-6.1 Terra low | 25 / 0.0783 |
| GPT-6 Luna xhigh | 21 / 0.16 | GPT-6.1 Terra low | 25 / 0.0783 |
| Claude Haiku 5.5 low | 17 / 0.18 | GPT-6.1 Terra low | 25 / 0.0783 |
| GPT-6 Luna max | 24 / 0.27 | GPT-6.1 Terra low | 25 / 0.0783 |
| Claude Haiku 5.5 medium | 22 / 0.46 | GPT-6.1 Terra low | 25 / 0.0783 |
| Claude Sonnet 5.6 low | 46 / 0.55 | GPT-6.2 Sol medium | 48 / 0.47 |
| Claude Sonnet 5.5 low | 23 / 0.63 | GPT-6.1 Terra low | 25 / 0.0783 |
| Claude Sonnet 5.6 medium | 49 / 0.73 | GPT-6.2 Sol high | 51 / 0.65 |
| Claude Haiku 5.5 high | 26 / 0.84 | GPT-6.1 Terra medium | 34 / 0.20 |
| Claude Sonnet 5.5 medium | 28 / 0.94 | GPT-6.1 Terra medium | 34 / 0.20 |
| GPT-6.1 Terra max | 47 / 1.08 | GPT-6.2 Sol medium | 48 / 0.47 |
| Claude Opus 5.5 low | 32 / 1.16 | GPT-6.1 Terra medium | 34 / 0.20 |
| GPT-6.3 Astra medium | 54 / 1.20 | GPT-6.2 Sol max | 54 / 1.14 |
| Claude Haiku 5.5 xhigh | 31 / 1.33 | GPT-6.1 Terra medium | 34 / 0.20 |
| Claude Sonnet 5.6 high | 54 / 1.40 | GPT-6.2 Sol max | 54 / 1.14 |
| Claude Opus 5.6 medium | 59 / 1.58 | Claude Opus 5.6 low | 59 / 1.42 |
| Claude Sonnet 5.5 high | 38 / 1.98 | GPT-6.1 Terra high | 38 / 0.31 |
| Claude Haiku 5.5 max | 34 / 2.28 | GPT-6.1 Terra medium | 34 / 0.20 |
| GPT-6.3 Astra high | 58 / 2.39 | Claude Opus 5.6 low | 59 / 1.42 |
| Claude Sonnet 5.6 xhigh | 57 / 2.80 | Claude Opus 5.6 low | 59 / 1.42 |
| Claude Opus 5.5 medium | 45 / 2.91 | GPT-6.2 Sol medium | 48 / 0.47 |
| GPT-6.3 Astra xhigh | 59 / 3.37 | Claude Opus 5.6 low | 59 / 1.42 |
| Claude Fable 5.2 low | 51 / 3.74 | GPT-6.2 Sol high | 51 / 0.65 |
| Claude Opus 5.5 high | 48 / 4.17 | GPT-6.2 Sol medium | 48 / 0.47 |
| Claude Fable 5.2 medium | 54 / 4.61 | GPT-6.2 Sol max | 54 / 1.14 |
| Claude Sonnet 5.5 xhigh | 46 / 4.96 | GPT-6.2 Sol medium | 48 / 0.47 |
| Claude Opus 5.5 xhigh | 54 / 7.40 | GPT-6.2 Sol max | 54 / 1.14 |
| Claude Sonnet 5.6 max | 59 / 7.82 | Claude Opus 5.6 low | 59 / 1.42 |
| GPT-6.3 Astra max | 61 / 8.06 | Claude Opus 5.6 high | 61 / 2.12 |
| Claude Fable 5.2 high | 58 / 11.00 | Claude Opus 5.6 low | 59 / 1.42 |
| Claude Opus 5.5 max | 55 / 12.22 | Claude Opus 5.6 low | 59 / 1.42 |
| Claude Sonnet 5.5 max | 52 / 12.25 | GPT-6.2 Sol xhigh | 52 / 0.73 |
| Claude Fable 5.2 xhigh | 59 / 18.26 | Claude Opus 5.6 low | 59 / 1.42 |
| Claude Fable 5.2 max | 62 / 32.63 | Claude Opus 5.6 xhigh | 62 / 3.35 |
