# Night Shift report

## What went wrong
- item-2 `src/locales/zh/hans/parsers/ZHHansTimeExpressionParser.ts`: gave up at test: Model provider google:gemini-3.5-flash-lite stream ended before a finish_reason or [DONE] (chat.completions): the answer is incomplete.
- item-3 `src/locales/it/parsers/ITRelativeDateFormatParser.ts`: gave up at test: tool must run exactly once
- item-5 `src/locales/ar/parsers/ARTimeExpressionParser.ts`: gave up at test: tests for src/locales/ar/parsers/ARTimeExpressionParser.ts still fail after 2 repairs: suite does not compile
- item-10 `src/common/parsers/AbstractTimeExpressionParser.ts`: gave up at test: tests for src/common/parsers/AbstractTimeExpressionParser.ts still fail after 2 repairs: 3 failing, 0 flaky
- item-13 `src/locales/it/parsers/ITTimeUnitCasualRelativeFormatParser.ts`: gave up at test: Model provider google:gemini-3.5-flash-lite stream ended before a finish_reason or [DONE] (chat.completions): the answer is incomplete.

## Needs your attention
- `src/locales/zh/hant/parsers/ZHHantTimeExpressionParser.ts`: The parser fails to apply the afternoon modifier correctly to the end time in ranges like 下午1點到3點, returning hour 3 instead of 15.
- `src/locales/it/parsers/ITCasualDateParser.ts`: Parsing "ieri sera" with an early morning reference date returns the previous day instead of the current day.
- `src/locales/it/refiners/ITExtractYearSuffixRefiner.ts`: Short numbers like 2-digit years are incorrectly parsed as year suffixes instead of being ignored.
- `src/locales/sv/constants.ts`: INTEGER_WORD_DICTIONARY has a typo in key "trettiо" using a Cyrillic 'о' instead of a Latin 'o'.

## Summary
- Files with new tests: 10 of 15
- Tests kept (each passed 3 runs in a row): 50
- Planted bugs caught (mutation score): 55/137 (40%)
- Real past bugs the tests would have caught: 3/8
- Flaky tests removed: 0
- Model spend: $0.57 ($0.06 per tested file)

## Per file
| File | Coverage before | New tests alone | Tests | Mutants caught | Past bugs | Cost |
|---|---|---|---|---|---|---|
| `src/locales/zh/hant/parsers/ZHHantTimeExpressionParser.ts` | 65.6% | 44.48% | 5 | 1/12 | 1/3 | $0.02 |
| `src/locales/zh/hans/parsers/ZHHansTimeExpressionParser.ts` | 84.6% | – | – | – | – | $0.15 |
| `src/locales/it/parsers/ITRelativeDateFormatParser.ts` | 53.4% | – | – | – | – | $0.02 |
| `src/locales/ar/parsers/ARRelativeDateFormatParser.ts` | 56.8% | 100% | 2 | 0/7 | – | $0.01 |
| `src/locales/ar/parsers/ARTimeExpressionParser.ts` | 75.9% | – | – | – | – | $0.03 |
| `src/locales/it/parsers/ITTimeExpressionParser.ts` | 43.5% | 96.87% | 1 | 9/20 | 0/1 | $0.01 |
| `src/locales/it/constants.ts` | 73.9% | 86.56% | 14 | 8/19 | 0/1 | $0.02 |
| `src/locales/it/parsers/ITCasualDateParser.ts` | 64.4% | 75% | 2 | 0/10 | 0/1 | $0.01 |
| `src/locales/id/parsers/IDRelativeDateFormatParser.ts` | 72.3% | 100% | 2 | 13/15 | – | $0.06 |
| `src/common/parsers/AbstractTimeExpressionParser.ts` | 92.8% | – | – | – | – | $0.08 |
| `src/locales/it/refiners/ITExtractYearSuffixRefiner.ts` | 56% | 57.14% | 2 | 1/12 | – | $0.01 |
| `src/locales/sv/constants.ts` | 77.4% | 81.25% | 11 | 5/20 | – | $0.01 |
| `src/locales/it/parsers/ITTimeUnitCasualRelativeFormatParser.ts` | 48% | – | – | – | – | $0.06 |
| `src/locales/zh/hans/parsers/ZHHansAgoFormatParser.ts` | 79.5% | 100% | 6 | 9/11 | 1/1 | $0.01 |
| `src/locales/zh/hant/parsers/ZHHantAgoFormatParser.ts` | 80.8% | 98.11% | 5 | 9/11 | 1/1 | $0.06 |
