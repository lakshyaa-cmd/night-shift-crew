# Night Shift report

## What went wrong
- item-2 `src/locales/zh/hans/parsers/ZHHansTimeExpressionParser.ts`: gave up at test: Model provider google:gemini-3.5-flash-lite stream ended before a finish_reason or [DONE] (chat.completions): the answer is incomplete.
- item-3 `src/locales/it/parsers/ITRelativeDateFormatParser.ts`: gave up at test: tool must run exactly once
- item-5 `src/locales/ar/parsers/ARTimeExpressionParser.ts`: gave up at test: tests for src/locales/ar/parsers/ARTimeExpressionParser.ts still fail after 2 repairs: suite does not compile
- item-10 `src/common/parsers/AbstractTimeExpressionParser.ts`: gave up at test: tests for src/common/parsers/AbstractTimeExpressionParser.ts still fail after 2 repairs: 3 failing, 0 flaky
- item-13 `src/locales/it/parsers/ITTimeUnitCasualRelativeFormatParser.ts`: gave up at test: Model provider google:gemini-3.5-flash-lite stream ended before a finish_reason or [DONE] (chat.completions): the answer is incomplete.
- item-16 `src/locales/it/parsers/ITMonthNameMiddleEndianParser.ts`: gave up at test: tests for src/locales/it/parsers/ITMonthNameMiddleEndianParser.ts still fail after 2 repairs: suite does not compile
- item-18 `src/locales/zh/hant/parsers/ZHHantCasualDateParser.ts`: gave up at test: tests for src/locales/zh/hant/parsers/ZHHantCasualDateParser.ts still fail after 2 repairs: suite does not compile
- item-22 `src/locales/ru/parsers/RUCasualTimeParser.ts`: gave up at test: tests for src/locales/ru/parsers/RUCasualTimeParser.ts still fail after 2 repairs: suite does not compile
- item-28 `src/locales/it/refiners/ITUnlikelyFormatFilter.ts`: gave up at test: tests for src/locales/it/refiners/ITUnlikelyFormatFilter.ts still fail after 2 repairs: suite does not compile
- item-36 `src/locales/es/parsers/ESWeekdayParser.ts`: gave up at test: tests for src/locales/es/parsers/ESWeekdayParser.ts still fail after 2 repairs: suite does not compile
- item-45 `src/locales/sv/parsers/SVCasualDateParser.ts`: gave up at test: Model provider google:gemini-3.5-flash-lite stream ended before a finish_reason or [DONE] (chat.completions): the answer is incomplete.
- item-46 `src/locales/fr/parsers/FRCasualDateParser.ts`: gave up at test: tests for src/locales/fr/parsers/FRCasualDateParser.ts still fail after 2 repairs: 1 failing, 0 flaky
- item-47 `src/locales/ar/parsers/ARCasualTimeParser.ts`: gave up at test: tests for src/locales/ar/parsers/ARCasualTimeParser.ts still fail after 2 repairs: suite does not compile
- item-48: gave up at scout: model unavailable: Model provider google:gemini-3.5-flash-lite failed: 429 You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://aistud...

## Needs your attention
- `src/locales/zh/hant/parsers/ZHHantTimeExpressionParser.ts`: The parser fails to apply the afternoon modifier correctly to the end time in ranges like 下午1點到3點, returning hour 3 instead of 15.
- `src/locales/it/parsers/ITCasualDateParser.ts`: Parsing "ieri sera" with an early morning reference date returns the previous day instead of the current day.
- `src/locales/it/refiners/ITExtractYearSuffixRefiner.ts`: Short numbers like 2-digit years are incorrectly parsed as year suffixes instead of being ignored.
- `src/locales/sv/constants.ts`: INTEGER_WORD_DICTIONARY has a typo in key "trettiо" using a Cyrillic 'о' instead of a Latin 'o'.
- `src/locales/de/parsers/DESpecificTimeExpressionParser.ts`: The parser fails to parse '13 Uhr morgens' yielding zero results instead of handling it as an unexpected or invalid result.
- `src/locales/it/refiners/ITMergeRelativeFollowByDateRefiner.ts`: ITMergeRelativeFollowByDateRefiner logic fails or incorrectly handles certain inputs causing TypeError or unexpected merging behavior.
- `src/locales/uk/parsers/UKCasualTimeParser.ts`: "цього ранку" matches `innerPatternString` because it contains "ранку", but it falls through all specific `if` conditions in innerExtract and returns an empty unpopulated component instead of morning.
- `src/locales/uk/constants.ts`: Typo in ORDINAL_WORD_DICTIONARY key "чотинрнадцятого" instead of "чотирнадцятого".
- `src/common/refiners/ForwardDateRefiner.ts`: The ForwardDateRefiner calls methods or properties on parsing components that do not exist or mismatch the expected API.
- `src/locales/zh/hans/parsers/ZHHansWeekdayParser.ts`: ZHHansWeekdayParser.innerExtract throws a TypeError when trying to read properties of null matching groups.
- `src/locales/pt/parsers/PTWeekdayParser.ts`: PTWeekdayParser fails to include the modifier suffix ("passado") in the result text when parsing Portuguese weekdays.
- `src/common/refiners/UnlikelyFormatFilter.ts`: UnlikelyFormatFilter incorrectly returns true for pure numeric strings like "123" when strictMode is false or under certain filter conditions.
- `src/locales/fr/constants.ts`: parseYear tests for AC by replacing BC instead of AC, which would result in NaN or incorrect negation.
- `src/locales/it/parsers/ITWeekdayParser.ts`: ITWeekdayParser incorrectly matches 'questo anno' as a weekday/weekend relative expression.

