"""The crew's own clone of a target repo. Your copy is never touched, so the clone can be reset at any time."""

import fcntl
import os
import re
import subprocess
import sys
import tomllib
from collections import Counter
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from nightcrew.errors import AlreadyRunning, SetupError
from nightcrew.runner import child_env, run_command

INSTALL_TIMEOUT = 1800
TEST_PREFIX = "test_nightcrew_"
TEST_GROUPS = re.compile(r"^(tests?|testing|dev|develop|development)$", re.IGNORECASE)
NOT_SOURCE = {
    "test",
    "tests",
    "doc",
    "docs",
    "example",
    "examples",
    "benchmark",
    "benchmarks",
    "scripts",
    "setup.py",
    "conftest.py",
}


@dataclass(frozen=True)
class Target:
    name: str
    path: Path
    python: str
    tests_dir: str
    state_dir: Path


def git(path: Path, *args: str) -> str:
    env = child_env() | {"GIT_TERMINAL_PROMPT": "0"}
    done = subprocess.run(["git", *args], cwd=path, env=env, capture_output=True, text=True, errors="replace")
    if done.returncode:
        raise RuntimeError(f"git {args[0]} failed: {done.stderr.strip()[-500:]}")
    return done.stdout.strip()


def is_test(file: str) -> bool:
    name = PurePosixPath(file).name
    return name.endswith(".py") and (name.startswith("test_") or name.endswith("_test.py"))


def is_source(file: str) -> bool:
    return file.endswith(".py") and not is_test(file) and not NOT_SOURCE & set(PurePosixPath(file).parts)


def find_tests_dir(files: Sequence[str]) -> str:
    """The folder holding most of the repo's tests, so new tests sit where its conftest.py applies."""
    folders = Counter(str(PurePosixPath(file).parent) for file in files if is_test(file))
    if not folders:
        raise SetupError("no pytest tests found (test_*.py); the crew needs a repo that already has some")
    return max(folders, key=lambda folder: (folders[folder], -len(folder)))


def module_name(root: Path, file: str) -> str:
    """How a test imports the file: src/pkg/mod.py is pkg.mod."""
    path = PurePosixPath(file)
    parts = [] if path.name == "__init__.py" else [path.stem]
    folder = path.parent
    while folder.name and (root / folder / "__init__.py").exists():
        parts, folder = [folder.name, *parts], folder.parent
    if len(parts) == 1 and folder.name and folder.name != "src":
        parts = [part for part in folder.parts if part != "src"] + parts
    return ".".join(parts)


def _test_requirements(path: Path) -> list[str]:
    """pip arguments for whatever the repo says its tests need."""
    args = [
        arg
        for name in (
            "requirements.txt",
            "requirements-dev.txt",
            "requirements-test.txt",
            "requirements_dev.txt",
            "test-requirements.txt",
            "dev-requirements.txt",
        )
        if (path / name).exists()
        for arg in ("-r", name)
    ]
    config = (
        tomllib.loads((path / "pyproject.toml").read_text(encoding="utf8")) if (path / "pyproject.toml").exists() else {}
    )
    for name, group in config.get("dependency-groups", {}).items():
        if TEST_GROUPS.match(name):
            args += [entry for entry in group if isinstance(entry, str)]
    if "project" in config or "build-system" in config or (path / "setup.py").exists():
        extras = [name for name in config.get("project", {}).get("optional-dependencies", {}) if TEST_GROUPS.match(name)]
        args += ["-e", f".[{','.join(extras)}]" if extras else "."]
    return args


def _install(path: Path, venv: Path, packages: Sequence[str]) -> str:
    python = str(venv / "bin/python")
    marker = venv / "nightcrew-installed"
    wanted = " ".join([git(path, "rev-parse", "HEAD"), *packages])
    if marker.exists() and marker.read_text() == wanted:
        return python
    print("installing the repo and its test requirements (this can take a while)", file=sys.stderr)
    pip = [python, "-m", "pip", "install", "-q", "--disable-pip-version-check"]
    for command in (
        [sys.executable, "-m", "venv", str(venv)],
        [*pip, "pytest", "coverage", *_test_requirements(path), *packages],
    ):
        code, output = run_command(command, path, INSTALL_TIMEOUT)
        if code:
            raise SetupError(f"could not install the repo:\n{output.strip()[-1500:]}")
        if code is None:
            raise SetupError("installing the repo took too long")
    marker.write_text(wanted)
    return python


def open_target(source: str, targets: Path, packages: Sequence[str] = (), python: str | None = None) -> Target:
    """Clones (or updates) the repo under `targets` and installs it in an environment of its own."""
    local = Path(source).expanduser()
    if not source.startswith("https://") and not (local / ".git").exists():
        raise SetupError(f"not a repo: {source} (use an https:// address, or a folder with a .git)")
    address = source if source.startswith("https://") else str(local.resolve())
    words = re.sub(r"\.git$", "", address.rstrip("/")).split("/")
    name = re.sub(r"[^\w.-]", "-", "-".join(words[-2:] if source.startswith("https://") else words[-1:]))
    folder = targets.resolve() / name
    path = folder / "repo"
    try:
        if not path.exists():
            folder.mkdir(parents=True, exist_ok=True)
            git(folder, "clone", "-q", "--", address, "repo")
        git(path, "fetch", "-q", "origin")
        git(path, "remote", "set-head", "origin", "--auto")
        git(path, "checkout", "-q", "-f", "--detach", "origin/HEAD")
    except RuntimeError as error:
        raise SetupError(str(error)) from error
    folder_of_tests = find_tests_dir(git(path, "ls-files").splitlines())
    return Target(name, path, python or _install(path, folder / "venv", packages), folder_of_tests, folder)


def new_test_path(target: Target, file: str) -> str:
    stem = re.sub(r"\W+", "_", re.sub(r"^src/", "", file).removesuffix(".py"))
    return str(PurePosixPath(target.tests_dir) / f"{TEST_PREFIX}{stem}.py")


def prepare(target: Target, branch: str, sha: str) -> None:
    """Puts the clone back to `sha` on `branch`, undoing anything an interrupted stage left behind."""
    Path(target.path, ".git/index.lock").unlink(missing_ok=True)  # the crew's lock says no other git runs here
    git(target.path, "checkout", "-q", "-f", "-B", branch, sha)
    git(target.path, "clean", "-fdq", "--", f":(glob)**/{TEST_PREFIX}*")


def commit_test(target: Target, test_file: str, message: str) -> str:
    changed = git(target.path, "status", "--porcelain", "--untracked-files=no", "--", ".", f":(exclude){test_file}")
    if changed:
        raise RuntimeError(f"the new tests changed the repo's own files: {changed}")
    git(target.path, "add", "-f", "--", test_file)
    git(
        target.path,
        "-c",
        "user.name=Night Shift Crew",
        "-c",
        "user.email=night-shift@localhost",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "--no-verify",
        "-m",
        message,
    )
    return git(target.path, "rev-parse", "HEAD")


@contextmanager
def only_crew(targets: Path) -> Iterator[None]:
    """One crew at a time. The system drops the lock when the process ends, even after `kill -9`."""
    targets.mkdir(parents=True, exist_ok=True)
    lock = os.open(targets / "lock", os.O_CREAT | os.O_RDWR)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    except BlockingIOError as error:
        raise AlreadyRunning(f"another crew is already working in {targets}") from error
    finally:
        os.close(lock)
