"""The morning report: Markdown, a dashboard page, a spoken summary and the raw numbers."""

import json
import platform
import subprocess
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass
from html import escape
from importlib.resources import files
from pathlib import Path, PurePosixPath
from string import Template

VOICE_FILE = "voice-summary.m4a"
TIMELINE_ROWS = 200
SPOKEN_BUGS = 3
SPOKEN_BUG_LENGTH = 220
ICONS = {
    "attention": '<path d="M12 3 2 20h20z"/><path d="M12 10v4"/><path d="M12 17h.01"/>',
    "ok": '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
}

Speak = Callable[[str, Path], None]


@dataclass(frozen=True)
class ItemResult:
    item: int
    file: str
    coverage_before: float
    coverage_new: float | None
    """Line coverage from the new tests alone."""
    cases: int | None
    repairs: int
    flaky: int
    suspected_bugs: tuple[str, ...]
    planted: int
    planted_caught: int
    ml_planted: int
    ml_caught: int
    past_checked: int
    past_caught: int
    past_not_run: int
    cost: float
    problem: str | None
    planted_before: int | None = None
    """Bugs the first tests caught, out of the same ones, before the Tester learned from its misses."""
    ml_before: int | None = None
    left_out: int = 0
    """Possible bugs that were never planted, because their code needs a package that isn't installed."""
    dropped: tuple[str, ...] = ()
    """First tests that still failed after the repairs, each with why."""


@dataclass(frozen=True)
class Totals:
    files: int
    tested: int
    cases: int
    flaky: int
    planted: int
    planted_caught: int
    ml_planted: int
    ml_caught: int
    past_checked: int
    past_caught: int
    past_not_run: int
    cost: float
    planted_before: int
    ml_before: int
    """Files with too few bugs to learn from count the same before and after."""


def _totals(results: Sequence[ItemResult]) -> Totals:
    def total(name: str) -> int:
        return sum(getattr(result, name) or 0 for result in results)

    return Totals(
        len(results),
        sum(result.cases is not None for result in results),
        total("cases"),
        total("flaky"),
        total("planted"),
        total("planted_caught"),
        total("ml_planted"),
        total("ml_caught"),
        total("past_checked"),
        total("past_caught"),
        total("past_not_run"),
        sum(result.cost for result in results),
        sum(r.planted_caught if r.planted_before is None else r.planted_before for r in results),
        sum(r.ml_caught if r.ml_before is None else r.ml_before for r in results),
    )


def _plural(count: int, word: str) -> str:
    return f"{count} {word}{'' if count == 1 else 's'}"


def _score(caught: int, total: int) -> str:
    return f"{caught}/{total} ({caught / total:.0%})" if total else "none planted"


def _cell(caught: int, total: int, not_run: int = 0) -> str:
    """`2/3`, a dash when there was nothing to catch, and replays that could not run kept apart from misses."""
    if not total and not not_run:
        return "–"
    return f"{caught}/{total}" + (f" ({not_run} could not run)" if not_run else "")


def _percent(value: float | None) -> str:
    return "–" if value is None else f"{value}%"


def _one_line(text: str) -> str:
    return " ".join(text.split())


def format_markdown(name: str, results: Sequence[ItemResult], stopped: str | None) -> str:
    totals = _totals(results)
    past = _cell(totals.past_caught, totals.past_checked, totals.past_not_run)
    before = (
        [
            f"- Before learning from its misses: {_score(totals.planted_before, totals.planted)}, "
            f"ML bugs: {_score(totals.ml_before, totals.ml_planted)}"
        ]
        if any(result.planted_before is not None for result in results)
        else []
    )
    left_out = sum(result.left_out for result in results)
    problems = [f"- `{result.file}`: {_one_line(result.problem)}" for result in results if result.problem]
    bugs = [f"- `{result.file}`: {bug}" for result in results for bug in result.suspected_bugs]
    dropped = [f"- `{result.file}`: {_one_line(test)}" for result in results for test in result.dropped]
    per_file = f" (${totals.cost / totals.tested:.2f} per tested file)" if totals.tested else ""
    return "\n".join(
        [
            f"# Night Shift report: {name}",
            "",
            "## What went wrong",
            *([f"- The night {_one_line(stopped)}"] if stopped else []),
            *(problems or ([] if stopped else ["- Nothing."])),
            "",
            "## Needs your attention",
            *(["The model suspects these. Check each one by hand.", "", *bugs] if bugs else ["- No suspected bugs."]),
            *(
                [
                    "",
                    "Dropped for failing or copying the code's math. A failure could be a real bug.",
                    "",
                    *dropped,
                ]
                if dropped
                else []
            ),
            "",
            "## Summary",
            f"- Files with new tests: {totals.tested} of {totals.files}",
            f"- Tests kept (each passed 3 runs in a row): {totals.cases}",
            f"- Planted bugs caught: {_score(totals.planted_caught, totals.planted)}",
            f"- Of those, ML bugs: {_score(totals.ml_caught, totals.ml_planted)}",
            *before,
            *([f"- Possible bugs left out, in code for packages not installed here: {left_out}"] if left_out else []),
            f"- Real past bugs the tests would have caught: {past}",
            f"- Flaky tests sent back for repair: {totals.flaky}",
            f"- Model spend: ${totals.cost:.2f}{per_file}",
            "",
            "## Per file",
            "| File | Coverage before | New tests alone | Tests | Planted bugs | ML bugs | Past bugs | Cost |",
            "|---|---|---|---|---|---|---|---|",
            *(
                f"| `{r.file}` | {_percent(r.coverage_before)} | {_percent(r.coverage_new)} | {r.cases or '–'} "
                f"| {_cell(r.planted_caught, r.planted)} | {_cell(r.ml_caught, r.ml_planted)} "
                f"| {_cell(r.past_caught, r.past_checked, r.past_not_run)} | ${r.cost:.2f} |"
                for r in results
            ),
            "",
        ]
    )


