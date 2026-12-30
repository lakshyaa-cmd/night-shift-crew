import ast

import pytest

from nightcrew.mutants import apply, find_mutants, pick


def mutated(source: str) -> set[str]:
    return {apply(source.encode(), mutant).decode() for mutant in find_mutants(source.encode())}


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("x = a < b\n", "x = (a <= b)\n"),
        ("x = a == b\n", "x = (a != b)\n"),
        ("x = a in b\n", "x = (a not in b)\n"),
        ("x = a and b\n", "x = (a or b)\n"),
        ("x = a + b\n", "x = (a - b)\n"),
        ("x = a * b\n", "x = (a / b)\n"),
        ("x = 3\n", "x = (4)\n"),
        ("x = True\n", "x = (False)\n"),
        ("if ready:\n    pass\n", "if (not ready):\n    pass\n"),
    ],
)
def test_plants_each_kind_of_bug(source: str, expected: str) -> None:
    assert expected in mutated(source)


def test_changes_only_one_comparison_in_a_chain() -> None:
    assert mutated("x = a < b < c\n") == {"x = (a <= b < c)\n", "x = (a < b <= c)\n"}


def test_positions_are_right_after_non_ascii_text() -> None:
    assert 'x = "é下午"; y = (a <= b)\n' in mutated('x = "é下午"; y = a < b\n')


@pytest.mark.parametrize(
    "source",
    [
        "def f(x: Literal[1]) -> Literal[2]: ...\n",
        "x: Literal[1]\n",
        'if __name__ == "__main__":\n    pass\n',
        "if TYPE_CHECKING:\n    pass\n",
        "TYPE_CHECKING = False\n",
        'x = "a" + b\n',
        'x = f"{a + b:>10}"\n',
    ],
)
def test_skips_code_where_a_bug_would_mean_nothing(source: str) -> None:
    assert mutated(source) == set()


def test_every_mutant_is_valid_python_that_differs_from_the_original() -> None:
    source = "def f(a, b):\n    while a < 10 and not b:\n        a += 1 * (b or 2)\n    return [i for i in a if i > 0]\n"
    results = mutated(source)
    assert len(results) >= 8
    assert all(ast.dump(ast.parse(result)) != ast.dump(ast.parse(source)) for result in results)


def test_pick_spreads_over_the_file_and_is_repeatable() -> None:
    mutants = find_mutants(b"".join(b"x = %d\n" % n for n in range(100)))
    chosen = pick(mutants, 5)
    assert [mutant.line for mutant in chosen] == [1, 21, 41, 61, 81]
    assert pick(mutants, 500) == mutants
    assert pick(mutants, 0) == []
