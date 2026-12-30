from pathlib import Path

from conftest import GRADES, commit

from nightcrew.repo import Target, git
from nightcrew.time_machine import bug_fixes, replay

TEST_FILE = "tests/test_nightcrew_grades.py"


def outcomes(target: Target, test: str) -> list[str]:
    Path(target.path, TEST_FILE).write_text(test)
    return [bug.outcome for bug in replay(target, "grades.py", TEST_FILE)]


def test_tells_caught_missed_and_not_run_apart(target: Target) -> None:
    assert outcomes(target, "from grades import grade\n\ndef test_a():\n    assert grade(50) == 'pass'\n") == ["caught"]
    assert outcomes(target, "from grades import grade\n\ndef test_a():\n    assert grade(80) == 'pass'\n") == ["missed"]
    assert outcomes(target, "import grades, missing\n\ndef test_a(): ...\n") == ["could not run"]
    assert git(target.path, "worktree", "list").count("\n") == 0


def test_code_that_did_not_exist_yet_is_not_a_caught_bug(target: Target) -> None:
    Path(target.path, "grades.py").write_text(GRADES + "\n\ndef best(scores):\n    return max(scores)\n")
    commit(target.path, "fix: add best")
    found = outcomes(target, "import grades\n\ndef test_best():\n    assert grades.best([1, 2]) == 2\n")
    assert found == ["could not run", "could not run"]


def test_skips_lint_typo_and_first_commits(target: Target) -> None:
    for subject in ("fix lint", "Fix typos", "fix docs"):
        Path(target.path, "grades.py").write_text(f"{GRADES}# {subject}\n")
        commit(target.path, subject)
    assert [subject for _, subject in bug_fixes(target.path, "grades.py", 5)] == ["fix: 50 is a pass"]
