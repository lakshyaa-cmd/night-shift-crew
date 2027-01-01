"""Shows the Tester which planted bugs its tests missed, and adds its new tests only if they catch more.

The file's bugs are split in two. The Tester sees misses from the practice half only, and the score comes
from the hidden half, so a better score means better tests and not a memorised answer.
"""

import ast
import builtins
import json
import re
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, replace
from pathlib import Path

from nightcrew.copied import copied_math
from nightcrew.example import example_prompt
from nightcrew.mutants import Mutant, find_mutants, pick
from nightcrew.repo import Target, module_name
from nightcrew.runner import run_command, run_tests
from nightcrew.saboteur import SabotageReport, sabotage
from nightcrew.tester import (
    MAX_FAILURES,
    MAX_SOURCE,
    RULES,
    RUNS,
    TESTS_TIMEOUT,
    Ask,
    TesterReport,
    drop_tests,
    extract_code,
    repair_prompt,
    suspected_bugs,
)

MIN_BUGS = 12
"""Files with fewer bugs are not split: half of them would say too little."""
MAX_LESSONS = 3
MAX_TRIES = 2
"""Tries per lesson. The second is told what went wrong in the first, and covers only the bugs still missed."""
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


def _sources(source: str, module: str) -> dict[str, str]:
    """How a test can import each name the file defines or imports at its top level."""
    found: dict[str, str] = {}
    for node in ast.parse(source).body:
        if isinstance(node, Function | ast.ClassDef):
            found[node.name] = f"from {module} import {node.name}"
        elif isinstance(node, ast.Import | ast.ImportFrom):
            for alias in node.names:
                name = alias.asname or alias.name.split(".")[0]
                relative = isinstance(node, ast.ImportFrom) and node.level
                one = ast.Import([alias]) if isinstance(node, ast.Import) else ast.ImportFrom(node.module, [alias], 0)
                found[name] = f"from {module} import {name}" if relative else ast.unparse(one)
    return found


def add_imports(extra: str, code: str, source: str, module: str) -> str:
    """`extra` with imports for names it uses but nothing defines, when the file under test has them."""
    try:
        nodes = [*ast.walk(ast.parse(extra)), *ast.parse(code).body]
    except SyntaxError:  # pytest reports it, and the model gets one chance to repair it
        return extra
    known = set(dir(builtins))
    for node in nodes:
        if isinstance(node, Function | ast.ClassDef):
            known.add(node.name)
        elif isinstance(node, ast.Import | ast.ImportFrom):
            known |= {alias.asname or alias.name.split(".")[0] for alias in node.names}
        elif isinstance(node, ast.arg):
            known.add(node.arg)
        elif isinstance(node, ast.Assign):
            known |= {child.id for target in node.targets for child in ast.walk(target) if isinstance(child, ast.Name)}
    used = {node.id for node in nodes if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load)}
    stored = {node.id for node in nodes if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store)}
    have = _sources(source, module)
    lines = [have[name] for name in sorted(used - stored - known) if name in have]
    return "\n".join([*lines, "", "", extra]) if lines else extra


def _prompt(
    file: str,
    module: str,
    source: str,
    code: str,
    part: Part,
    missed: Sequence[Mutant],
    missing: Sequence[int],
    feedback: str,
    example: str,
) -> str:
    lines = source.splitlines()
    bugs = "\n".join(
        f"- line {bug.line}: `{lines[bug.line - 1].strip()}` with {bug.description} "
        f"({'your tests never run this line' if bug.line in missing else 'your tests run this line but check too little'})"
        for bug in missed
    )
    never = _ranges([line for line in missing if part.start <= line <= part.end])
    return f"""Your tests for {file} pass, but they are weak on `{part.name}`: small bugs planted in it went unnoticed.
Write more tests for `{part.name}` only. They are added to the end of your current test file, so return just the new tests, with every import they use, even ones {file} has. Import the module under test as `{module}`. Don't repeat the tests you have.
- Other bugs of the same kinds are planted elsewhere in `{part.name}`, so test all of it, not just these lines.
- First reach the lines your tests never run, with the arguments and types that lead there. Then check exact results at the edges: both sides of each comparison, empty and single inputs, every branch.
- Write several small tests, one behaviour each. A test that fails is thrown away, so don't risk one big test.
- Test what the code does. Never read its source text, and never write a test about a planted bug.
{RULES}

Bugs your tests missed:
{bugs}

Lines your tests never run: {never or "none"}
{feedback}
The code to test, `{part.name}`, from line {part.start}:
```python
{chr(10).join(lines[part.start - 1 : part.end])}
```

The whole of {file}:
```python
{source[:MAX_SOURCE]}
```{example}

Your current tests:
```python
{code}```"""  # noqa: E501


@dataclass(frozen=True)
class Settled:
    code: str | None
    """The whole test file with the new tests added, or None when they can't be used."""
    extra: str
    """The new tests, as last run."""
    problems: tuple[str, ...]
    """Why the new tests, or some of them, were thrown away."""


