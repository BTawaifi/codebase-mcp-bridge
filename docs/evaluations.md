# Reproducible evaluations

Codebase MCP Bridge is an execution layer for coding tools. This report scores the bridge's observable behavior separately from any model's ability to choose tools or complete a coding task.

## Results

Windows x64, Node 26.12.1; default local stdio, no model API, no production data. Baseline server: `fda88d4`; upgraded server: `8fdf99b`. Each scenario starts a new server against a disposable fixture. The client uses the same assertions against both releases.

| Workflow | Before | After |
| --- | --- | --- |
| Discover required tools | Pass | Pass |
| Get matching batched and individual search results | Pass | Pass |
| Read only a requested line | Pass | Pass |
| Detect a broken check and verify the fix | Pass | Pass |
| Restore a file exactly with ordinary rollback | Pass | Pass |
| Refuse rollback rather than overwrite a later human edit | **Fail** | **Pass** |

The old build returned success while replacing the later edit. The upgraded build returned a conflict and preserved the later text exactly. The rollback check **fails on the known-bad build**; it isn't a test that passes either way.

## Local latency and response size

One run of 40 paired samples after five warm-up pairs. Each task searches for three different symbols across 120 fixture files and must return the same three paths in order. Which method runs first alternates each pair. Time measures the local MCP tool round trip, excluding process startup and model inference. Bytes are UTF-8 serialized tool results, not transport bytes or tokens.

| Same search task | Tool calls | Median | p95 | Median result bytes |
| --- | ---: | ---: | ---: | ---: |
| Three individual searches, sequential | 3 | 98.73 ms | 110.87 ms | 960 |
| One batched search | 1 | 49.40 ms | 55.84 ms | 830 |

These numbers are specific to this machine and workload. They compare two calling patterns on the upgraded build, not the old and new builds' speed. They are not model latency or cost savings.

## Shared ripgrep follow-up

Control: commit a74f985. Same Windows host, Node 26.12.1, 120 files, and 40 measured pairs per run. Two runs per build in control / candidate / candidate / control order, after builds/tests finished.

| Three literal searches in one MCP call | Median range across runs | p95 range across runs | Median result bytes |
| --- | ---: | ---: | ---: |
| Before: three ripgrep invocations | 46.45–47.41 ms | 51.13–55.52 ms | 830 |
| After: one ripgrep invocation | 33.73–34.73 ms | 39.09–42.75 ms | 830 |

All four runs matched the fixture assertions. The optimization applies only to compatible case-sensitive ASCII literal queries sharing an explicit glob and requiring no context. Regex, mixed options, custom ripgrep configuration, oversized combined output and a timed-out shared scan retain the per-query path. No result cache is used: later edits are visible immediately. An earlier run during concurrent build/test activity had noisier tail latency, so these are quiet-run measurements, not a p95 guarantee under load.

## Reproduce

```sh
npm ci
npm run build
npm run eval
node scripts/eval-bridge.mjs --perf --json
```

To retest a previously built server, supply `--server` and an absolute path to its `dist/stdio.js`. A failed workflow makes the command exit nonzero. CI runs the six functional workflows but leaves timing measurements out of its pass/fail gate.

## Measure actual model cost and latency

No paid model was called for this report. To compare an agent with and without the bridge, pin the model/version, task IDs, repository snapshots, prompts, retry limits, and output scoring. Use the same success rule in both arms. Record all model calls, including failed attempts and retries, and wall time from the first model request through the final judged outcome. Keep prompt text, credentials, and repository data out of the usage file. Prefer repeated, interleaved runs rather than drawing conclusions from two tasks.

The offline calculator accepts records shaped like [this synthetic example](eval-example-usage.json). `requests` contains provider usage objects, or objects wrapping a `usage` field as OpenAI Responses API results do. Set `success` only after checking the task's expected output. Request totals include failures and retries. Use one rate card per run; split by model or pricing tier if they differ. If cached input is not reported it is counted as uncached. The result is an **estimate**, not a bill; it doesn't include tool fees, tax or infrastructure.

```sh
node scripts/eval-model-cost.mjs docs/eval-example-usage.json --input 1 --cached 0.1 --output 5
```

The rates and usage in that command are illustrative only. Replace the rates with the provider's actual USD prices per million tokens for your evaluation. The calculator reports median and p95 wall time, success rate, token totals, and estimated spend per successful task, including the cost of unsuccessful attempts.


## Mixed-batch follow-up

Matched, interleaved comparison against commit 46c2f32 on Windows, Node 26.12.1.
Each workload used eight warm-up pairs and 24 measured pairs, sequential A/B then
B/A. Fixtures use generated files and sparse exact matches. The harness checks
the complete parsed response on every pair.

| Fixture and six-query workload | p50 before → after | p95 before → after |
| --- | ---: | ---: |
| 120 files, no glob | 82 → 35 ms | 99 → 41 ms |
| 120 files, mixed globs | 79 → 37 ms | 87 → 44 ms |
| 3,000 files, no glob | 292 → 76 ms | 327 → 87 ms |
| 3,000 files, mixed globs | 335 → 101 ms | 464 → 130 ms |

The existing same-glob sparse control was essentially flat at the median
(33 ms on 120 files, about 69 ms on 3,000 files). The all-miss control showed
no clear win. Returned results and response sizes matched. Compatible literals
now share scans inside a mixed request, including when there is no glob. Regex,
context and other incompatible queries use their original path. Oversized or
timed-out combined scans fall back and can still incur a second pass. No
cross-request result cache, model latency improvement, or production timings
are implied.

```sh
node scripts/eval-search-matrix.mjs --baseline /path/to/old/dist/stdio.js --candidate dist/stdio.js --pairs 60
```

A two-thread ripgrep trial was rejected. At 3,000 files, the six-query no-glob workload rose from 75 to 119 ms median and from 85 to 422 ms p95 in a separate 20-pair comparison. The bridge keeps ripgrep default thread selection.
