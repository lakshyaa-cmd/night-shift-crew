# Night Shift report: karpathy-micrograd

## What went wrong
- Nothing.

## Needs your attention
The model suspects these. Check each one by hand.

- `micrograd/nn.py`: A parameter's gradient can occasionally be zero depending on the initialization and input, causing its data to remain unchanged after an SGD step.

## Summary
- Files with new tests: 2 of 2
- Tests kept (each passed 3 runs in a row): 15
- Planted bugs caught: 33/38 (87%)
- Of those, ML bugs: none planted
- Real past bugs the tests would have caught: 1/1
- Flaky tests sent back for repair: 0
- Model spend: $0.01 ($0.01 per tested file)

## Per file
| File | Coverage before | New tests alone | Tests | Planted bugs | ML bugs | Past bugs | Cost |
|---|---|---|---|---|---|---|---|
| `micrograd/nn.py` | 0.0% | 100.0% | 6 | 15/18 | – | – | $0.01 |
| `micrograd/engine.py` | 96.92% | 100.0% | 9 | 18/20 | – | 1/1 | $0.00 |

> `engine.py` was rescored the same night with the same tests. Two of the first 20 planted bugs (`Value` → `Value`) changed nothing, so no test could catch them. The timeline still shows the first score, 17 of 20.
