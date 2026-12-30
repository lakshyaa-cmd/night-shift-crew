# Night Shift report

## What went wrong
- item-2 `src/rrulestr.ts`: gave up at test: tests for src/rrulestr.ts still fail after 2 repairs: 1 failing, 0 flaky
- item-4 `src/datetime.ts`: gave up at test: Model provider google:gemini-3.5-flash-lite stream ended before a finish_reason or [DONE] (chat.completions): the answer is incomplete.
- item-10 `src/iter/index.ts`: gave up at test: tests for src/iter/index.ts still fail after 2 repairs: 3 failing, 0 flaky
- item-12 `src/iterinfo/monthinfo.ts`: gave up at test: Model provider google:gemini-3.5-flash-lite stream ended before a finish_reason or [DONE] (chat.completions): the answer is incomplete.

## Needs your attention
- `src/nlp/parsetext.ts`: decodeNTH matches 'nth' using ttr.value[1] without verifying if ttr.value is null or matched properly.
- `src/parseoptions.ts`: parseOptions does not correctly separate byweekday and bynweekday arrays when multiple mixed weekday formats are provided, resulting in null for bynweekday instead of the expected [[3, 2]].
- `src/parsestring.ts`: parseString returns interval with trailing whitespace instead of a trimmed number.
- `src/parsestring.ts`: parseString fails to parse TZID property correctly from the combined rfc string.
- `src/dateutil.ts`: combine falls back to local time interpretation or shifts hours incorrectly when time is falsy.
- `src/helpers.ts`: padStart incorrectly truncates padding string calculation when targetLength is smaller than str.length or uses naive division.
- `src/rrule.ts`: parseString might fail or return null for invalid strings leading to undefined options in RRule.fromString

## Summary
- Files with new tests: 10 of 14
- Tests kept (each passed 3 runs in a row): 166
- Planted bugs caught (mutation score): 129/174 (74%)
- Real past bugs the tests would have caught: 0/2 (26 could not run)
- Flaky tests removed: 0
- Model spend: $0.66 ($0.07 per tested file)

## Per file
| File | Coverage before | New tests alone | Tests | Mutants caught | Past bugs | Cost |
|---|---|---|---|---|---|---|
| `src/nlp/parsetext.ts` | 55.45% | 61.81% | 12 | 7/18 | 0/0 (3 could not run) | $0.01 |
| `src/rrulestr.ts` | 91.75% | – | – | – | – | $0.04 |
| `src/parseoptions.ts` | 94.06% | 98.3% | 24 | 10/16 | 0/0 (5 could not run) | $0.05 |
| `src/datetime.ts` | 93.47% | – | – | – | – | $0.12 |
| `src/nlp/totext.ts` | 96.64% | 62.01% | 14 | 10/19 | 0/0 (4 could not run) | $0.18 |
| `src/parsestring.ts` | 94.44% | 97.22% | 8 | 19/20 | 0/0 (4 could not run) | $0.02 |
| `src/dateutil.ts` | 95.52% | 100% | 24 | 16/19 | 0/1 (2 could not run) | $0.06 |
| `src/helpers.ts` | 96.07% | 100% | 29 | 15/17 | – | $0.01 |
| `src/optionstostring.ts` | 96.22% | 96.22% | 8 | 9/13 | 0/0 (2 could not run) | $0.01 |
| `src/iter/index.ts` | 97.4% | – | – | – | – | $0.04 |
| `src/weekday.ts` | 91.66% | 100% | 19 | 13/15 | 0/0 (1 could not run) | $0.01 |
| `src/iterinfo/monthinfo.ts` | 96.55% | – | – | – | – | $0.07 |
| `src/iterresult.ts` | 97.05% | 100% | 15 | 18/20 | 0/0 (1 could not run) | $0.03 |
| `src/rrule.ts` | 98.78% | 97.56% | 13 | 12/17 | 0/1 (4 could not run) | $0.01 |
