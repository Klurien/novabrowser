# Development model lock

This repository pins the default coding-agent model used by OpenCode. It is a
development tool, **not** a runtime dependency of NovaBrowser and not something
that ships in the browser binaries.

## Locked model

| Field | Value |
| --- | --- |
| Runtime ref | `opencode/deepseek-v4.1-flash-free` |
| Upstream model | DeepSeek V4.1 Flash 1017 |
| Upstream repo | [`deepseek-ai/DeepSeek-V4.1-Flash-1017`](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1017) |
| Upstream revision | `08c8657f02291e11b6f6b63e0e16014f8e748518` |
| Released | 2026-10-17 |
| License | MIT |
| Context | 1,000,000 tokens |
| Weights size | 510,750,942,072 bytes (~511 GB, FP8/int8) |
| Provider cost | $0 input / $0 output on the OpenCode free endpoint |

The OpenCode model entry was published on 2026-10-17, which matches the
`1017` checkpoint. The free endpoint is convenient for development; the
upstream MIT weights are the escape hatch if the endpoint changes.

## Why this model

As of **2026-12-03**, BenchLM's open-weight leaderboard placed DeepSeek V4.1
Flash 1017 at **#1 open-weight overall (70.3)**, with a coding score of 77.6 —
statistically tied with MiniMax M3.1 Flash at 77.7:

- <https://benchlm.ai/best/open-source>
- <https://benchlm.ai/coding>

Kimi K3.1 Pro is statistically level on the overall score (69.7), but its
Hugging Face model card uses a custom `license: other` rather than MIT. GLM-5.3
is open-weight but scored lower on the coding board. DeepSeek V4.1 Flash 1017
is the best current pick that is both top-ranked **and** downloadable under a
permissive MIT license.

This is a dated choice, not a permanent truth. The 90% intervals overlap at the
top, and "best" depends on the task, hardware, and serving budget.

## What "locked" means

1. `opencode.json` sets the repo's default model to the exact runtime ref.
2. `models.lock.json` records the upstream repository, revision, license, and
   selection evidence.
3. `npm run model:check` verifies that the config and lock still agree.

Changing the model requires updating both files in the same commit. Do not
silently switch the default; re-run the benchmark check and note the date.

```bash
npm run model:check
```

## Self-hosting fallback

The weights are not vendored in this repository. A 511 GB model does not belong
in Git or Git LFS. If the hosted endpoint is unavailable, download the exact
revision and serve it with vLLM or SGLang on a multi-GPU host:

```bash
hf download deepseek-ai/DeepSeek-V4.1-Flash-1017 \
  --revision 08c8657f02291e11b6f6b63e0e16014f8e748518 \
  --local-dir ./models/deepseek-v4.1-flash-1017
```

Then point an OpenAI-compatible provider at the local endpoint. Keep the
downloaded weights outside Git.

## Caveats

- The free OpenCode endpoint has no SLA and may be rate-limited or retired. The
  lock guarantees reproducibility of the configuration, not availability.
- Benchmark numbers are third-party/vendor-reported and can change with
  scaffolding, quantization, and test contamination.
- This model is for repository development. NovaBrowser's ad blocker, tab
  engine, and renderer do not call it.
