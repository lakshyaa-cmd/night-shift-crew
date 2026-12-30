"""Finds places in a Python file where one small bug can be planted."""

import ast
import contextlib
import copy
import re
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from itertools import chain


@dataclass(frozen=True)
class Mutant:
    """One planted bug: replace source[start:end], in bytes, with `replacement`."""

    start: int
    end: int
    replacement: bytes
    line: int
    description: str
    ml: bool = False


SWAPS: dict[type[ast.AST], tuple[str, str, type[ast.AST]]] = {
    ast.Lt: ("<", "<=", ast.LtE),
    ast.LtE: ("<=", "<", ast.Lt),
    ast.Gt: (">", ">=", ast.GtE),
    ast.GtE: (">=", ">", ast.Gt),
    ast.Eq: ("==", "!=", ast.NotEq),
    ast.NotEq: ("!=", "==", ast.Eq),
    ast.Is: ("is", "is not", ast.IsNot),
    ast.IsNot: ("is not", "is", ast.Is),
    ast.In: ("in", "not in", ast.NotIn),
    ast.NotIn: ("not in", "in", ast.In),
    ast.And: ("and", "or", ast.Or),
    ast.Or: ("or", "and", ast.And),
    ast.Add: ("+", "-", ast.Sub),
    ast.Sub: ("-", "+", ast.Add),
    ast.Mult: ("*", "/", ast.Div),
    ast.Div: ("/", "*", ast.Mult),
}
ML = "ML: "
# Calls that swap for one that still runs but gives a wrong answer.
ML_METHODS = {
    "mean": "sum",
    "sum": "mean",
    "argmax": "argmin",
    "argmin": "argmax",
    "softmax": "log_softmax",
    "log_softmax": "softmax",
}
ML_CONTEXTS = {"no_grad": "enable_grad", "inference_mode": "enable_grad"}
ML_DROPPED_CALLS = {"zero_grad", "manual_seed", "seed", "clip_grad_norm_"}
ML_DROPPED_OPTIONS = {"random_state", "stratify"}
AXIS_OPTIONS = {"axis", "dim"}
HELD_OUT = re.compile(r"(?<![^_])(test|val|valid|validation)(?![^_])", re.IGNORECASE)
# Type hints are not behaviour a test can see, and f-string positions are wrong before Python 3.12.
SKIPPED_FIELDS = {"annotation", "returns", "type_params"}
SKIPPED_NODES = (ast.JoinedStr, ast.Import, ast.ImportFrom)


def _is_text(node: ast.AST) -> bool:
    return isinstance(node, ast.JoinedStr) or (isinstance(node, ast.Constant) and isinstance(node.value, str | bytes))


def _is_never_tested(node: ast.AST) -> bool:
    """`if __name__ == "__main__"`, `if TYPE_CHECKING` and `TYPE_CHECKING = False`."""
    match node:
        case ast.If(test=place) | ast.Assign(targets=[place]):
            pass
        case _:
            return False
    names = {getattr(part, "id", getattr(part, "attr", None)) for part in ast.walk(place)}
    return bool(names & {"__name__", "TYPE_CHECKING"})


def _axis(keyword: ast.keyword) -> int | None:
    """The axis number in `axis=0` or `dim=-1`; None for anything else."""
    if keyword.arg not in AXIS_OPTIONS:
        return None
    with contextlib.suppress(ValueError):
        value = ast.literal_eval(keyword.value)
        return value if type(value) is int else None
    return None


def _nodes(node: ast.AST) -> Iterator[ast.AST]:
    if isinstance(node, SKIPPED_NODES) or _is_never_tested(node):
        return
    yield node
    # Axis numbers get their own ML bug; adding 1 to one would only crash.
    if isinstance(node, ast.keyword) and _axis(node) is not None:
        return
    for field, value in ast.iter_fields(node):
        if field in SKIPPED_FIELDS:
            continue
        for child in value if isinstance(value, list) else [value]:
            if isinstance(child, ast.AST):
                yield from _nodes(child)


def _variants(node: ast.AST) -> Iterator[tuple[ast.AST, ast.AST, str]]:
    """(node to replace, its replacement, what changed) for each bug that fits this node."""
    match node:
        case ast.Compare(ops=ops):
            for index, op in enumerate(ops):
                before, after, swapped = SWAPS[type(op)]
                changed = copy.deepcopy(node)
                changed.ops[index] = swapped()  # type: ignore[call-overload]
                yield node, changed, f"{before} → {after}"
        case ast.BinOp(left=left, right=right, op=op) if type(op) in SWAPS and not (_is_text(left) or _is_text(right)):
            before, after, swapped = SWAPS[type(op)]
            yield node, ast.BinOp(left, swapped(), right), f"{before} → {after}"  # type: ignore[arg-type]
        case ast.AugAssign(target=target, op=op, value=value) if type(op) in SWAPS and not _is_text(value):
            before, after, swapped = SWAPS[type(op)]
            yield node, ast.AugAssign(target, swapped(), value), f"{before}= → {after}="  # type: ignore[arg-type]
        case ast.BoolOp(op=op, values=values):
            before, after, swapped = SWAPS[type(op)]
            yield node, ast.BoolOp(swapped(), values), f"{before} → {after}"  # type: ignore[arg-type]
        case ast.Constant(value=bool(value)):
            yield node, ast.Constant(not value), f"{value} → {not value}"
        case ast.Constant(value=int(value) | float(value)):
            yield node, ast.Constant(value + 1), f"{value} → {value + 1}"
        case ast.If(test=test) | ast.While(test=test) | ast.IfExp(test=test):
            yield test, ast.UnaryOp(ast.Not(), test), "negated condition"


