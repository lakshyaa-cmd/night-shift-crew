from pathlib import Path

import pytest

from nightcrew.copied import copied_math
from nightcrew.learn import learn
from nightcrew.repo import Target
from nightcrew.tester import write_tests

SOURCE = """def spread(values, weights):
    middle = sum(v * w for v, w in zip(values, weights)) / sum(weights)
    total = sum(w * (v - middle) ** 2 for v, w in zip(values, weights))
    return (total / sum(weights)) ** 0.5
"""
COPY = """def test_copy():
    xs, ws = [1, 2, 3], [1, 1, 2]
    mean = sum(x * y for x, y in zip(xs, ws)) / sum(ws)
    t = sum(y * (x - mean) ** 2 for x, y in zip(xs, ws))
    assert spread(xs, ws) == pytest.approx((t / sum(ws)) ** 0.5)
"""
BY_HAND = """def test_by_hand():
    assert spread([1, 3], [1, 1]) == pytest.approx(1.0)
    total = 1 + 2
    assert total == 3
"""
HEAD = "import pytest\nfrom spread import spread\n\n\n"


def test_finds_a_copy_even_with_other_names() -> None:
    assert list(copied_math(COPY + "\n\n" + BY_HAND, SOURCE)) == ["test_copy"]


def test_finds_a_copy_hidden_in_a_helper() -> None:
    helper = COPY.replace("def test_copy():", "def reference():")
    tests = f"{helper}\n\ndef test_uses_it():\n    reference()\n\n\n{BY_HAND}"
    assert set(copied_math(tests, SOURCE)) == {"reference", "test_uses_it"}


def test_code_that_does_not_parse_is_left_to_pytest() -> None:
    assert copied_math("def broken(:\n", SOURCE) == {}


def test_first_tests_drop_a_copy_the_model_will_not_fix(target: Target) -> None:
    (target.path / "spread.py").write_text(SOURCE)
    prompts: list[str] = []

    def ask(prompt: str) -> str:
        prompts.append(prompt)
        return HEAD + COPY + "\n\n" + BY_HAND

    report = write_tests(target, "spread.py", ask)

    assert "test_copy copies its math" in prompts[1]
    assert report.cases == 1 and report.flaky == ()
    assert len(report.dropped) == 1 and "copies its math" in report.dropped[0]
    assert "test_copy" not in Path(target.path, report.test_file).read_text()


def test_lessons_drop_a_copy_too(target: Target, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("nightcrew.learn.MIN_BUGS", 2)  # so this short file is split
    (target.path / "spread.py").write_text(SOURCE)
    first = write_tests(target, "spread.py", lambda prompt: HEAD + "def test_it():\n    assert callable(spread)\n")
    report = learn(target, "spread.py", first, lambda prompt: HEAD + COPY + "\n\n" + BY_HAND, 20, 30)
    kept = Path(target.path, first.test_file).read_text()
    assert report and report.lessons_kept == 1
    assert "test_by_hand" in kept and "test_copy" not in kept
