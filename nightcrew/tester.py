"""Has the model write tests for one file, and keeps them only if they pass three runs in a row."""

import ast
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from nightcrew.repo import TEST_PREFIX, Target, is_test, module_name, new_test_path
from nightcrew.runner import TestRun, run_tests

RUNS = 3
MAX_REPAIRS = 2
TESTS_TIMEOUT = 180.0
MAX_SOURCE = 24_000
MAX_EXAMPLE = 4_000
MAX_FAILURES = 8_000
MAX_REASON = 200

Ask = Callable[[str], str]

RULES = """Rules:
- Test real, observable behaviour. Never mock the module under test.
- Cover as many branches as you can. Check exact results, not just that code runs: a test must fail if an operator, a constant or an axis is wrong.
- Never use the network, the current time, a GPU or a download. Keep every test under a second and its data tiny.
- For numeric and ML code:
  - Fix every random seed inside the test, and pass random_state where the code takes one.
  - Compare floats with a tolerance (pytest.approx, numpy.testing.assert_allclose, torch.testing.assert_close), never with ==.
  - Don't do arithmetic in your head: a wrong expected value gets the test thrown away. Unless the value is obvious at a glance, compute it inside the test with a short, separate version of the math, written from the definition with plain loops. Never get it from the code under test or copy its lines.
  - Use small inputs, and arrays whose sides differ (2x3, not 2x2), so a wrong axis shows up.
  - Check values as well as shapes and dtypes. Include empty, single-row and NaN inputs where the code handles them.
  - For models, check that eval mode gives the same output twice, that no gradient leaks where none should, and that one training step changes the weights.
  - For data splits and scalers, check that nothing from the test data reaches training.
- Use only packages this repo already imports, plus pytest.
- If you believe the code is wrong somewhere, don't write a test that locks the wrong output in. Add a line `# SUSPECTED BUG: <one sentence>` at the top instead.
- Answer with exactly one ```python code block holding the whole file, and nothing else."""  # noqa: E501


@dataclass(frozen=True)
class TesterReport:
    test_file: str
    cases: int
    repairs: int
    flaky: tuple[str, ...]
    """Tests that passed in some runs and failed in others, before repair."""
    suspected_bugs: tuple[str, ...]
    line_coverage: float
    dropped: tuple[str, ...] = ()
    """Tests that still failed after the repairs, each with why. A real bug could be the reason."""


def extract_code(answer: str) -> str:
    """The first code block, or the whole answer when there is none."""
    start = answer.find("```")
    if start < 0 or (body := answer.find("\n", start)) < 0:
        return f"{answer.strip()}\n"
    end = answer.find("\n```", body)
    return f"{answer[body + 1 : end if end >= 0 else None].strip()}\n"


def suspected_bugs(code: str) -> tuple[str, ...]:
    return tuple(match.strip() for match in re.findall(r"#\s*SUSPECTED BUG:\s*(.+)", code))


def _example(target: Target, file: str) -> tuple[str, str] | None:
    """A test from the repo to copy the style of: the one named after this file, or else the first."""
    stem = PurePosixPath(file).stem
    folder = Path(target.path, target.tests_dir)
    found = sorted(path for path in folder.glob("*.py") if is_test(path.name) and not path.name.startswith(TEST_PREFIX))
    best = next((path for path in found if path.stem in (f"test_{stem}", f"{stem}_test")), found[0] if found else None)
    return (best.name, best.read_text(encoding="utf8", errors="replace")[:MAX_EXAMPLE]) if best else None


def first_prompt(target: Target, file: str, test_file: str) -> str:
    source = Path(target.path, file).read_text(encoding="utf8", errors="replace")[:MAX_SOURCE]
    example = _example(target, file)
    style = f"\n\nAn existing test in this repo, for style ({example[0]}):\n```python\n{example[1]}\n```" if example else ""
    return (
        f"Write a pytest test file for {file}. It will be saved as {test_file}.\n"
        f"Import the module under test as `{module_name(target.path, file)}`.\n{RULES}\n\n"
        f"Source of {file}:\n```python\n{source}\n```{style}"
    )


