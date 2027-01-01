"""Finds tests whose expected values come from a copy of the code they test.

Such a test passes even when the code is wrong, because it makes the same mistake.
"""

import ast
from collections.abc import Iterator

MIN_STEP = 3
"""Operations in one statement before it counts: `a + b` looks alike everywhere."""
MIN_COPIED = 8
"""Operations in all the copied statements of one test before it is called a copy."""
COPIED = (
    "copies its math from the code under test, so it would pass even if that code were wrong. Get the expected value "
    "another way: worked out by hand for a tiny input, from a known property, or with plain loops"
)

Function = ast.FunctionDef | ast.AsyncFunctionDef
OPERATIONS = ast.BinOp | ast.UnaryOp | ast.Compare | ast.Call | ast.Subscript | ast.BoolOp


def _shape(node: ast.AST) -> str:
    """The calculation without its variable names or numbers, so renaming doesn't hide a copy."""
    if isinstance(node, ast.Call):
        called = node.func
        name = called.attr if isinstance(called, ast.Attribute) else getattr(called, "id", "?")
        owner = [called.value] if isinstance(called, ast.Attribute) else []
        return f"{name}({','.join(map(_shape, [*owner, *node.args, *(word.value for word in node.keywords)]))})"
    if isinstance(node, ast.Name | ast.Attribute | ast.Constant):
        return "_"
    return f"{type(node).__name__}({','.join(map(_shape, ast.iter_child_nodes(node)))})"


def _steps(tree: ast.AST) -> Iterator[tuple[str, int]]:
    """Each assigned or returned calculation, and how many operations it has."""
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign | ast.AugAssign | ast.AnnAssign | ast.Return) and node.value:
            size = sum(isinstance(child, OPERATIONS) for child in ast.walk(node.value))
            if size >= MIN_STEP:
                yield _shape(node.value), size


def copied_math(tests: str, source: str) -> dict[str, str]:
    """Functions in `tests` that repeat the source's calculations, or call a helper that does, each with a message."""
    # shortcut: compares whole statements, so a copy split into other steps gets through; compare values if that is common
    try:
        functions = [node for node in ast.walk(ast.parse(tests)) if isinstance(node, Function)]
    except SyntaxError:  # pytest reports it
        return {}
    known = {shape for shape, _ in _steps(ast.parse(source))}
    shared = {node.name: sum(size for shape, size in set(_steps(node)) if shape in known) for node in functions}
    found = {name for name, size in shared.items() if size >= MIN_COPIED}
    while callers := {
        node.name
        for node in functions
        if node.name not in found and any(isinstance(child, ast.Name) and child.id in found for child in ast.walk(node))
    }:
        found |= callers
    return {node.name: f"{node.name} {COPIED}" for node in functions if node.name in found}