## Summary
- Files with new tests: 34 of 48
- Tests kept (each passed 3 runs in a row): 191
- Planted bugs caught (mutation score): 248/536 (46%)
- Real past bugs the tests would have caught: 3/6 (15 could not run)
- Flaky tests removed: 0
- Model spend: $1.65 ($0.05 per tested file)

## Per file
| File | Coverage before | New tests alone | Tests | Mutants caught | Past bugs | Cost |
|---|---|---|---|---|---|---|
| `src/locales/zh/hant/parsers/ZHHantTimeExpressionParser.ts` | 65.6% | 44.48% | 5 | 1/12 | 1/2 (1 could not run) | $0.02 |
| `src/locales/zh/hans/parsers/ZHHansTimeExpressionParser.ts` | 84.6% | – | – | – | – | $0.15 |
| `src/locales/it/parsers/ITRelativeDateFormatParser.ts` | 53.4% | – | – | – | – | $0.02 |
| `src/locales/ar/parsers/ARRelativeDateFormatParser.ts` | 56.8% | 100% | 2 | 0/7 | – | $0.01 |
| `src/locales/ar/parsers/ARTimeExpressionParser.ts` | 75.9% | – | – | – | – | $0.03 |
| `src/locales/it/parsers/ITTimeExpressionParser.ts` | 43.5% | 96.87% | 1 | 9/20 | 0/1 | $0.01 |
| `src/locales/it/constants.ts` | 73.9% | 86.56% | 14 | 8/19 | – | $0.02 |
| `src/locales/it/parsers/ITCasualDateParser.ts` | 64.4% | 75% | 2 | 0/10 | 0/0 (1 could not run) | $0.01 |
| `src/locales/id/parsers/IDRelativeDateFormatParser.ts` | 72.3% | 100% | 2 | 13/15 | – | $0.06 |
| `src/common/parsers/AbstractTimeExpressionParser.ts` | 92.8% | – | – | – | – | $0.08 |
| `src/locales/it/refiners/ITExtractYearSuffixRefiner.ts` | 56% | 57.14% | 2 | 1/12 | – | $0.01 |
| `src/locales/sv/constants.ts` | 77.4% | 81.25% | 11 | 5/20 | – | $0.01 |
| `src/locales/it/parsers/ITTimeUnitCasualRelativeFormatParser.ts` | 48% | – | – | – | – | $0.06 |
| `src/locales/zh/hans/parsers/ZHHansAgoFormatParser.ts` | 79.5% | 100% | 6 | 9/11 | 1/1 | $0.01 |
| `src/locales/zh/hant/parsers/ZHHantAgoFormatParser.ts` | 80.8% | 98.11% | 5 | 9/11 | 1/1 | $0.06 |
| `src/locales/it/parsers/ITMonthNameMiddleEndianParser.ts` | 82.2% | – | – | – | – | $0.07 |
| `src/locales/de/parsers/DESpecificTimeExpressionParser.ts` | 85.7% | 98.46% | 5 | 12/19 | – | $0.01 |
| `src/locales/zh/hant/parsers/ZHHantCasualDateParser.ts` | 92.3% | – | – | – | – | $0.09 |
| `src/locales/it/refiners/ITMergeRelativeFollowByDateRefiner.ts` | 61.5% | 83.33% | 2 | 4/10 | – | $0.01 |
| `src/locales/ru/parsers/RUTimeExpressionParser.ts` | 72.1% | 100% | 4 | 10/20 | – | $0.01 |
| `src/locales/uk/parsers/UKTimeExpressionParser.ts` | 73.3% | 100% | 2 | 11/20 | – | $0.05 |
| `src/locales/ru/parsers/RUCasualTimeParser.ts` | 80% | – | – | – | – | $0.08 |
| `src/locales/uk/parsers/UKCasualTimeParser.ts` | 81.6% | 100% | 2 | 13/16 | 0/0 (1 could not run) | $0.01 |
| `src/locales/zh/hant/parsers/ZHHantRelationWeekdayParser.ts` | 82.8% | 86.04% | 6 | 10/18 | – | $0.02 |
| `src/locales/zh/hans/parsers/ZHHansRelationWeekdayParser.ts` | 83.6% | 86.04% | 5 | 6/19 | – | $0.02 |
| `src/locales/uk/constants.ts` | 85.5% | 100% | 11 | 4/20 | 0/0 (1 could not run) | $0.02 |
| `src/locales/zh/hans/parsers/ZHHansCasualDateParser.ts` | 94.7% | 92.22% | 5 | 8/13 | – | $0.02 |
| `src/locales/it/refiners/ITUnlikelyFormatFilter.ts` | 61.1% | – | – | – | – | $0.02 |
| `src/locales/it/refiners/ITMergeRelativeAfterDateRefiner.ts` | 68.4% | 100% | 4 | 6/6 | – | $0.01 |
| `src/locales/fi/constants.ts` | 84.4% | 97.56% | 11 | 5/20 | – | $0.10 |
| `src/locales/es/constants.ts` | 86.5% | 98.21% | 14 | 6/20 | 0/0 (1 could not run) | $0.10 |
| `src/locales/ru/constants.ts` | 88.4% | 100% | 16 | 4/20 | 0/0 (1 could not run) | $0.06 |
| `src/common/refiners/ForwardDateRefiner.ts` | 91.3% | 16.27% | 1 | 1/20 | 0/0 (5 could not run) | $0.03 |
| `src/locales/zh/hans/parsers/ZHHansWeekdayParser.ts` | 78.1% | 85.18% | 3 | 3/20 | – | $0.01 |
| `src/locales/zh/hant/parsers/ZHHantWeekdayParser.ts` | 78.1% | 85.18% | 3 | 3/20 | – | $0.01 |
| `src/locales/es/parsers/ESWeekdayParser.ts` | 78.4% | – | – | – | – | $0.06 |
| `src/locales/pt/parsers/PTWeekdayParser.ts` | 78.4% | 84.61% | 1 | 4/9 | – | $0.01 |
| `src/common/refiners/UnlikelyFormatFilter.ts` | 87.1% | 87.5% | 5 | 11/12 | – | $0.02 |
| `src/locales/fr/constants.ts` | 88.1% | 96.07% | 8 | 9/20 | 0/1 (1 could not run) | $0.01 |
| `src/locales/de/constants.ts` | 88.2% | 100% | 14 | 19/19 | 0/0 (2 could not run) | $0.01 |
| `src/locales/pt/constants.ts` | 70% | 93.33% | 8 | 20/20 | – | $0.01 |
| `src/locales/it/parsers/ITWeekdayParser.ts` | 81.5% | 96.66% | 3 | 7/10 | 0/0 (1 could not run) | $0.01 |
| `src/locales/ar/parsers/ARMonthNameParser.ts` | 82.1% | 100% | 5 | 6/9 | – | $0.02 |
| `src/locales/ko/parsers/KOTimeExpressionParser.ts` | 86.8% | 96.29% | 3 | 11/19 | – | $0.01 |
| `src/locales/sv/parsers/SVCasualDateParser.ts` | 87% | – | – | – | – | $0.07 |
| `src/locales/fr/parsers/FRCasualDateParser.ts` | 87.5% | – | – | – | – | $0.03 |
| `src/locales/ar/parsers/ARCasualTimeParser.ts` | 90.5% | – | – | – | – | $0.04 |
| `` | – | – | – | – | – | $0.04 |