def repair_prompt(code: str, failures: list[str], flaky: list[str]) -> str:
    unstable = f"\n\nFlaky tests: {'; '.join(flaky)}" if flaky else ""
    problems = "\n---\n".join(failures)[:MAX_FAILURES]
    return f"""Some of these tests failed. Return the whole test file again, corrected.
- Fix a test only when the test itself was wrong (wrong import, wrong use of the code, wrong arithmetic). If an expected value was wrong, don't guess again: compute it inside the test with a short, separate version of the math.
- If the code's real output looks like a bug, delete that test and add `# SUSPECTED BUG: <one sentence>` at the top. Never change an expectation just to match the output.
- Delete any test that is flaky. Keep every passing test as it is.
- Answer with exactly one ```python code block holding the whole file, and nothing else.{unstable}

Failures:
{problems}

Current file:
```python
{code}```"""  # noqa: E501


def drop_tests(code: str, failing: Sequence[str]) -> str:
    """The code without the tests pytest named, such as `tests.test_x::test_a[1-2]`."""
    names = {test.split("::")[-1].split("[")[0] for test in failing}
    lines = code.splitlines()
    for node in ast.walk(ast.parse(code)):
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef) and node.name in names:
            start = min([node.lineno, *(decorator.lineno for decorator in node.decorator_list)]) - 1
            end = node.end_lineno or node.lineno
            # A class can't be left empty, so a dropped method becomes `pass`.
            rest = [f"{' ' * node.col_offset}pass"] if node.col_offset else [""]
            lines = [*lines[:start], *rest, *[""] * (end - start - 1), *lines[end:]]
    return re.sub(r"\n{4,}", "\n\n\n", "\n".join(lines)).strip() + "\n"


def _reason(message: str) -> str:
    """The first line pytest marks as the error."""
    marked = (line[1:].strip() for line in message.splitlines() if line.startswith("E "))
    return next(marked, message.strip().splitlines()[-1] if message.strip() else "no message")[:MAX_REASON]


def _summary(broken: TestRun | None, failing: list[str], flaky: list[str]) -> str:
    return broken.problem.splitlines()[-1] if broken and broken.problem else f"{len(failing)} failing, {len(flaky)} flaky"


def write_tests(target: Target, file: str, ask: Ask) -> TesterReport:
    test_file = new_test_path(target, file)
    path = target.path / test_file
    code = extract_code(ask(first_prompt(target, file, test_file)))
    all_flaky: list[str] = []
    dropped: tuple[str, ...] = ()
    for attempt in range(MAX_REPAIRS + 2):  # the first draft, its repairs, then once more without what still fails
        path.write_text(code, encoding="utf8")
        runs = [run_tests(target.path, [test_file], target.python, timeout=TESTS_TIMEOUT) for _ in range(RUNS)]
        broken = next((run for run in runs if not run.ran), None)
        failures = {test: message for run in runs for test, message in run.failed.items()}
        failing = [test for test in failures if all(test in run.failed for run in runs)]
        flaky = [test for test in failures if test not in failing]
        all_flaky += [test for test in flaky if test not in all_flaky]
        if not broken and not failures and runs[0].passed:
            measured = run_tests(target.path, [test_file], target.python, cover=file, timeout=TESTS_TIMEOUT)
            if measured.line_coverage is None:
                raise RuntimeError(f"the new tests never import {file}")
            return TesterReport(
                test_file,
                runs[0].passed,
                min(attempt, MAX_REPAIRS),
                tuple(all_flaky),
                suspected_bugs(code),
                measured.line_coverage,
                dropped,
            )
        if attempt < MAX_REPAIRS:
            problems = [broken.problem] if broken else list(dict.fromkeys(failures.values())) or ["no test passed"]
            code = extract_code(ask(repair_prompt(code, problems, flaky)))
        elif broken or not any(run.passed for run in runs) or (left := drop_tests(code, list(failures))) == code:
            break
        else:
            code = left
            dropped = tuple(f"{test.split('::')[-1]}: {_reason(message)}" for test, message in failures.items())
    raise RuntimeError(f"tests still fail after {MAX_REPAIRS} repairs: {_summary(broken, failing, flaky)}")
