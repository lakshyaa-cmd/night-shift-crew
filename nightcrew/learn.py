"""Shows the Tester which planted bugs its tests missed, and adds its new tests only if they catch more.

The file's bugs are split in two. The Tester sees misses from the practice half only, and the score comes
from the hidden half, so a better score means better tests and not a memorised answer.
"""

import ast
import json
import re
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, replace
from pathlib import Path

from nightcrew.mutants import Mutant, find_mutants, pick
from nightcrew.repo import Target
from nightcrew.runner import run_command, run_tests
from nightcrew.saboteur import SabotageReport, sabotage
from nightcrew.tester import (
    MAX_SOURCE,
    RULES,
    RUNS,
    TESTS_TIMEOUT,
    Ask,
    TesterReport,
    extract_code,
    repair_prompt,
    suspected_bugs,
)

MIN_BUGS = 12
"""Files with fewer bugs are not split: half of them would say too little."""
MAX_LESSONS = 3
MAX_PART = 80
"""A class with more lines than this is taught one method at a time."""
FIND_TIMEOUT = 60.0
FIND_MISSING = """
import importlib.util, json, sys
print(json.dumps([name for name in sys.argv[1:] if not importlib.util.find_spec(name)]))
"""


@dataclass(frozen=True)
class LearnReport:
    before: SabotageReport
    """The first tests, scored on the hidden bugs."""
    practice_total: int
    practice_before: int
    practice_after: int
    never_run: int
    """Practice bugs missed because no test ran their line. The other misses were run, but nothing checked them."""
    lessons: int
    lessons_kept: int
    tests: TesterReport | None
    """None when no lesson was kept."""


@dataclass(frozen=True)
class Part:
    """A function, a small class, or one method of a big class."""

    name: str
    start: int
    end: int


Function = ast.FunctionDef | ast.AsyncFunctionDef


def _imports(node: ast.AST) -> Iterator[str]:
    """Packages the code needs. Imports inside a `try` are skipped: the code copes without those."""
    for child in ast.iter_child_nodes(node):
        if isinstance(child, ast.Import):
            yield from (alias.name.split(".")[0] for alias in child.names)
        elif isinstance(child, ast.ImportFrom) and child.module and not child.level:
            yield child.module.split(".")[0]
        elif not isinstance(child, ast.Try | Function | ast.ClassDef):
            yield from _imports(child)


def unreachable(source: bytes, target: Target) -> set[int]:
    """Lines no test can run here: functions, and classes whose `__init__`, import a package that isn't installed."""
    needs = {
        (node.lineno, node.end_lineno or node.lineno): {
            name
            for function in (node.body if isinstance(node, ast.ClassDef) else [node])
            if isinstance(function, Function) and (function is node or function.name == "__init__")
            for name in _imports(function)
        }
        for node in ast.walk(ast.parse(source))
        if isinstance(node, Function | ast.ClassDef)
    }
    names = sorted(set().union(*needs.values()))
    if not names:
        return set()
    code, output = run_command([target.python, "-c", FIND_MISSING, *names], target.path, FIND_TIMEOUT)
    if code != 0:
        raise RuntimeError(f"could not check which packages are installed: {output.strip()[-300:]}")
    missing = set(json.loads(output.strip().splitlines()[-1]))
    return {line for (start, end), used in needs.items() if used & missing for line in range(start, end + 1)}


def split(mutants: Sequence[Mutant]) -> tuple[list[Mutant], list[Mutant]]:
    """(practice, hidden). Bugs on one line stay together, and lines with ML bugs are shared out evenly."""
    if len(mutants) < MIN_BUGS:
        return [], list(mutants)
    ml = sorted({mutant.line for mutant in mutants if mutant.ml})
    general = sorted({mutant.line for mutant in mutants} - set(ml))
    practice = {*ml[1::2], *general[1::2]}
    return [m for m in mutants if m.line in practice], [m for m in mutants if m.line not in practice]