def spoken_summary(results: Sequence[ItemResult]) -> str:
    if not results:
        return "Good morning. The crew didn't finish any files last night, so there is nothing to report."
    totals = _totals(results)
    bugs = [(result.file, bug) for result in results for bug in result.suspected_bugs]
    lines = [
        f"Good morning. Last night the crew worked on {_plural(totals.files, 'file')} "
        f"and kept new tests for {totals.tested} of them."
    ]
    lines += [f"It found {_plural(len(bugs), 'suspected bug')} worth a look." if bugs else "It found no suspected bugs."]
    lines += [f"In {PurePosixPath(file).name}: {bug[:SPOKEN_BUG_LENGTH]}" for file, bug in bugs[:SPOKEN_BUGS]]
    if totals.tested:
        lines.append(f"It kept {_plural(totals.cases, 'test')}, and each one passed three runs in a row.")
    if totals.planted:
        lines.append(f"The tests caught {totals.planted_caught} of {totals.planted} planted bugs.")
    if totals.ml_planted:
        lines.append(f"For bugs typical of machine learning code, that was {totals.ml_caught} of {totals.ml_planted}.")
    if totals.past_checked:
        lines.append(f"They would have caught {totals.past_caught} of {totals.past_checked} real past bugs.")
    if totals.past_not_run:
        lines.append(f"{_plural(totals.past_not_run, 'past bug')} could not be replayed.")
    if stopped := sum(result.problem is not None for result in results):
        lines.append(f"{_plural(stopped, 'file')} stopped early. The report says why.")
    return " ".join([*lines, f"The night cost {totals.cost:.2f} dollars in model spend."])


def _panel(items: Sequence[str], empty: str) -> str:
    kind = "attention" if items else "ok"
    icon = (
        f'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" '
        f'stroke-linejoin="round" aria-hidden="true">{ICONS[kind]}</svg>'
    )
    body = (
        f'<ul class="list">{"".join(f"<li>{item}</li>" for item in items)}</ul>' if items else f"<div>{escape(empty)}</div>"
    )
    return f'<div class="panel status {kind}">{icon}{body}</div>'


def _tile(label: str, value: str, note: str = "") -> str:
    return (
        f'<div class="tile"><div class="label">{escape(label)}</div><div class="value">{escape(value)}</div>'
        f'<div class="note">{escape(note)}</div></div>'
    )


def _row(result: ItemResult) -> str:
    fill = f'<span class="fill" style="width:{result.coverage_new:.0f}%"></span>' if result.coverage_new is not None else ""
    new = f"{result.coverage_new}% from new tests, " if result.coverage_new is not None else ""
    numbers = [
        str(result.cases or "–"),
        _cell(result.planted_caught, result.planted),
        _cell(result.ml_caught, result.ml_planted),
        _cell(result.past_caught, result.past_checked, result.past_not_run),
        f"${result.cost:.2f}",
    ]
    return (
        f'<tr><td><code>{escape(result.file)}</code></td><td class="wide"><span class="track" aria-hidden="true">{fill}'
        f'<span class="tick" style="left:{result.coverage_before:.0f}%"></span></span>'
        f'<span class="cov">{new}{result.coverage_before}% before</span></td>'
        + "".join(f'<td class="num">{number}</td>' for number in numbers)
        + "</tr>"
    )


