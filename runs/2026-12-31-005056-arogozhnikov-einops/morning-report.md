# Night Shift report: arogozhnikov-einops

## What went wrong
- The night stopped: reached 2 files
- `einops/layers/flax.py`: test: tests still fail after 2 repairs: 1 skipped in 0.02s

## Needs your attention
- No suspected bugs.

## Summary
- Files with new tests: 1 of 2
- Tests kept (each passed 3 runs in a row): 5
- Planted bugs caught: 3/20 (15%)
- Of those, ML bugs: 0/6 (0%)
- Real past bugs the tests would have caught: 0/3 (2 could not run)
- Flaky tests sent back for repair: 0
- Model spend: $0.03 ($0.03 per tested file)

## Per file
| File | Coverage before | New tests alone | Tests | Planted bugs | ML bugs | Past bugs | Cost |
|---|---|---|---|---|---|---|---|
| `einops/_backends.py` | 58.45% | 54.18% | 5 | 3/20 | 0/6 | 0/3 (2 could not run) | $0.01 |
| `einops/layers/flax.py` | 0.0% | – | – | – | – | – | $0.02 |