def _held_out(node: ast.AST) -> str | None:
    """The name when it holds test or validation data, like X_test or val_labels."""
    return node.id if isinstance(node, ast.Name) and HELD_OUT.search(node.id) else None


def _ml_variants(node: ast.AST, names: set[str]) -> Iterator[tuple[ast.AST, ast.AST, str]]:
    """Bugs that rarely crash ML code but quietly make its results wrong."""
    if not isinstance(node, ast.Call):
        return
    match node.func:
        case ast.Attribute(value=owner, attr=method):

            def renamed(new: str) -> ast.Call:
                return ast.Call(ast.Attribute(owner, new), node.args, node.keywords)

            empty = not node.args and not node.keywords
            if swap := ML_METHODS.get(method):
                yield node, renamed(swap), f"{ML}{method} → {swap}"
            elif method == "eval" and empty:
                yield node, renamed("train"), f"{ML}eval mode → train mode"
            elif method in ML_CONTEXTS:
                yield node, ast.Call(ast.Attribute(owner, ML_CONTEXTS[method]), [], []), f"{ML}{method} → enable_grad"
            elif method in ML_DROPPED_CALLS:
                yield node, ast.Constant(None), f"{ML}{method}() removed"
            elif method == "detach" and empty:
                yield node, owner, f"{ML}detach() removed"
            elif method == "transform" and node.args and _held_out(node.args[0]):
                yield node, renamed("fit_transform"), f"{ML}scaler fitted on held-out data"
    for index, keyword in enumerate(node.keywords):
        changed = copy.deepcopy(node)
        if (axis := _axis(keyword)) is not None:
            other = 1 if axis == 0 else 0
            changed.keywords[index].value = ast.Constant(other)
            yield node, changed, f"{ML}{keyword.arg}={axis} → {keyword.arg}={other}"
        elif keyword.arg in ML_DROPPED_OPTIONS and ast.unparse(keyword.value) != "None":
            changed.keywords[index].value = ast.Constant(None)
            yield node, changed, f"{ML}{keyword.arg} removed"
    for index, argument in enumerate(node.args):
        name = _held_out(argument)
        leaked = HELD_OUT.sub("train", name) if name else None
        if leaked in names:
            changed = copy.deepcopy(node)
            changed.args[index] = ast.Name(str(leaked))
            yield node, changed, f"{ML}{name} → {leaked}"


def apply(source: bytes, mutant: Mutant) -> bytes:
    return source[: mutant.start] + mutant.replacement + source[mutant.end :]


def _is_valid(source: bytes) -> bool:
    try:
        ast.parse(source)
    except SyntaxError:
        return False
    return True


def find_mutants(source: bytes) -> list[Mutant]:
    """Every bug that can be planted in the file, in source order."""
    line_starts = [0]
    for line in source.splitlines(keepends=True):
        line_starts.append(line_starts[-1] + len(line))
    tree = ast.parse(source)
    names = {node.id for node in ast.walk(tree) if isinstance(node, ast.Name)}
    found = []
    for node in _nodes(tree):
        for old, new, description in chain(_variants(node), _ml_variants(node, names)):
            # ast counts columns in UTF-8 bytes, which is why the source is handled as bytes.
            start = line_starts[old.lineno - 1] + old.col_offset  # type: ignore[attr-defined]
            end = line_starts[old.end_lineno - 1] + old.end_col_offset  # type: ignore[attr-defined]
            text = ast.unparse(ast.fix_missing_locations(new))
            if text == ast.unparse(old):
                continue  # the same code is not a bug
            replacement = text if isinstance(old, ast.stmt) else f"({text})"
            mutant = Mutant(
                start,
                end,
                replacement.encode(),
                old.lineno,  # type: ignore[attr-defined]
                description,
                description.startswith(ML),
            )
            if _is_valid(apply(source, mutant)):
                found.append(mutant)
    return sorted(found, key=lambda mutant: (mutant.start, mutant.end))


def _spread(mutants: Sequence[Mutant], count: int) -> list[Mutant]:
    """`count` bugs spread evenly over the file, so one dense block doesn't take them all."""
    if len(mutants) <= count:
        return list(mutants)
    return [mutants[index * len(mutants) // count] for index in range(count)]


def pick(mutants: Sequence[Mutant], count: int) -> list[Mutant]:
    """`count` bugs in source order. ML bugs are rarer and matter more, so they get up to half the places."""
    ml = [mutant for mutant in mutants if mutant.ml]
    general = [mutant for mutant in mutants if not mutant.ml]
    chosen = _spread(ml, max(count // 2, count - len(general)))
    chosen += _spread(general, count - len(chosen))
    return sorted(chosen, key=lambda mutant: (mutant.start, mutant.end))