def _event(line: str) -> str:
    moment, agent, step, file, note = (line.split(" | ", 4) + [""] * 4)[:5]
    cells = [moment[11:19], agent, step, "" if file == "-" else file, note]
    return "<tr>" + "".join(f"<td>{escape(cell)}</td>" for cell in cells) + "</tr>"


def _headline(files_done: int, bugs: int, problems: int, dropped: int) -> str:
    if not files_done:
        return "No files finished last night"
    if bugs:
        return f"{_plural(bugs, 'suspected bug')} {'needs' if bugs == 1 else 'need'} a look"
    if problems:
        return f"{_plural(problems, 'problem')}, no suspected bugs"
    return f"{_plural(dropped, 'dropped test')} to check" if dropped else "A quiet night: nothing needs you"


def format_dashboard(
    title: str, results: Sequence[ItemResult], stopped: str | None, timeline: Sequence[str], spoken: str, voice: bool
) -> str:
    """One self-contained page. Everything from the night is escaped: file names and model text are not trusted."""
    totals = _totals(results)
    bugs = [f"<code>{escape(result.file)}</code><br>{escape(bug)}" for result in results for bug in result.suspected_bugs]
    dropped = [f"<code>{escape(r.file)}</code><br>Dropped {escape(test)}" for r in results for test in r.dropped]
    problems = [f"The night {escape(stopped)}"] if stopped else []
    problems += [
        f'<code>{escape(r.file)}</code><br><span class="muted">{escape(r.problem)}</span>' for r in results if r.problem
    ]
    planted = f"{totals.planted_caught / totals.planted:.0%}" if totals.planted else "–"
    tiles = [
        _tile("Files with new tests", f"{totals.tested} of {totals.files}"),
        _tile("Tests kept", str(totals.cases), "each passed 3 runs in a row"),
        _tile("Planted bugs caught", planted, f"{totals.planted_caught} of {totals.planted}"),
        _tile("ML bugs caught", f"{totals.ml_caught} of {totals.ml_planted}" if totals.ml_planted else "–"),
        _tile(
            "Real past bugs caught",
            f"{totals.past_caught} of {totals.past_checked}" if totals.past_checked else "–",
            f"{totals.past_not_run} could not run" if totals.past_not_run else "",
        ),
        _tile("Model spend", f"${totals.cost:.2f}"),
    ]
    shown = f", last {TIMELINE_ROWS} shown" if len(timeline) > TIMELINE_ROWS else ""
    return Template(files("nightcrew").joinpath("dashboard.html").read_text(encoding="utf8")).substitute(
        title=escape(title),
        headline=escape(_headline(len(results), len(bugs), len(problems), len(dropped))),
        audio=f'<audio controls preload="none" src="{VOICE_FILE}" aria-label="Spoken summary"></audio>' if voice else "",
        tiles="\n".join(tiles),
        bugs=_panel(bugs + dropped, "No suspected bugs."),
        problems=_panel(problems, "Nothing."),
        rows="".join(map(_row, results)) or '<tr><td colspan="7" class="muted">No files yet.</td></tr>',
        timeline_note=f"{_plural(len(timeline), 'event')}{shown}",
        timeline="".join(map(_event, timeline[-TIMELINE_ROWS:])),
        # "<" is escaped so no text from the night can close the script tag.
        spoken=json.dumps(spoken).replace("<", "\\u003c"),
    )


def mac_voice(text: str, path: Path) -> None:
    """Records the summary with the Mac's own voice: free and offline. Does nothing on other systems."""
    if platform.system() == "Darwin":
        subprocess.run(
            ["say", "-o", str(path), "--file-format=m4af", "--data-format=aac"],
            input=text,
            text=True,
            capture_output=True,
            timeout=120,
            check=True,
        )


def write_report(
    run_dir: Path, name: str, results: Sequence[ItemResult], stopped: str | None = None, speak: Speak | None = None
) -> Path:
    run_dir.mkdir(parents=True, exist_ok=True)
    spoken = spoken_summary(results)
    if speak:
        try:
            speak(spoken, run_dir / VOICE_FILE)
        except (OSError, subprocess.SubprocessError) as error:
            print(f"no voice summary: {error}")
    log = run_dir / "timeline.log"
    timeline = log.read_text(encoding="utf8").splitlines() if log.exists() else []
    voice = (run_dir / VOICE_FILE).exists()
    path = run_dir / "morning-report.md"
    for file, text in [
        (path, format_markdown(name, results, stopped)),
        (run_dir / "spoken-summary.txt", f"{spoken}\n"),
        (run_dir / "results.jsonl", "".join(json.dumps(asdict(result)) + "\n" for result in results)),
        (run_dir / "dashboard.html", format_dashboard(run_dir.name, results, stopped, timeline, spoken, voice)),
    ]:
        file.write_text(text, encoding="utf8")
    return path