def _settle(target: Target, file: str, test_file: str, code: str, extra: str, ask: Ask) -> Settled:
    """Adds `extra` to the tests, once all pass three runs in a row. Failing new tests get one repair, then go."""
    source, module = (target.path / file).read_text(encoding="utf8", errors="replace"), module_name(target.path, file)
    repaired = False
    dropped: tuple[str, ...] = ()
    while True:
        extra = _renamed(code, add_imports(extra, code, source, module))
        both = add_tests(code, extra)
        Path(target.path, test_file).write_text(both, encoding="utf8")
        runs = [run_tests(target.path, [test_file], target.python, timeout=TESTS_TIMEOUT) for _ in range(RUNS)]
        broken = next((run for run in runs if not run.ran), None)
        failing = {test: message for run in runs for test, message in run.failed.items()} | copied_math(extra, source)
        if not broken and not failing:
            return Settled(both, extra, dropped)
        problems = (broken.problem,) if broken else tuple(failing.values())
        if not repaired:
            repaired, extra = True, extract_code(ask(repair_prompt(extra, list(problems), [])))
            continue
        left = extra if broken else drop_tests(extra, list(failing))
        if left == extra:  # they can't run, or they broke a test that was there before
            return Settled(None, extra, problems)
        extra, dropped = left, (*dropped, *problems)


def _feedback(last: Settled, kept: bool) -> str:
    """What the next try is told about this one."""
    thrown = "\n---\n".join(last.problems)[:MAX_FAILURES]
    failed = f"\nThese errors got tests thrown away. Don't repeat the mistake:\n{thrown}\n" if thrown else ""
    if kept:
        return failed
    return f"""
Your last try was rejected because it caught none of the bugs above. Take a different approach: work out an input for which each bug changes the result, and check that result.
```python
{last.extra}```
{failed}"""  # noqa: E501


def learn(target: Target, file: str, first: TesterReport, ask: Ask, count: int, timeout: float) -> LearnReport | None:
    """A few lessons, each on one part of the file. None when there are too few bugs to split. Kept tests are on disk."""
    path, test_path = target.path / file, target.path / first.test_file
    original = path.read_bytes()
    source = original.decode("utf8", errors="replace")
    module, example = module_name(target.path, file), example_prompt(target, file)
    practice, hidden = split(reachable_bugs(original, target)[0])
    if not practice:
        return None

    def survivors(mutants: Sequence[Mutant]) -> list[Mutant]:
        report = sabotage(target.path, file, [first.test_file], target.python, mutants, timeout)
        return [bug for bug, result in zip(mutants, report.mutants, strict=True) if result.outcome == "survived"]

    def never_run() -> tuple[int, ...]:
        # shortcut: coverage names only a long statement's first line, map lines to statements if this undercounts
        return run_tests(target.path, [first.test_file], target.python, cover=file, timeout=TESTS_TIMEOUT).missing_lines

    def teach(part: Part, bugs: list[Mutant], code: str) -> tuple[str, list[Mutant]]:
        """The tests after this lesson, and the bugs they still miss."""
        feedback = ""
        for _ in range(MAX_TRIES):
            try:
                answer = ask(_prompt(file, module, source, code, part, bugs, never_run(), feedback, example))
                new = _settle(target, file, first.test_file, code, extract_code(answer), ask)
            except RuntimeError as error:  # the tests so far are still good
                print(f"learn: {file}: the lesson on {part.name} failed: {error}", flush=True)
                test_path.write_text(code, encoding="utf8")
                break
            still = survivors(bugs) if new.code else bugs
            better = len(still) < len(bugs)
            if new.code and better:
                code, bugs = new.code, still
            test_path.write_text(code, encoding="utf8")
            if not bugs:
                break
            feedback = _feedback(new, better)
        return code, bugs

    before = sabotage(target.path, file, [first.test_file], target.python, pick(hidden, count), timeout)
    drill = pick(practice, count * 2)  # practice bugs are spread over several lessons, so each needs enough
    missed = first_missed = survivors(drill)
    missing = never_run()
    code = test_path.read_text(encoding="utf8")
    found = [(part, [bug for bug in missed if part.start <= bug.line <= part.end]) for part in _parts(original)]
    lessons = kept = 0
    for part, bugs in sorted((entry for entry in found if entry[1]), key=lambda entry: -len(entry[1])):
        if lessons == MAX_LESSONS:
            break
        # An earlier lesson's tests may catch some of these by now, and this lesson must not get the credit.
        left = still = survivors(bugs) if kept else bugs
        if left:
            code, still = teach(part, left, code)
            lessons, kept = lessons + 1, kept + (len(still) < len(left))
        missed = [bug for bug in missed if bug not in bugs or bug in still]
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
        lessons,
        kept,
        tests,
    )
