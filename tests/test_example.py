import pytest

from nightcrew.example import MAX_EXAMPLE, example_prompt, find_example
from nightcrew.repo import Target


@pytest.fixture
def repo(target: Target) -> Target:
    (target.path / "fast_loss.py").write_text("class FastLoss:\n    pass\n\n\ndef _hidden():\n    pass\n")
    (target.path / "tests/losses").mkdir()
    return target


def add(repo: Target, name: str, text: str) -> None:
    (repo.path / "tests" / name).write_text(text)


def test_finds_the_test_that_calls_the_code_even_in_a_subfolder(repo: Target) -> None:
    add(repo, "test_aaa.py", "def test_other():\n    assert 1\n")
    add(repo, "losses/test_margins.py", "def test_it():\n    assert FastLoss()\n")
    assert find_example(repo, "fast_loss.py") == (
        "tests/losses/test_margins.py",
        "def test_it():\n    assert FastLoss()\n",
    )


def test_prefers_the_test_named_after_the_file(repo: Target) -> None:
    add(repo, "test_many.py", "FastLoss()\n" * 9)
    add(repo, "losses/test_fastloss.py", "FastLoss()\n")
    found = find_example(repo, "fast_loss.py")
    assert found and found[0] == "tests/losses/test_fastloss.py"


def test_never_shows_the_crews_own_tests(repo: Target) -> None:
    add(repo, "test_nightcrew_fast_loss.py", "FastLoss()\n")
    assert "nightcrew" not in example_prompt(repo, "fast_loss.py")


def test_a_long_test_file_is_cut_down_to_the_tests_that_call_the_code(repo: Target) -> None:
    filler = "".join(f"    def test_{i}(self):\n        assert {i} == {i}\n\n" for i in range(400))
    long = f"import torch\n\n\nclass TestAll(Base):\n{filler}    @mark\n    def test_loss(self):\n        FastLoss()\n"
    add(repo, "test_all.py", long)
    found = find_example(repo, "fast_loss.py")
    assert found and len(found[1]) < MAX_EXAMPLE
    assert found[1] == "import torch\nclass TestAll(Base):\n    @mark\n    def test_loss(self):\n        FastLoss()"


def test_says_nothing_when_the_repo_has_no_tests(repo: Target) -> None:
    for path in (repo.path / "tests").rglob("*.py"):
        path.unlink()
    assert example_prompt(repo, "fast_loss.py") == ""
