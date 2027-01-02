# Night Shift Crew

AI agents that write tests for Python and machine learning code overnight, then check whether those tests are any good.

ML code often fails silently: a wrong `axis`, a missing `model.eval()` or a scaler fitted on test data doesn't crash, it just makes the results wrong. So the crew doesn't stop at coverage. It plants bugs like these to see if its tests notice, and replays the repo's real past bug fixes to see if the tests would have caught them. In the morning it leaves a short report.

```bash
nightcrew run https://github.com/karpathy/micrograd --with torch
```

## Website
The [website](web) has a bug lab where you pick the test that catches a silent ML bug, a dashboard of every night, a replayable report for each one, and the benchmark, all built from `runs/` and `benchmark/results.json`.

```bash
cd web && npm install && npm run dev      # http://localhost:3000
```

It's made with Next.js, Motion and a small WebGL shader. New nights appear at the next build.

## First results
Short real runs on December 31, 2026, two files per repo, with Gemini 3.5 Flash-Lite:

| File | Coverage before | From the new tests | Tests kept | Planted bugs caught | Past bugs caught |
|---|---|---|---|---|---|
| micrograd `nn.py` | 0% | 100% | 6 | 15/18 | none to replay |
| micrograd `engine.py` | 97% | 100% | 9 | 18/20 (the repo's own tests: 17/20) | 1/1 |
| einops `_torch_specific.py` | 67% | 60% | 5 | 10/20, with 2/2 ML bugs | 1/1 (1 could not run) |
| einops `einops.py` | 94% | 50% | 8 | 7/20 | 0/2 (3 could not run) |

The micrograd run cost about $0.01 and this einops run about $0.04. The micrograd past bug was a real autograd mistake in how gradients flowed back. On einops the new tests are still weak: they miss more than half of the planted bugs. An earlier einops run on `_backends.py` did worse, catching 3 of 20.

## Does learning help?
The **Learn** step shows the model some of the bugs its tests missed and asks for better tests. To see if that works, the crew ran on 31 files from nine ML repos it wasn't tuned on: scikit-lego, metric-learn, category_encoders, mlxtend, vector-quantize-pytorch, pytorch-metric-learning, coral-pytorch, rotary-embedding-torch and pytorch-grad-cam. The lessons ran twice from the same first tests, and every score uses hidden bugs the model was never shown.

| | Before | After, first run | After, second run |
|---|---|---|---|
| Hidden bugs caught | 227/547 (41%) | 279/547 (51%) | 271/547 (50%) |
| Of those, ML bugs | 60/158 (38%) | 79/158 (50%) | 80/158 (51%) |

These scores leave out tests that copied their math from the code they test. Such a test catches a bug planted later, but it would pass even if the code were already wrong. They were found in four files after the first results, and with them the scores were 43%, 53% and 52%. The crew now rejects them.

19 files improved, 10 stayed the same, and two never got working tests, so they have no score. Tests still miss about half of the bugs. Files were picked by a rule before any score was known: up to four per repo, those with the most possible ML bugs that can be imported and are small enough to send whole. Some planted bugs don't change what the code does, so 100% isn't possible. On micrograd and einops, where the step was tuned, one run went from 36 to 53 of 82, which is why those don't count here. Every file is in [benchmark/results.json](benchmark/results.json). These scores are from before lessons got a second try, better example tests, and a model told to think before it answers.

## How it works
```mermaid
flowchart LR
  S[Scout] --> T[Tester] --> L[Learn] --> SA[Saboteur] --> TM[Bug Time Machine] --> R[Reporter]
  T <-. write, then repair .-> M[[Gemini]]
  L <-. missed bugs, then better tests .-> M
  T -- pytest x3 --> Repo[(the crew's own clone)]
  SA -- one planted bug at a time --> Repo
  TM -- each past fix --> Repo
  R --> Out[/report + dashboard + voice summary/]
```

1. **Scout** runs the repo's own tests once with `coverage` and picks the file with the most untested lines. It skips files that can't be imported here, such as those for an optional package.
2. **Tester** gives the model the file and the repo's own test that best shows how to call it, with rules for ML code: fixed seeds, tolerances, tiny CPU-only data, arrays whose sides differ so a wrong axis shows. It runs the answer three times and sends failures back for repair, twice at most. A test that copies its math from the code is sent back too, because it would pass even if that code were wrong. Tests that still fail or copy are dropped and listed in the report, and the rest are kept only if they all pass three runs in a row. If the code itself looks wrong, the model must report a suspected bug instead of locking the wrong output in.
3. **Learn** splits the file's possible bugs into two halves that never share a line. It plants bugs from the practice half and gives the Tester up to three short lessons, each on one function, small class or method whose bugs its tests missed. If a new test forgets an import that the file itself has, the crew adds it. New tests are added to the old ones only if they pass three runs in a row and catch more practice bugs; one that fails gets a single repair, then is dropped. If bugs are still missed, the lesson gets a second try that covers only those bugs and is told what went wrong. Files with fewer than 12 possible bugs skip this step, and code for a package that isn't installed is never used for bugs.
4. **Saboteur** plants one bug at a time, using Python's `ast`, and checks whether a test fails. After a split it uses only the hidden half, which the Tester was never shown, and the report gives the score before and after learning on those same bugs.
5. **Bug Time Machine** runs the new tests just before and just after each past bug fix to the file. A bug counts as caught only if a test fails before the fix and passes on it.
6. **Reporter** writes `runs/<night>/`: `morning-report.md`, `dashboard.html`, `results.jsonl`, a spoken summary (recorded on a Mac) and the timeline.

Each file's tests are committed to their own `night-shift/…` branch in the crew's clone. Nothing is pushed.

### The bugs it plants
| Kind | Examples |
|---|---|
| **ML** | wrong `axis`/`dim`, `mean` ↔ `sum`, `argmax` ↔ `argmin`, `softmax` ↔ `log_softmax`, `eval()` → `train()`, `no_grad` → `enable_grad`, `zero_grad()` or `detach()` removed, seed or `random_state` removed, `stratify` removed, scaler fitted on test data, `X_test` → `X_train` |
| **General** | `<` ↔ `<=`, `==` ↔ `!=`, `and` ↔ `or`, `+` ↔ `-`, `*` ↔ `/`, a number plus one, `True` ↔ `False`, a negated condition |

Some planted bugs don't change the result, so 100% isn't always possible.

### Honest numbers
An earlier version of this project reported "0 of 39 past bugs caught". The real reason was that none of those 39 replays had run at all. So now "could not run" is always reported apart from "missed", and a test that failed only because the old code lacked a function is not counted as a catch. Tests that fail, can't run or never import the file are refused a score instead of getting 0%.

### Surviving the night
- **Crashes:** every finished stage is saved to SQLite at once. After a `kill -9`, the same command carries on from the interrupted stage and pays for nothing twice. A test does exactly this.
- **Money:** before each model call, the most it could cost is checked against `--budget`.
- **Your files:** the crew works only in its own clone under `targets/`, never in your copy.
- **Keys:** environment variables that look like secrets are hidden from the repo's code and masked in logs.

> **Only run it on repos you trust.** Installing and testing a repo runs its code on your computer, and that code can read your files.

## Setup
Needs Python 3.11+ and git, on macOS or Linux.

```bash
git clone https://github.com/lakshyaa-cmd/night-shift-crew.git && cd night-shift-crew
python3 -m venv .venv && .venv/bin/pip install -e '.[dev]'
cp .env.example .env && chmod 600 .env      # add your GEMINI_API_KEY
```

## Use
```bash
.venv/bin/nightcrew run <repo>                       # a night: up to 6 hours, 40 files, $5
.venv/bin/nightcrew run <repo> --max-files 2 --budget 0.30
.venv/bin/nightcrew run <repo> --with numpy torch    # packages the tests need but the repo doesn't list
.venv/bin/nightcrew run <repo> --status              # what an interrupted night has finished
sh scripts/night.sh <repo>                           # the same as run, restarted after a crash

# Score any existing tests, with no AI model
.venv/bin/nightcrew eval --target <folder> --file pkg/loss.py --tests tests/test_loss.py
```
`<repo>` is an `https://` address or a local folder. The next night goes on to files it hasn't tried yet.

**It works on** Python repos that install with pip and already have some passing pytest tests. **Not supported:** notebooks, GPU-only code and Windows.

## Development
```bash
.venv/bin/pytest -n 4 && .venv/bin/ruff check nightcrew tests && .venv/bin/mypy
```
The tests need no key and no network.

## History
Night Shift Crew began as a TypeScript project for the WeMakeDevs Night Shift hackathon in December 2026; its notes are in [docs/hackathon](docs/hackathon). That version ran two nights on JavaScript date libraries, and their reports are in [runs/2026-12-29](runs/2026-12-29/morning-report.md) and [runs/2026-12-30](runs/2026-12-30/morning-report.md). It was rewritten in Python for ML code on December 31, 2026, with Claude Code.

## License
MIT, see [LICENSE](LICENSE).