def reachable_bugs(source: bytes, target: Target) -> tuple[list[Mutant], int]:
    """The bugs tests could catch here, and how many were left out."""
    every, skip = find_mutants(source), unreachable(source, target)
    kept = [mutant for mutant in every if mutant.line not in skip]
    return kept, len(every) - len(kept)


def _ranges(lines: Sequence[int]) -> str:
    """[1, 2, 3, 7] is "1-3, 7"."""
    spans: list[tuple[int, int]] = []
    for line in lines:
        spans = [*spans[:-1], (spans[-1][0], line)] if spans and spans[-1][1] == line - 1 else [*spans, (line, line)]
    return ", ".join(str(first) if first == last else f"{first}-{last}" for first, last in spans)


def _parts(source: bytes) -> list[Part]:
    found = []
    for node in ast.parse(source).body:
        if not isinstance(node, Function | ast.ClassDef):
            continue
        whole = Part(node.name, node.lineno, node.end_lineno or node.lineno)
        if isinstance(node, ast.ClassDef) and whole.end - whole.start >= MAX_PART:
            found += [
                Part(f"{node.name}.{method.name}", method.lineno, method.end_lineno or method.lineno)
                for method in node.body
                if isinstance(method, Function)
            ]
        else:
            found.append(whole)
    return found


def _names(code: str) -> set[str]:
    try:
        body = ast.parse(code).body
    except SyntaxError:  # pytest reports it, and the model gets one chance to repair it
        return set()
    return {node.name for node in body if isinstance(node, Function | ast.ClassDef)}


def _renamed(code: str, extra: str) -> str:
    """`extra` with new names for anything `code` already defines, which it would otherwise replace."""
    taken = _names(code) | _names(extra)
    for name in sorted(_names(code) & _names(extra)):
        number = next(number for number in range(2, len(taken) + 3) if f"{name}_{number}" not in taken)
        taken = taken | {f"{name}_{number}"}
        extra = re.sub(rf"\b{name}\b", f"{name}_{number}", extra)
    return extra


def add_tests(code: str, extra: str) -> str:
    return f"{code.rstrip()}\n\n\n{_renamed(code, extra).strip()}\n"


def drop_tests(code: str, failing: Sequence[str]) -> str:
    """The code without the tests pytest named, such as `tests.test_x::test_a[1-2]`."""
    names = {test.split("::")[-1].split("[")[0] for test in failing}
    lines = code.splitlines()
    for node in ast.walk(ast.parse(code)):
        if isinstance(node, Function) and node.name in names:
            start = min([node.lineno, *(decorator.lineno for decorator in node.decorator_list)]) - 1
            end = node.end_lineno or node.lineno
            # A class can't be left empty, so a dropped method becomes `pass`.
            rest = [f"{' ' * node.col_offset}pass"] if node.col_offset else [""]
            lines = [*lines[:start], *rest, *[""] * (end - start - 1), *lines[end:]]
    return re.sub(r"\n{4,}", "\n\n\n", "\n".join(lines)).strip() + "\n"


def _prompt(file: str, source: str, code: str, part: Part, missed: Sequence[Mutant], missing: Sequence[int]) -> str:
    lines = source.splitlines()
    bugs = "\n".join(
        f"- line {bug.line}: `{lines[bug.line - 1].strip()}` with {bug.description} "
        f"({'your tests never run this line' if bug.line in missing else 'your tests run this line but check too little'})"
        for bug in missed
    )
    never = _ranges([line for line in missing if part.start <= line <= part.end])
    return f"""Your tests for {file} pass, but they are weak on `{part.name}`: small bugs planted in it went unnoticed.
Write more tests for `{part.name}` only. They are added to the end of your current test file, so return just the new tests, with any imports they need. Don't repeat the tests you have.
- Other bugs of the same kinds are planted elsewhere in `{part.name}`, so test all of it, not just these lines.
- First reach the lines your tests never run, with the arguments and types that lead there. Then check exact results at the edges: both sides of each comparison, empty and single inputs, every branch.
- Write several small tests, one behaviour each. A test that fails is thrown away, so don't risk one big test.
- Test what the code does. Never read its source text, and never write a test about a planted bug.
{RULES}

Bugs your tests missed:
{bugs}

Lines your tests never run: {never or "none"}

The code to test, `{part.name}`, from line {part.start}:
```python
{chr(10).join(lines[part.start - 1 : part.end])}
```

The whole of {file}:
```python
{source[:MAX_SOURCE]}
```

Your current tests:
```python
{code}```"""  # noqa: E501


