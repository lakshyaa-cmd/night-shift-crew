# Night Shift report: arogozhnikov-einops

## What went wrong
- The night stopped: reached 2 files

## Needs your attention
The model suspects these. Check each one by hand.

- `einops/_torch_specific.py`: TorchJitBackend.add_axes produces repeating values instead of expanding dimensions correctly according to pos2len.

## Summary
- Files with new tests: 2 of 2
- Tests kept (each passed 3 runs in a row): 13
- Planted bugs caught: 17/40 (42%)
- Of those, ML bugs: 2/2 (100%)
- Real past bugs the tests would have caught: 1/3 (4 could not run)
- Flaky tests sent back for repair: 0
- Model spend: $0.04 ($0.02 per tested file)

## Per file
| File | Coverage before | New tests alone | Tests | Planted bugs | ML bugs | Past bugs | Cost |
|---|---|---|---|---|---|---|---|
| `einops/_torch_specific.py` | 67.07% | 59.76% | 5 | 10/20 | 2/2 | 1/1 (1 could not run) | $0.01 |
| `einops/einops.py` | 94.04% | 50.0% | 8 | 7/20 | – | 0/2 (3 could not run) | $0.03 |
