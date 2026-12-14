# Synthetic trial receipts

These historical receipts describe local synthetic runs. The digest in each paired JSON identifies that run's compiled JS, not the current release checkout.

| Paired task run | Passed (Bridge / local) | Calls (Bridge / local) | Displayed response bytes (Bridge / local) |
| --- | ---: | ---: | ---: |
| [Earlier compact candidate](paired-final-receipt.json) | 3/3 / 3/3 | 32 / 31 | 27,134 / 10,734 |
| [Paths-only candidate](paired-paths-receipt.json) | 3/3 / 3/3 | 30 / 35 | 13,586 / 11,306 |
| [Paths and raw reads candidate](paired-text-receipt.json) | 3/3 / 3/3 | 32 / 34 | 11,811 / 10,958 |

The last pair matched correctness and used two fewer calls, but the Bridge returned about 8% more tool text. Different agent choices, small samples, and a bounded local baseline prevent a general performance or causal claim from these paired runs. The [fixed read replay](read-replay.json) isolates the output representation on 23 reads: 5,373 → 3,377 displayed UTF-8 bytes (37% less), with byte-for-byte equality to direct file reads. The [compiled workflow receipt](candidate-workflows.json) is a separate historical local stdio smoke test, not an agent comparison.

No production data, direct provider calls, paid-model receipts, token-cost measurements, or end-to-end model latency measurements are included. Reproduce with the [paired runner and fixed-read replay](../../evals/agent-task/README.md).