def _settle(target: Target, test_file: str, code: str, extra: str, ask: Ask) -> str | None:
    """The tests with `extra` added, once all pass three runs in a row. Failing new tests get one repair, then go."""
    repaired = False
    while True:
        extra = _renamed(code, extra)
        both = add_tests(code, extra)
        Path(target.path, test_file).write_text(both, encoding="utf8")
        runs = [run_tests(target.path, [test_file], target.python, timeout=TESTS_TIMEOUT) for _ in range(RUNS)]
        broken = next((run for run in runs if not run.ran), None)
        failing = {test: message for run in runs for test, message in run.failed.items()}
        if not broken and not failing:
            return both
        if not repaired:
            problems = [broken.problem] if broken else list(failing.values())
            repaired, extra = True, extract_code(ask(repair_prompt(extra, problems, [])))
            continue
        if broken:
            return None
        left = drop_tests(extra, list(failing))
        if left == extra:  # the new code broke a test that was there before
            return None
        extra = left


def learn(target: Target, file: str, first: TesterReport, ask: Ask, count: int, timeout: float) -> LearnReport | None:
    """A few lessons, each on one part of the file. None when there are too few bugs to split. Kept tests are on disk."""
    path, test_path = target.path / file, target.path / first.test_file
    original = path.read_bytes()
    source = original.decode("utf8", errors="replace")
    practice, hidden = split(reachable_bugs(original, target)[0])
    if not practice:
        return None

    def survivors(mutants: Sequence[Mutant]) -> list[Mutant]:
        report = sabotage(target.path, file, [first.test_file], target.python, mutants, timeout)
        return [bug for bug, result in zip(mutants, report.mutants, strict=True) if result.outcome == "survived"]

    before = sabotage(target.path, file, [first.test_file], target.python, pick(hidden, count), timeout)
    drill = pick(practice, count * 2)  # practice bugs are spread over several lessons, so each needs enough
    missed = first_missed = survivors(drill)
    # shortcut: coverage names only the first line of a long statement, map lines to statements if this undercounts
    missing = run_tests(target.path, [first.test_file], target.python, cover=file, timeout=TESTS_TIMEOUT).missing_lines
    code = test_path.read_text(encoding="utf8")
    found = [(part, [bug for bug in missed if part.start <= bug.line <= part.end]) for part in _parts(original)]
    lessons = sorted((entry for entry in found if entry[1]), key=lambda entry: -len(entry[1]))[:MAX_LESSONS]
    kept = 0
    for part, bugs in lessons:
        try:
            answer = extract_code(ask(_prompt(file, source, code, part, bugs, missing)))
            better = _settle(target, first.test_file, code, answer, ask)
        except RuntimeError as error:  # the tests so far are still good
            print(f"learn: {file}: the lesson on {part.name} failed: {error}", flush=True)
            better = None
        still = survivors(bugs) if better else bugs
        if better and len(still) < len(bugs):
            code, kept = better, kept + 1
            missed = [bug for bug in missed if bug not in bugs or bug in still]
        test_path.write_text(code, encoding="utf8")
    tests = None
    if kept:
        run = run_tests(target.path, [first.test_file], target.python, cover=file, timeout=TESTS_TIMEOUT)
        if not run.passed or run.failed or run.line_coverage is None:
            raise RuntimeError("the improved tests stopped passing")
        tests = replace(first, cases=run.passed, suspected_bugs=suspected_bugs(code), line_coverage=run.line_coverage)
    return LearnReport(
        before,
        len(drill),
        len(drill) - len(first_missed),
        len(drill) - len(missed),
        sum(bug.line in missing for bug in first_missed),
        len(lessons),
        kept,
        tests,
    )
