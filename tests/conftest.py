import subprocess
import sys
from pathlib import Path

import pytest

from nightcrew.repo import Target, open_target

GRADES = """def grade(score):
    if score >= 50:
        return "pass"
    return "fail"
"""
STATS = """def spread(values):
    low = min(values)
    high = max(values)
    return high - low


def share(part, whole):
    if whole == 0:
        return 0.0
    return part / whole
"""
GOOD_GRADES = """```python
from grades import grade


def test_edges():
    assert [grade(score) for score in (49, 50, 51)] == ["fail", "pass", "pass"]
```"""
GOOD_STATS = """```python
# SUSPECTED BUG: share hides a missing total
import pytest

from stats import share, spread


def test_spread():
    assert spread([3, 9, 5]) == 6


def test_share():
    assert share(1, 4) == pytest.approx(0.25)
    assert share(1, 0) == 0.0
```"""


def git(path: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-c", "user.name=T", "-c", "user.email=t@example.invalid", *args], cwd=path, check=True, capture_output=True
    )


def commit(path: Path, message: str) -> None:
    git(path, "add", "-A")
    git(path, "commit", "-m", message)


@pytest.fixture
def source_repo(tmp_path: Path) -> Path:
    """Two source files, one weak test, and one past bug fix in grades.py."""
    path = tmp_path / "school"
    (path / "tests").mkdir(parents=True)
    git(tmp_path, "init", "-q", "-b", "trunk", str(path))
    (path / "grades.py").write_text(GRADES.replace(">=", ">"))
    (path / "stats.py").write_text(STATS)
    (path / "tests/test_imports.py").write_text(
        "import grades\nimport stats\n\n\ndef test_imports():\n    assert grades and stats\n"
    )
    commit(path, "start")
    (path / "grades.py").write_text(GRADES)
    commit(path, "fix: 50 is a pass")
    return path


@pytest.fixture
def target(source_repo: Path, tmp_path: Path) -> Target:
    return open_target(str(source_repo), tmp_path / "targets", python=sys.executable)
