from pathlib import Path

import pytest
from conftest import GOOD_GRADES, git

from nightcrew.repo import Target
from nightcrew.tester import extract_code, first_prompt, suspected_bugs, write_tests

BAD = "```python\nfrom grades import grade\n\n\ndef test_wrong():\n    assert grade(1) == 'pass'\n```"
FLAKY = """```python
from pathlib import Path
from grades import grade


def test_flaky():
    marker = Path(__file__).with_suffix(".marker")
    first = not marker.exists()
    marker.touch()
    assert first and grade(1)
```"""


def test_keeps_tests_that_pass_three_times(target: Target) -> None:
    report = write_tests(target, "grades.py", lambda prompt: GOOD_GRADES)
    assert (report.cases, report.repairs, report.line_coverage) == (1, 0, 100.0)
    assert report.test_file == "tests/test_nightcrew_grades.py"


@pytest.mark.parametrize(
    ("draft", "told"),
    [
        (BAD, "assert 'fail' == 'pass'"),
        (FLAKY, "Flaky tests: tests.test_nightcrew_grades::test_flaky"),
        ("```python\nimport nope\n```", "No module named 'nope'"),
    ],
)
def test_sends_problems_back_for_repair(target: Target, draft: str, told: str) -> None:
    prompts: list[str] = []

    def ask(prompt: str) -> str:
        prompts.append(prompt)
        return draft if len(prompts) == 1 else GOOD_GRADES

    report = write_tests(target, "grades.py", ask)
    assert report.repairs == 1
    assert told in prompts[1]


def test_refuses_tests_that_never_touch_the_file(target: Target) -> None:
    with pytest.raises(RuntimeError, match="never import grades.py"):
        write_tests(target, "grades.py", lambda prompt: "def test_nothing():\n    assert True\n")


def test_prompt_names_the_module_and_shows_an_example(target: Target) -> None:
    prompt = first_prompt(target, "grades.py", "tests/test_nightcrew_grades.py")
    assert "as `grades`" in prompt
    assert "test_imports.py" in prompt
    assert "Fix every random seed" in prompt


def test_reads_the_models_answer() -> None:
    assert extract_code("Here:\n```python\nx = 1\n```\nDone") == "x = 1\n"
    assert extract_code("x = 1") == "x = 1\n"
    assert extract_code("```python\nx = 1") == "x = 1\n"
    assert extract_code('```python\nx = "```"\n```') == 'x = "```"\n'
    assert suspected_bugs("# SUSPECTED BUG: a\nx = 1\n# SUSPECTED BUG:  b ") == ("a", "b")


def test_repo_changes_by_the_new_tests_are_refused(target: Target) -> None:
    from nightcrew.repo import commit_test

    Path(target.path, "stats.py").write_text("changed")
    with pytest.raises(RuntimeError, match="changed the repo's own files"):
        commit_test(target, "tests/test_imports.py", "x")
    git(target.path, "checkout", "-q", "--", ".")
