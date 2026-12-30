"""Replays the repo's past bug fixes, to see whether the new tests would have caught those bugs."""

import re
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path

from nightcrew.repo import Target, git
from nightcrew.runner import TestRun, run_tests
from nightcrew.tester import TESTS_TIMEOUT

BUG_FIX = re.compile(r"\b(fix|fixes|fixed|bug|bugfix)\b", re.IGNORECASE)
NOT_A_BUG = re.compile(r"\b(lint|lints|linting|typo|typos|ruff|flake8|mypy|black|isort|docs?|docstrings?)\b", re.IGNORECASE)
# The old code lacks something the test uses. That says nothing about the bug, so it is not a catch.
NOT_THERE_YET = re.compile(
    r"ImportError|ModuleNotFoundError|unexpected keyword argument"
    r"|AttributeError: (module|type object|'(?!NoneType)[\w.]+' object)"
)


@dataclass(frozen=True)
class PastBug:
    commit: str
    subject: str
    outcome: str
    """caught, missed or could not run"""


def bug_fixes(repo: Path, file: str, limit: int) -> list[tuple[str, str]]:
    """The newest commits that changed `file` and whose subject says fix or bug. A heuristic."""
    log = git(repo, "log", "--no-merges", "--format=%H%x09%P%x09%s", "--", file)
    commits = [line.split("\t", 2) for line in log.splitlines()]
    return [
        (commit, subject)
        for commit, parents, subject in commits
        if parents and BUG_FIX.search(subject) and not NOT_A_BUG.search(subject)
    ][:limit]


def _run_at(target: Target, commit: str, file: str, test_file: str) -> TestRun:
    folder = Path(tempfile.mkdtemp(prefix="nightcrew-")).resolve()
    tree = folder / "tree"
    try:
        git(target.path, "worktree", "add", "-q", "--detach", str(tree), commit)
        # Files the build made, such as _version.py or a compiled module, are not in git.
        for built in git(target.path, "ls-files", "-o", "-i", "--exclude-standard", "--", "*.py", "*.so").splitlines():
            if not (tree / built).exists() and (tree / built).parent.is_dir():
                shutil.copyfile(target.path / built, tree / built)
        (tree / test_file).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(target.path / test_file, tree / test_file)
        # The repo is installed from the clone, so the old copy has to come first on the path.
        run = run_tests(
            tree, [test_file], target.python, cover=file, timeout=TESTS_TIMEOUT, env={"PYTHONPATH": f"{tree}:{tree / 'src'}"}
        )
        # No coverage of the old file means the tests imported some other copy.
        return (
            run
            if run.line_coverage is not None
            else TestRun(False, problem=run.problem or "the old file was never imported")
        )
    finally:
        shutil.rmtree(folder, ignore_errors=True)
        git(target.path, "worktree", "prune")


def replay(target: Target, file: str, test_file: str, limit: int = 5) -> list[PastBug]:
    """A bug is caught only if a test fails before the fix and passes on it."""
    found = []
    for commit, subject in bug_fixes(target.path, file, limit):
        before = _run_at(target, f"{commit}^", file, test_file)
        after = _run_at(target, commit, file, test_file) if before.ran else before
        outcome = "could not run"
        if before.ran and after.ran:
            fixed = {test: message for test, message in before.failed.items() if test not in after.failed}
            if any(not NOT_THERE_YET.search(message) for message in fixed.values()):
                outcome = "caught"
            elif not fixed and not any(NOT_THERE_YET.search(message) for message in before.failed.values()):
                outcome = "missed"
        found.append(PastBug(commit[:7], subject, outcome))
    return found
