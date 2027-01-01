from pathlib import Path

import pytest
from conftest import commit
from test_crew import base, crew, results

from nightcrew.learn import MAX_TRIES, MIN_BUGS, add_imports, add_tests, drop_tests, learn, split, unreachable
from nightcrew.mutants import find_mutants
from nightcrew.repo import Target
from nightcrew.tester import write_tests

SCORES = """def total(values):
    return sum(value * 2 for value in values)


def level(score):
    if score > 90:
        return "gold"
    if score > 70:
        return "silver"
    if score > 50:
        return "bronze"
    return "none"


def change(old, new):
    if old == 0:
        return 0
    return (new - old) / old


def clip(value, low, high):
    if value < low:
        return low
    if value > high:
        return high
    return value + 0
"""
WEAK = """```python
from scores import level


def test_top():
    assert level(95) == "gold"
```"""
STRONG = """```python
import pytest

from scores import change, clip, level, total


def test_all():
    assert total([1, 2]) == 6
    assert [level(s) for s in (91, 90, 71, 70, 51, 50)] == ["gold", "silver", "silver", "bronze", "bronze", "none"]
    assert change(4, 5) == pytest.approx(0.25)
    assert change(0, 5) == 0
    assert change(1, 3) == 2
    assert [clip(v, 2, 8) for v in (1, 2, 5, 8, 9)] == [2, 2, 5, 8, 8]
```"""


@pytest.fixture
def scores(source_repo: Path, target: Target) -> Target:
    """The school repo with a file that has enough bugs to split."""
    (target.path / "scores.py").write_text(SCORES)
    (target.path / "tests/test_imports.py").write_text("import scores\n\n\ndef test_imports():\n    assert scores\n")
    commit(target.path, "add scores")
    return target


def test_practice_and_hidden_bugs_never_share_a_line() -> None:
    mutants = find_mutants(SCORES.encode())
    practice, hidden = split(mutants)
    assert len(mutants) >= MIN_BUGS
    assert sorted(practice + hidden, key=mutants.index) == mutants
    assert practice and hidden
    assert not {mutant.line for mutant in practice} & {mutant.line for mutant in hidden}


def test_ml_bugs_go_to_both_halves() -> None:
    source = "\n".join(f"a{i} = x.sum(axis={i % 2})\nb{i} = a{i} + 1" for i in range(6))
    practice, hidden = split(find_mutants(source.encode()))
    assert any(mutant.ml for mutant in practice) and any(mutant.ml for mutant in hidden)


def test_a_file_with_few_bugs_is_not_split() -> None:
    mutants = find_mutants(b"x = 1 + 2\n")
    assert split(mutants) == ([], mutants)


def test_learns_from_misses_without_ever_seeing_a_hidden_bug(scores: Target) -> None:
    first = write_tests(scores, "scores.py", lambda prompt: WEAK)
    prompts: list[str] = []

    def ask(prompt: str) -> str:
        prompts.append(prompt)
        return STRONG

    report = learn(scores, "scores.py", first, ask, 20, 30)

    assert report and report.tests and report.tests.line_coverage == 100.0
    assert report.practice_after > report.practice_before
    assert report.never_run > 0
    assert report.lessons_kept >= 1
    kept = (scores.path / first.test_file).read_text()
    assert "def test_top" in kept and "def test_all" in kept
    practice, hidden = split(find_mutants(SCORES.encode()))
    told = "".join(prompt.split("Bugs your tests missed:")[1].split("Lines your")[0] for prompt in prompts)
    shown = {int(line.split()[2].rstrip(":")) for line in told.splitlines() if line.startswith("- line ")}
    assert shown and shown <= {mutant.line for mutant in practice}
    assert not shown & {mutant.line for mutant in hidden}


def test_one_failing_test_does_not_throw_the_lesson_away(scores: Target) -> None:
    first = write_tests(scores, "scores.py", lambda prompt: WEAK)
    mixed = STRONG.removesuffix("```") + "\n\ndef test_wrong():\n    assert total([1]) == 5\n```"
    report = learn(scores, "scores.py", first, lambda prompt: mixed, 20, 30)
    assert report and report.tests
    kept = (scores.path / first.test_file).read_text()
    assert "test_all" in kept and "test_wrong" not in kept


@pytest.mark.parametrize(
    "answer", [WEAK, "```python\ndef test_wrong():\n    assert False\n```", "```python\nimport nope\n```"]
)
def test_keeps_the_first_tests_when_the_new_ones_are_no_better(scores: Target, answer: str) -> None:
    first = write_tests(scores, "scores.py", lambda prompt: WEAK)
    before = (scores.path / first.test_file).read_text()
    report = learn(scores, "scores.py", first, lambda prompt: answer, 20, 30)
    assert report and report.tests is None
    assert report.practice_after == report.practice_before
    assert (scores.path / first.test_file).read_text() == before


def test_a_failing_new_test_gets_one_repair_before_it_is_dropped(scores: Target) -> None:
    first = write_tests(scores, "scores.py", lambda prompt: WEAK)
    wrong = STRONG.replace("== 6", "== 7")

    def ask(prompt: str) -> str:
        return STRONG if "Some of these tests failed" in prompt else wrong

    report = learn(scores, "scores.py", first, ask, 20, 30)
    assert report and report.lessons_kept >= 1
    assert "== 7" not in (scores.path / first.test_file).read_text()


