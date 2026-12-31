import json
import os
import signal
import sqlite3
import subprocess
import sys
import time
from dataclasses import asdict
from pathlib import Path

import pytest
from conftest import GOOD_GRADES, GOOD_STATS

from nightcrew import tester
from nightcrew.crew import Crew, Options, _saved_tests, status
from nightcrew.errors import ModelUnavailable, SetupError, StopNight
from nightcrew.repo import Target, git
from nightcrew.store import Night, Store
from nightcrew.tester import Ask


def good_answer(prompt: str) -> str:
    return GOOD_GRADES if "Write a pytest test file for grades.py" in prompt else GOOD_STATS


def crew(target: Target, runs: Path, ask: Ask = good_answer, options: Options | None = None) -> tuple[Crew, Store]:
    store = Store(target.state_dir / "state.db")

    def make_ask(night: Night, item: int) -> Ask:
        def paid(prompt: str) -> str:
            store.add_spend(night, item, 0.01)
            return ask(prompt)

        return paid

    return Crew(target, store, make_ask, options or Options(), runs), store


def base(target: Target) -> str:
    return git(target.path, "rev-parse", "origin/HEAD")


def results(report: Path) -> dict[str, dict[str, object]]:
    lines = (report.parent / "results.jsonl").read_text().splitlines()
    return {entry["file"]: entry for entry in map(json.loads, lines)}


def test_a_whole_night(target: Target, source_repo: Path, tmp_path: Path) -> None:
    night, store = crew(target, tmp_path / "runs")
    report = night.run(base(target))

    found = results(report)
    assert list(found) == ["stats.py", "grades.py"], "weakest file first"
    assert (found["grades.py"]["planted_caught"], found["grades.py"]["planted"]) == (3, 3)
    assert (found["grades.py"]["past_caught"], found["grades.py"]["past_checked"]) == (1, 1)
    assert found["stats.py"]["coverage_new"] == 100.0
    text = report.read_text()
    assert "- Files with new tests: 2 of 2" in text
    assert "- `stats.py`: share hides a missing total" in text
    assert "- Model spend: $0.02" in text
    assert "2 of 2" in (report.parent / "dashboard.html").read_text()

    branches = git(target.path, "branch", "--list", "night-shift/*", "--format=%(refname:short)").splitlines()
    assert len(branches) == 2
    changed = git(target.path, "diff", "--name-only", base(target), branches[0])
    assert changed == "tests/test_nightcrew_stats.py"
    assert not list(source_repo.rglob("test_nightcrew_*")), "your own copy is never touched"
    assert store.open_night() is None


def test_the_next_night_goes_on_to_new_files(target: Target, tmp_path: Path) -> None:
    first, _ = crew(target, tmp_path / "runs", options=Options(max_files=1))
    assert list(results(first.run(base(target)))) == ["stats.py"]
    second, _ = crew(target, tmp_path / "runs2", options=Options(max_files=1))
    assert list(results(second.run(base(target)))) == ["grades.py"]


def test_files_that_cannot_be_imported_here_are_skipped(target: Target, tmp_path: Path) -> None:
    (target.path / "needs_jax.py").write_text("import jax_is_not_installed\n" + "x = 1\n" * 50)
    night, store = crew(target, tmp_path / "runs")
    assert list(results(night.run(base(target)))) == ["stats.py", "grades.py"]


def test_one_hopeless_file_does_not_end_the_night(target: Target, tmp_path: Path) -> None:
    def ask(prompt: str) -> str:
        if "for grades.py" in prompt:
            return GOOD_GRADES
        return "```python\ndef test_wrong():\n    assert False\n```"

    night, store = crew(target, tmp_path / "runs", ask)
    found = results(night.run(base(target)))
    assert found["stats.py"]["cases"] is None
    assert "test: tests still fail after 2 repairs: 1 failing, 0 flaky" in str(found["stats.py"]["problem"])
    assert found["grades.py"]["cases"] == 1
    assert git(target.path, "status", "--porcelain") == ""


