import sys
from pathlib import Path

import pytest

from nightcrew.cli import main
from nightcrew.errors import AlreadyRunning, SetupError
from nightcrew.repo import (
    Target,
    _test_requirements,
    find_tests_dir,
    git,
    is_source,
    module_name,
    only_crew,
    open_target,
    prepare,
)


def test_finds_where_the_tests_live() -> None:
    assert find_tests_dir(["pkg/a.py", "pkg/tests/test_a.py", "pkg/tests/test_b.py", "scripts/test_c.py"]) == "pkg/tests"
    with pytest.raises(SetupError, match="no pytest tests"):
        find_tests_dir(["a.py"])


def test_tells_source_from_everything_else() -> None:
    assert [
        file for file in ("src/a.py", "tests/util.py", "test_a.py", "docs/conf.py", "setup.py", "a.c") if is_source(file)
    ] == ["src/a.py"]


def test_names_modules_the_way_tests_import_them(tmp_path: Path) -> None:
    for package in ("src/pkg/sub", "src/pkg", "flat"):
        (tmp_path / package).mkdir(parents=True, exist_ok=True)
        (tmp_path / package / "__init__.py").touch()
    names = {
        file: module_name(tmp_path, file)
        for file in ("src/pkg/sub/mod.py", "src/pkg/__init__.py", "flat/a.py", "top.py", "ns/a.py")
    }
    assert list(names.values()) == ["pkg.sub.mod", "pkg", "flat.a", "top", "ns.a"]


def test_reads_what_the_tests_need(tmp_path: Path) -> None:
    (tmp_path / "requirements.txt").touch()
    (tmp_path / "pyproject.toml").write_text(
        '[project]\nname="x"\n[project.optional-dependencies]\ntests=["a"]\ngpu=["b"]\n'
        '[dependency-groups]\ndev=["c", {include-group="d"}]\n'
    )
    assert _test_requirements(tmp_path) == ["-r", "requirements.txt", "c", "-e", ".[tests]"]


def test_prepare_undoes_an_interrupted_stage(target: Target) -> None:
    Path(target.path, "grades.py").write_text("planted bug")
    Path(target.path, "tests/test_nightcrew_grades.py").write_text("half written")
    Path(target.path, "_version.py").write_text("made by the build")
    prepare(target, "night-shift/x", git(target.path, "rev-parse", "HEAD"))
    assert git(target.path, "status", "--porcelain") == "?? _version.py"


def test_only_one_crew_at_a_time(tmp_path: Path) -> None:
    with only_crew(tmp_path), pytest.raises(AlreadyRunning), only_crew(tmp_path):
        pass
    with only_crew(tmp_path):
        pass


def test_opening_again_picks_up_new_commits(source_repo: Path, target: Target, tmp_path: Path) -> None:
    from conftest import commit

    (source_repo / "new.py").write_text("x = 1\n")
    commit(source_repo, "more")
    open_target(str(source_repo), tmp_path / "targets", python=sys.executable)
    assert (target.path / "new.py").exists()


@pytest.mark.parametrize("args", [["run", "--upload-pack=evil"], ["run", "./nowhere"], ["run", "x", "--model", "unknown"]])
def test_command_line_refuses_bad_setups(args: list[str], tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("GEMINI_API_KEY", "x")
    try:
        assert main(args) == 2
    except SystemExit as error:
        assert error.code == 2