def test_a_rejected_lesson_is_tried_again_with_what_went_wrong(scores: Target) -> None:
    first = write_tests(scores, "scores.py", lambda prompt: WEAK)
    prompts: list[str] = []
    useless = "```python\ndef test_useless():\n    assert True\n\n\ndef test_wrong():\n    assert 5 == 6\n```"

    def ask(prompt: str) -> str:
        prompts.append(prompt)
        return STRONG if "Your last try" in prompt else useless

    report = learn(scores, "scores.py", first, ask, 20, 30)

    assert report and report.lessons_kept == 1
    second = next(prompt for prompt in prompts if "Your last try" in prompt)
    assert "test_useless" in second and "assert 5 == 6" in second
    assert "test_useless" not in (scores.path / first.test_file).read_text()


def test_a_kept_lesson_is_repeated_only_for_the_bugs_it_still_misses(scores: Target) -> None:
    first = write_tests(scores, "scores.py", lambda prompt: WEAK)
    partial = "```python\nfrom scores import clip\n\n\ndef test_low():\n    assert clip(1, 2, 8) == 2\n```"
    told: list[str] = []

    def ask(prompt: str) -> str:
        if "weak on `clip`" not in prompt:
            return WEAK
        told.append(prompt.split("Bugs your tests missed:")[1].split("Lines your")[0])
        return partial if len(told) == 1 else STRONG

    report = learn(scores, "scores.py", first, ask, 20, 30)

    assert report and report.lessons_kept == 1
    assert len(told) == 2 and told[1].count("- line ") < told[0].count("- line ")
    kept = (scores.path / first.test_file).read_text()
    assert "test_low" in kept and "test_all" in kept


def test_a_lesson_that_never_helps_stops_after_the_last_try(scores: Target) -> None:
    first = write_tests(scores, "scores.py", lambda prompt: WEAK)
    prompts: list[str] = []
    report = learn(scores, "scores.py", first, lambda prompt: prompts.append(prompt) or WEAK, 20, 30)  # type: ignore[func-returns-value]
    assert report and report.lessons_kept == 0
    assert len(prompts) == report.lessons * MAX_TRIES


def test_added_tests_never_replace_one_with_the_same_name() -> None:
    old = "def test_a():\n    assert 1\n"
    assert add_tests(old, "def test_a():\n    assert 2\n").count("def test_a") == 2
    assert "def test_a_2()" in add_tests(old, "def test_a():\n    assert 2\n")


def test_adds_imports_the_new_tests_forgot_when_the_source_has_them() -> None:
    source = "import numpy as np\nfrom sklearn.svm import SVC, NuSVC\nfrom .base import Base\n\n\ndef fit():\n    pass\n"
    code = "import os\n"
    extra = "def test_a(tmp_path):\n    made = np.ones(2)\n    assert SVC, Base\n"
    extra += "    assert fit, os\n    assert len(made) and unknown\n"
    fixed = add_imports(extra, code, source, "pkg.mod")
    assert fixed.splitlines()[:4] == [
        "from pkg.mod import Base",
        "from sklearn.svm import SVC",
        "from pkg.mod import fit",
        "import numpy as np",
    ]
    assert fixed.endswith(extra)
    assert add_imports(fixed, code, source, "pkg.mod") == fixed
    assert add_imports("def broken(:\n", code, source, "pkg.mod") == "def broken(:\n"


def test_a_lesson_that_forgot_an_import_needs_no_repair(scores: Target) -> None:
    first = write_tests(scores, "scores.py", lambda prompt: WEAK)
    prompts: list[str] = []
    forgot = STRONG.replace("from scores import change, clip, level, total\n", "")

    def ask(prompt: str) -> str:
        prompts.append(prompt)
        return forgot

    report = learn(scores, "scores.py", first, ask, 20, 30)
    assert report and report.lessons_kept == 1
    assert "`scores`" in prompts[0] and "From an existing test in this repo" in prompts[0]
    assert not any("Some of these tests failed" in prompt for prompt in prompts)


def test_drops_only_the_named_tests() -> None:
    code = "@mark\ndef test_a():\n    pass\n\n\n"
    code += "class TestB:\n    def test_b(self):\n        assert 0\n\n\ndef test_c():\n    pass\n"
    left = drop_tests(code, ["tests.test_x::test_a[1-2]", "tests.test_x.TestB::test_b"])
    assert "test_a" not in left and "@mark" not in left and "test_b" not in left and "test_c" in left
    compile(left, "left", "exec")


def test_leaves_out_code_whose_package_is_not_installed(target: Target) -> None:
    source = """import json


class Missing:
    def __init__(self):
        import not_installed.sub

    def add(self, a, b):
        return a + b


class Guarded:
    def __init__(self):
        try:
            import not_installed
        except ImportError:
            self.x = 1


def present():
    import json
    return 1


def absent():
    from not_installed import y
    return y + 1
"""
    assert unreachable(source.encode(), target) == {*range(4, 10), *range(25, 28)}


def test_a_night_reports_the_score_before_and_after_on_the_same_bugs(scores: Target, tmp_path: Path) -> None:
    from nightcrew.crew import Options
    from nightcrew.repo import git

    def ask(prompt: str) -> str:
        return STRONG if "Bugs your tests missed:" in prompt else WEAK

    git(scores.path, "update-ref", "refs/remotes/origin/trunk", "HEAD")
    night, _ = crew(scores, tmp_path / "runs", ask, Options(max_files=1))
    report = night.run(base(scores))
    found = results(report)["scores.py"]
    assert found["planted_before"] < found["planted_caught"]  # type: ignore[operator]
    assert found["planted"] == len(split(find_mutants(SCORES.encode()))[1])
    assert found["coverage_new"] == 100.0
    assert "- Before learning from its misses:" in report.read_text()
    assert "clip" in git(scores.path, "show", "HEAD:tests/test_nightcrew_scores.py")
