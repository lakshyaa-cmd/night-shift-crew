# Night Shift report

## What went wrong
- item-2 `src/locales/zh/hans/parsers/ZHHansTimeExpressionParser.ts`: gave up at test: Model provider google:gemini-3.5-flash-lite stream ended before a finish_reason or [DONE] (chat.completions): the answer is incomplete.
- item-3 `src/locales/it/parsers/ITRelativeDateFormatParser.ts`: gave up at test: tool must run exactly once
- item-5 `src/locales/ar/parsers/ARTimeExpressionParser.ts`: gave up at test: tests for src/locales/ar/parsers/ARTimeExpressionParser.ts still fail after 2 repairs: suite does not compile

## Needs your attention
- `src/locales/zh/hant/parsers/ZHHantTimeExpressionParser.ts`: The parser fails to apply the afternoon modifier correctly to the end time in ranges like 下午1點到3點, returning hour 3 instead of 15.

## Summary
- Files with new tests: 3 of 6
- Tests kept (each passed 3 runs in a row): 8
- Planted bugs caught (mutation score): 10/39 (26%)
- Real past bugs the tests would have caught: 1/4
- Flaky tests removed: 0
- Model spend: $0.25 ($0.08 per tested file)

## Per file
| File | Coverage before | New tests alone | Tests | Mutants caught | Past bugs | Cost |
|---|---|---|---|---|---|---|
| `src/locales/zh/hant/parsers/ZHHantTimeExpressionParser.ts` | 65.6% | 44.48% | 5 | 1/12 | 1/3 | $0.02 |
| `src/locales/zh/hans/parsers/ZHHansTimeExpressionParser.ts` | 84.6% | – | – | – | – | $0.15 |
| `src/locales/it/parsers/ITRelativeDateFormatParser.ts` | 53.4% | – | – | – | – | $0.02 |
| `src/locales/ar/parsers/ARRelativeDateFormatParser.ts` | 56.8% | 100% | 2 | 0/7 | – | $0.01 |
| `src/locales/ar/parsers/ARTimeExpressionParser.ts` | 75.9% | – | – | – | – | $0.03 |
| `src/locales/it/parsers/ITTimeExpressionParser.ts` | 43.5% | 96.87% | 1 | 9/20 | 0/1 | $0.01 |
