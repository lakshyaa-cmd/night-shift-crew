# Night Shift report

## What went wrong
- item-2 `src/rrulestr.ts`: gave up at test: tests for src/rrulestr.ts still fail after 2 repairs: 1 failing, 0 flaky
- item-4 `src/datetime.ts`: gave up at test: Model provider google:gemini-3.5-flash-lite stream ended before a finish_reason or [DONE] (chat.completions): the answer is incomplete.

## Needs your attention
- `src/nlp/parsetext.ts`: decodeNTH matches 'nth' using ttr.value[1] without verifying if ttr.value is null or matched properly.
- `src/parseoptions.ts`: parseOptions does not correctly separate byweekday and bynweekday arrays when multiple mixed weekday formats are provided, resulting in null for bynweekday instead of the expected [[3, 2]].

## Summary
- Files with new tests: 2 of 4
- Tests kept (each passed 3 runs in a row): 36
- Planted bugs caught (mutation score): 17/34 (50%)
- Real past bugs the tests would have caught: 0/10
- Flaky tests removed: 0
- Model spend: $0.21 ($0.11 per tested file)

## Per file
| File | Coverage before | New tests alone | Tests | Mutants caught | Past bugs | Cost |
|---|---|---|---|---|---|---|
| `src/nlp/parsetext.ts` | 55.45% | 61.81% | 12 | 7/18 | 0/5 | $0.01 |
| `src/rrulestr.ts` | 91.75% | – | – | – | – | $0.04 |
| `src/parseoptions.ts` | 94.06% | 98.3% | 24 | 10/16 | 0/5 | $0.05 |
| `src/datetime.ts` | 93.47% | – | – | – | – | $0.12 |
