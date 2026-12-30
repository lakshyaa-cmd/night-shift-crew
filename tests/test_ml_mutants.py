import pytest

from nightcrew.mutants import apply, find_mutants, pick


def ml_bugs(source: str) -> set[str]:
    return {apply(source.encode(), m).decode() for m in find_mutants(source.encode()) if m.ml}


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("x.sum(axis=0)\n", "(x.sum(axis=1))\n"),
        ("x.softmax(dim=-1)\n", "(x.softmax(dim=0))\n"),
        ("loss = err.mean()\n", "loss = (err.sum())\n"),
        ("i = np.argmax(p)\n", "i = (np.argmin(p))\n"),
        ("model.eval()\n", "(model.train())\n"),
        ("with torch.no_grad():\n    pass\n", "with (torch.enable_grad()):\n    pass\n"),
        ("optimizer.zero_grad()\n", "(None)\n"),
        ("torch.manual_seed(0)\n", "(None)\n"),
        ("np.random.seed(0)\n", "(None)\n"),
        ("t = target.detach()\n", "t = (target)\n"),
        ("s = train_test_split(X, random_state=42)\n", "s = (train_test_split(X, random_state=None))\n"),
        ("s = train_test_split(X, stratify=y)\n", "s = (train_test_split(X, stratify=None))\n"),
        ("Z = scaler.transform(X_test)\n", "Z = (scaler.fit_transform(X_test))\n"),
        ("X_train = 1\nm.score(X_test)\n", "X_train = 1\n(m.score(X_train))\n"),
    ],
)
def test_plants_silent_ml_bugs(source: str, expected: str) -> None:
    assert expected in ml_bugs(source)


@pytest.mark.parametrize(
    "source",
    [
        "df.eval('a + b')\n",  # pandas, not a model's eval mode
        "m.score(X_test)\n",  # there is no X_train to leak
        "images.transform(batch)\n",  # not test data, so fit_transform would only crash
        "total = sum(values)\n",
        "train = Value(1)\nx = f(Value, values, latest)\n",  # not validation or test data
    ],
)
def test_leaves_lookalikes_alone(source: str) -> None:
    assert ml_bugs(source) == set()


def test_an_axis_is_not_also_bumped_to_one_that_only_crashes() -> None:
    assert [m.description for m in find_mutants(b"x.sum(axis=1)\n")] == ["ML: sum → mean", "ML: axis=1 → axis=0"]


def test_ml_bugs_get_up_to_half_the_places() -> None:
    source = b"".join(b"a%d = 1\n" % n for n in range(50)) + b"".join(b"b%d = x.mean()\n" % n for n in range(50))
    chosen = pick(find_mutants(source), 10)
    assert sum(m.ml for m in chosen) == 5
    assert [m.line for m in chosen] == sorted(m.line for m in chosen)
    only_ml = find_mutants(b"x.mean()\n" * 9)
    assert len(pick(only_ml, 6)) == 6
