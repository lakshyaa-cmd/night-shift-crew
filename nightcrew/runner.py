"""Runs a target repo's pytest tests in that repo's own Python environment."""

import contextlib
import json
import os
import re
import signal
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from nightcrew.errors import SetupError

SECRET_NAME = re.compile(r"KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|WEBHOOK", re.IGNORECASE)
MESSAGE_LINES = 12
# The repo's own coverage settings (parallel data files, omitted files) would hide the numbers, and its pytest
# options may need plugins or clash with coverage.
# shortcut: this also drops options a repo's tests rely on, like --import-mode; pass those through if a repo needs them.
COVERAGE = ["-m", "coverage"]
NO_SETTINGS = f"--rcfile={os.devnull}"
PYTEST = ["-m", "pytest", "-q", "-p", "no:cacheprovider", "-o", "addopts="]
SUITE_TIMEOUT = 1200.0
DEFAULT_TIMEOUT = 300.0


@dataclass(frozen=True)
class TestRun:
    """One pytest run. `ran` is False when pytest could not start the tests, which says nothing about them."""

    __test__ = False  # not a test class, whatever pytest makes of the name

    ran: bool
    passed: int = 0
    failed: Mapping[str, str] = field(default_factory=dict)
    """Each failing test, with the end of its error."""
    problem: str = ""
    """Why the tests could not run."""
    line_coverage: float | None = None
    missing_lines: tuple[int, ...] = ()
    """Lines of the covered file that no test ran."""
    timed_out: bool = False


def child_env(source: Mapping[str, str] | None = None) -> dict[str, str]:
    """The environment for the target's code: no keys, and no .pyc files that could hide a planted bug."""
    env = os.environ if source is None else source
    return {name: value for name, value in env.items() if not SECRET_NAME.search(name)} | {"PYTHONDONTWRITEBYTECODE": "1"}


def _tail(text: str) -> str:
    return "\n".join(text.strip().splitlines()[-MESSAGE_LINES:])


def _parse_junit(path: Path) -> TestRun:
    passed = 0
    failed: dict[str, str] = {}
    for case in ET.parse(path).iter("testcase"):
        problems = [child for child in case if child.tag in ("failure", "error")]
        if problems:
            text = problems[0].text or problems[0].get("message") or ""
            failed[f"{case.get('classname')}::{case.get('name')}"] = _tail(text)
        elif case.find("skipped") is None:
            passed += 1
    return TestRun(True, passed, failed)


def run_command(
    command: Sequence[str], cwd: Path, timeout: float, env: Mapping[str, str] | None = None
) -> tuple[int | None, str]:
    """The exit code (None when it hung) and output. The whole process group is stopped, whatever happens."""
    process = subprocess.Popen(
        command,
        cwd=cwd,
        env={**child_env(), **(env or {})},
        text=True,
        errors="replace",
        start_new_session=True,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    try:
        output, _ = process.communicate(timeout=timeout)
        return process.returncode, output
    except subprocess.TimeoutExpired:
        return None, ""
    finally:
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(process.pid, signal.SIGKILL)
        process.wait()


def _coverage(python: str, target: Path, data: Path) -> dict[str, dict[str, Any]]:
    """Coverage numbers per file, relative to the repo; empty when nothing was measured."""
    out = data.with_suffix(".json")
    run_command(
        [python, *COVERAGE, "json", NO_SETTINGS, f"--data-file={data}", "-o", str(out), "-i"], target, DEFAULT_TIMEOUT
    )
    if not out.exists():
        return {}
    files: dict[str, dict[str, Any]] = json.loads(out.read_text())["files"]
    return files


def run_tests(
    target: Path,
    tests: Sequence[str],
    python: str,
    *,
    cover: str | None = None,
    timeout: float = DEFAULT_TIMEOUT,
    env: Mapping[str, str] | None = None,
) -> TestRun:
    """Runs only `tests`; with `cover`, also measures how much of that one file they run."""
    with tempfile.TemporaryDirectory(prefix="nightcrew-") as folder:
        report, data = Path(folder, "junit.xml"), Path(folder, "coverage")
        measure = [*COVERAGE, "run", NO_SETTINGS, f"--data-file={data}", f"--include={target / cover}"] if cover else []
        command = [python, *measure, *PYTEST, f"--junitxml={report}", *tests]
        code, output = run_command(command, target, timeout, env)
        if code is None:
            return TestRun(False, problem="the tests hung", timed_out=True)
        # 0 is all passed and 1 is some failed. Anything else means pytest never got to run them.
        if code not in (0, 1) or not report.exists():
            return TestRun(False, problem=_tail(output))
        run = _parse_junit(report)
        if not cover:
            return run
        found = _coverage(python, target, data).get(cover)
        if not found:
            return run
        percent = round(found["summary"]["percent_covered"], 2)
        return replace(run, line_coverage=percent, missing_lines=tuple(found["missing_lines"]))


def measure_repo(target: Path, python: str) -> dict[str, dict[str, float]]:
    """Coverage of every file from the repo's own whole test suite."""
    with tempfile.TemporaryDirectory(prefix="nightcrew-") as folder:
        report, data = Path(folder, "junit.xml"), Path(folder, "coverage")
        command = [
            python,
            *COVERAGE,
            "run",
            NO_SETTINGS,
            f"--data-file={data}",
            "--source=.",
            *PYTEST,
            "--continue-on-collection-errors",
            f"--junitxml={report}",
        ]
        code, output = run_command(command, target, SUITE_TIMEOUT)
        if code is None:
            raise SetupError(f"the repo's own tests took longer than {SUITE_TIMEOUT / 60:.0f} minutes")
        if not report.exists() or not _parse_junit(report).passed:
            raise SetupError(
                f"none of the repo's own tests pass, so there is nothing to build on. If a package is missing, "
                f"add it with --with.\n{_tail(output)}"
            )
        return {file: entry["summary"] for file, entry in _coverage(python, target, data).items()}
