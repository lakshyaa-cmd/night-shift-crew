"""Plants small bugs in a source file, one at a time, to see whether the tests notice."""

import contextlib
import signal
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from pathlib import Path
from types import FrameType
from typing import Literal

from nightcrew.mutants import apply, find_mutants, pick
from nightcrew.runner import TestRun, run_tests

Outcome = Literal["caught", "crashed", "timed out", "survived"]


@dataclass(frozen=True)
class MutantResult:
    line: int
    description: str
    outcome: Outcome
    ml: bool = False


@dataclass(frozen=True)
class SabotageReport:
    total: int
    caught: int
    mutants: tuple[MutantResult, ...]

    @property
    def ml_total(self) -> int:
        return sum(mutant.ml for mutant in self.mutants)

    @property
    def ml_caught(self) -> int:
        return sum(mutant.ml and mutant.outcome != "survived" for mutant in self.mutants)


def _outcome(run: TestRun) -> Outcome:
    if run.timed_out:
        return "timed out"
    # The tests ran before the bug was planted, so if they can't start now the bug is why.
    if not run.ran:
        return "crashed"
    return "caught" if run.failed else "survived"


@contextlib.contextmanager
def _restored(path: Path, original: bytes) -> Iterator[None]:
    """Puts the original bytes back however the block ends, a kill signal included (but not `kill -9`)."""

    def stop(number: int, _frame: FrameType | None) -> None:
        signal.signal(number, signal.SIG_IGN)
        raise SystemExit(128 + number)

    signals = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
    previous = {number: signal.signal(number, stop) for number in signals}
    try:
        yield
    finally:
        path.write_bytes(original)
        for number, handler in previous.items():
            signal.signal(number, handler)


def sabotage(target: Path, file: str, tests: Sequence[str], python: str, count: int, timeout: float) -> SabotageReport:
    path = target / file
    original = path.read_bytes()
    results = []
    with _restored(path, original):
        for mutant in pick(find_mutants(original), count):
            path.write_bytes(apply(original, mutant))
            outcome = _outcome(run_tests(target, tests, python, timeout=timeout))
            results.append(MutantResult(mutant.line, mutant.description, outcome, mutant.ml))
    return SabotageReport(len(results), sum(result.outcome != "survived" for result in results), tuple(results))
