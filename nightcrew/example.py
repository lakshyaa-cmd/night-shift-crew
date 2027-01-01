"""Finds the repo's own tests that best show how to call the code in one file."""

import ast
import re
from pathlib import Path, PurePosixPath

from nightcrew.repo import TEST_PREFIX, Target, is_test

MAX_EXAMPLE = 8_000


def _public_names(source: str) -> list[str]:
    nodes = ast.parse(source).body
    kinds = ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef
    return [node.name for node in nodes if isinstance(node, kinds) and not node.name.startswith("_")]


def _excerpt(test: str, calls: re.Pattern[str]) -> str:
    """The whole test file if it is short. Otherwise its imports, then the tests and setup that fit, callers first."""
    if len(test) <= MAX_EXAMPLE:
        return test
    try:
        body = ast.parse(test).body
    except SyntaxError:
        return test[:MAX_EXAMPLE]
    lines = test.splitlines()

    def text(node: ast.stmt) -> str:
        first = min([node.lineno, *(mark.lineno for mark in getattr(node, "decorator_list", []))])
        return "\n".join(lines[first - 1 : node.end_lineno])

    pieces: list[tuple[str, str]] = []
    """(the class it sits in, its text)"""
    for node in body:
        if isinstance(node, ast.ClassDef):
            header = "\n".join(lines[node.lineno - 1 : node.body[0].lineno - 1]) or lines[node.lineno - 1]
            pieces += [(header, text(child)) for child in node.body if isinstance(child, ast.FunctionDef)]
        elif isinstance(node, ast.FunctionDef):
            pieces.append(("", text(node)))
    kept = [text(node) for node in body if isinstance(node, ast.Import | ast.ImportFrom)]
    left, last = MAX_EXAMPLE - sum(len(part) + 1 for part in kept), ""
    for header, piece in pieces:
        if calls.search(piece) and len(piece) + len(header) + 2 <= left:
            new = [header, piece] if header and header != last else [piece]
            kept, left, last = [*kept, *new], left - sum(len(part) + 1 for part in new), header
    return "\n".join(kept)[:MAX_EXAMPLE]


def find_example(target: Target, file: str) -> tuple[str, str] | None:
    """A test file's path and the useful part of it: one named after this file, or that calls its code the most."""
    source = Path(target.path, file).read_text(encoding="utf8", errors="replace")
    names = _public_names(source)
    calls = re.compile(rf"\b(?:{'|'.join(map(re.escape, names))})\(" if names else r"(?!)")
    plain = PurePosixPath(file).stem.replace("_", "")
    best: tuple[tuple[bool, int], str, str] | None = None
    for path in sorted(Path(target.path, target.tests_dir).rglob("*.py")):
        if not is_test(path.name) or path.name.startswith(TEST_PREFIX):
            continue
        test = path.read_text(encoding="utf8", errors="replace")
        named = re.sub(r"^test_|_test$", "", path.stem).replace("_", "") == plain
        score = (named, len(calls.findall(test)))
        if best is None or score > best[0]:
            best = score, path.relative_to(target.path).as_posix(), test
    return (best[1], _excerpt(best[2], calls)) if best else None


def example_prompt(target: Target, file: str) -> str:
    """The part of a prompt that shows the example. Empty when the repo has no tests."""
    example = find_example(target, file)
    if not example:
        return ""
    return (
        f"\n\nFrom an existing test in this repo ({example[0]}). Learn its style, and how it sets up and calls the code: "
        f"argument types, shapes and order. Write your own tests, don't repeat these:\n```python\n{example[1]}\n```"
    )