@pytest.mark.parametrize("reason", ["stopped: budget", "model"])
def test_a_night_cut_short_still_reports_and_leaves_the_file_for_next_time(
    target: Target, tmp_path: Path, reason: str
) -> None:
    def ask(prompt: str) -> str:
        raise ModelUnavailable("model unavailable: 401 bad key") if reason == "model" else StopNight(reason)

    night, store = crew(target, tmp_path / "runs", ask)
    if reason == "model":
        with pytest.raises(SetupError, match="401 bad key"):
            night.run(base(target))
    else:
        night.run(base(target))
    report = next((tmp_path / "runs").glob("*/morning-report.md")).read_text()
    assert ("401 bad key" if reason == "model" else "stopped: budget") in report
    assert store.tried_files() == set()


def test_a_repo_whose_tests_do_not_run_is_refused_before_any_money_is_spent(target: Target, tmp_path: Path) -> None:
    (target.path / "tests/test_imports.py").write_text("import not_installed\n")
    night, store = crew(target, tmp_path / "runs")
    with pytest.raises(SetupError, match="(?s)none of the repo's own tests pass.*--with.*not_installed"):
        night.run(base(target))
    assert store.open_night() is None


def test_an_old_interrupted_night_is_closed_and_a_new_one_starts(target: Target, tmp_path: Path) -> None:
    night, store = crew(target, tmp_path / "runs")
    old = store.start_night(base(target))
    with sqlite3.connect(target.state_dir / "state.db") as db:
        db.execute("UPDATE nights SET started = '2020-01-01T00:00:00+00:00'")
    assert len(results(night.run(base(target)))) == 2
    assert "its hours ran out" in next((tmp_path / "runs").glob("2020-*/morning-report.md")).read_text()
    assert old.id == 1


DRIVER = """
import sys, time
from pathlib import Path
sys.path[:0] = [{tests!r}, {root!r}]
from nightcrew.repo import Target
import nightcrew.crew as module
from test_crew import base, crew, good_answer

target = Target("school", Path({path!r}), sys.executable, "tests", Path({state!r}))
calls = Path({calls!r})

def ask(prompt):
    with calls.open("a") as log:
        log.write("call\\n")
    return good_answer(prompt)

if {hang!r}:
    real = module.sabotage
    def sabotage(repo, file, *rest):
        if file == "grades.py":
            (repo / file).write_text("planted bug")
            Path({ready!r}).touch()
            time.sleep(60)
        return real(repo, file, *rest)
    module.sabotage = sabotage
night, _ = crew(target, Path({runs!r}), ask)
print(night.run(base(target)))
"""


def test_kill_9_mid_stage_loses_nothing_that_was_finished(target: Target, tmp_path: Path) -> None:
    def start(hang: bool) -> subprocess.Popen[str]:
        script = tmp_path / "driver.py"
        script.write_text(DRIVER.format(
            tests=str(Path(__file__).parent), root=str(Path(__file__).parents[1]),
            path=str(target.path), state=str(target.state_dir),
            calls=str(tmp_path / "calls"), ready=str(tmp_path / "ready"), runs=str(tmp_path / "runs"), hang=hang,
        ))  # fmt: skip
        return subprocess.Popen([sys.executable, str(script)], stdout=subprocess.PIPE, text=True)

    first = start(hang=True)
    deadline = time.monotonic() + 60
    while not (tmp_path / "ready").exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    os.kill(first.pid, signal.SIGKILL)
    first.communicate()
    assert (target.path / "grades.py").read_text() == "planted bug"
    assert "file 2 | sabotage | attempt 1 | interrupted, will run again" in status(Store(target.state_dir / "state.db"))

    second = start(hang=False)
    output, _ = second.communicate(timeout=60)
    assert second.returncode == 0
    found = results(Path(output.strip().splitlines()[-1]))
    assert found["grades.py"]["planted_caught"] == 3
    assert (tmp_path / "calls").read_text().count("call") == 2, "finished stages were not paid for again"
    assert (target.path / "grades.py").read_text() != "planted bug"


def test_a_night_saved_before_dropped_tests_were_recorded_can_carry_on() -> None:
    saved = asdict(tester.TesterReport("tests/test_x.py", 1, 0, (), (), 100.0))
    del saved["dropped"]
    assert _saved_tests({**saved, "sha": "abc"}).dropped == ()
