"""Scores any tests against one source file, with no AI model."""

import time
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from nightcrew.mutants import find_mutants, pick
from nightcrew.runner import run_tests
from nightcrew.saboteur import SabotageReport, sabotage


class CannotScore(Exception):
    """The tests can't be scored, which is not the same as scoring zero."""


@dataclass(frozen=True)
class EvalResult:
    file: str
    tests: tuple[str, ...]
    passed: int
    line_coverage: float
    sabotage: SabotageReport


def evaluate(
    target: Path, file: str, tests: Sequence[str], python: str, mutants: int = 20, min_timeout: float = 10.0
) -> EvalResult:
    started = time.monotonic()
    run = run_tests(target, tests, python, cover=file)
    seconds = time.monotonic() - started
    if not run.ran:
        raise CannotScore(f"the tests could not run:\n{run.problem}")
    if run.failed:
        raise CannotScore(
            f"the tests must pass before they can be scored ({len(run.failed)} failing):\n" + "\n".join(run.failed.values())
        )
    if not run.passed:
        raise CannotScore("no test passed: every one was skipped")
    if run.line_coverage is None:
        raise CannotScore(f"the tests never import {file} from {target}; is the package installed with `pip install -e`?")
    bugs = pick(find_mutants((target / file).read_bytes()), mutants)
    # A planted endless loop should not cost minutes: allow five times the normal run.
    report = sabotage(target, file, tests, python, bugs, max(min_timeout, seconds * 5))
    return EvalResult(file, tuple(tests), run.passed, run.line_coverage, report)


def format_result(result: EvalResult) -> str:
    report = result.sabotage
    score = f" ({report.caught / report.total:.0%})" if report.total else ""
    return "\n".join(
        [
            f"file: {result.file}",
            f"tests: {', '.join(result.tests)} ({result.passed} passing)",
            f"line coverage from these tests: {result.line_coverage}%",
            f"planted bugs caught: {report.caught}/{report.total}{score}",
            *([f"  of those, ML bugs: {report.ml_caught}/{report.ml_total}"] if report.ml_total else []),
            *(f"  missed, line {m.line}: {m.description}" for m in report.mutants if m.outcome == "survived"),
        ]
    )
