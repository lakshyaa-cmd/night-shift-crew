import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from nightcrew.cli import main
from nightcrew.evaluate import CannotScore, evaluate, format_result
from nightcrew.runner import child_env, run_tests

PYTHON = sys.executable
SOURCE = "def grade(score):\n    if score >= 50:\n        return 'pass'\n    return 'fail'\n"
STRONG = """from grades import grade

def test_edges():
    assert grade(50) == "pass"
    assert grade(49) == "fail"
    assert grade(51) == "pass"
"""
WEAK = "from grades import grade\n\ndef test_runs():\n    grade(80)\n    grade(10)\n"


def repo(tmp_path: Path, tests: str, source: str = SOURCE) -> Path:
    (tmp_path / "grades.py").write_text(source)
    (tmp_path / "test_grades.py").write_text(tests)
    return tmp_path


def test_strong_tests_catch_every_planted_bug(tmp_path: Path) -> None:
    result = evaluate(repo(tmp_path, STRONG), "grades.py", ["test_grades.py"], PYTHON)
    assert (result.passed, result.line_coverage) == (1, 100.0)
    assert result.sabotage.caught == result.sabotage.total == 3


def test_weak_tests_cover_every_line_but_catch_nothing(tmp_path: Path) -> None:
    result = evaluate(repo(tmp_path, WEAK), "grades.py", ["test_grades.py"], PYTHON)
    assert result.line_coverage == 100.0
    assert result.sabotage.caught == 0
    assert "planted bugs caught: 0/3 (0%)" in format_result(result)


def test_the_source_file_is_put_back_exactly(tmp_path: Path) -> None:
    target = repo(tmp_path, STRONG)
    source = SOURCE.replace("\n", "\r\n").encode() + "# é\r\n".encode()
    (target / "grades.py").write_bytes(source)
    evaluate(target, "grades.py", ["test_grades.py"], PYTHON)
    assert (target / "grades.py").read_bytes() == source


def test_a_bug_that_hangs_or_breaks_the_import_counts_as_caught(tmp_path: Path) -> None:
    source = "RATE = 10 / (3 - 2)\n\ndef count():\n    n = 0\n    while n < 3:\n        n += 1\n    return n\n"
    source += "assert RATE == 10\n"
    tests = "from grades import count\n\ndef test_count():\n    assert count() == 3\n"
    target = repo(tmp_path, tests, source)
    result = evaluate(target, "grades.py", ["test_grades.py"], PYTHON, min_timeout=3)
    outcomes = {mutant.outcome for mutant in result.sabotage.mutants}
    assert "crashed" in outcomes
    assert result.sabotage.caught >= sum(m.outcome in ("crashed", "timed out") for m in result.sabotage.mutants)


def test_a_hung_test_is_stopped(tmp_path: Path) -> None:
    target = repo(tmp_path, "import time\n\ndef test_hang():\n    time.sleep(60)\n")
    started = time.monotonic()
    run = run_tests(target, ["test_grades.py"], PYTHON, timeout=2)
    assert run.timed_out and not run.ran
    assert time.monotonic() - started < 10


@pytest.mark.parametrize(
    ("tests", "reason"),
    [
        ("def test_no():\n    assert False\n", "1 failing"),
        ("import missing_module\n\ndef test_x(): ...\n", "could not run"),
        ("x = 1\n", "could not run"),
        ("def test_elsewhere():\n    assert True\n", "never import grades.py"),
    ],
)
def test_refuses_to_score_tests_that_prove_nothing(tmp_path: Path, tests: str, reason: str) -> None:
    with pytest.raises(CannotScore, match=reason):
        evaluate(repo(tmp_path, tests), "grades.py", ["test_grades.py"], PYTHON)


def test_keys_never_reach_the_target_repos_code() -> None:
    env = child_env({"PATH": "/bin", "GEMINI_API_KEY": "x", "SONAR_TOKEN": "x", "DISCORD_WEBHOOK_URL": "x", "HOME": "/h"})
    assert env == {"PATH": "/bin", "HOME": "/h", "PYTHONDONTWRITEBYTECODE": "1"}


def test_a_kill_signal_puts_the_source_file_back(tmp_path: Path) -> None:
    slow = STRONG + "\ndef test_slow():\n    import time; time.sleep(1)\n"
    target = repo(tmp_path, slow)
    args = [
        PYTHON,
        "-m",
        "nightcrew.cli",
        "eval",
        "--target",
        str(target),
        "--file",
        "grades.py",
        "--tests",
        "test_grades.py",
        "--python",
        PYTHON,
    ]
    process = subprocess.Popen(
        args,
        env={**os.environ, "PYTHONPATH": str(Path(__file__).parents[1])},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    deadline = time.monotonic() + 20
    while (target / "grades.py").read_text() == SOURCE and time.monotonic() < deadline:
        time.sleep(0.01)
    assert (target / "grades.py").read_text() != SOURCE, "no bug was ever planted"
    process.send_signal(signal.SIGTERM)
    assert process.wait(timeout=10) == 143
    assert (target / "grades.py").read_text() == SOURCE


def test_command_line_prints_json(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    target = repo(tmp_path, STRONG)
    args = ["eval", "--target", str(target), "--file", "grades.py", "--tests", "test_grades.py", "--python", PYTHON]
    assert main([*args, "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["sabotage"]["caught"] == 3


@pytest.mark.parametrize("file", ["missing.py", "../outside.py"])
def test_command_line_explains_a_bad_file(tmp_path: Path, capsys: pytest.CaptureFixture[str], file: str) -> None:
    target = repo(tmp_path, STRONG)
    assert main(["eval", "--target", str(target), "--file", file, "--tests", "test_grades.py"]) == 2
    assert file in capsys.readouterr().err
