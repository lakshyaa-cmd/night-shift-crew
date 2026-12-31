"""The night: Scout, Tester (who learns from its misses), Saboteur, Bug Time Machine and Reporter, file by file."""

import json
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass, fields
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from nightcrew.errors import ModelUnavailable, SetupError, StopNight
from nightcrew.learn import learn, reachable_bugs, split
from nightcrew.mutants import pick
from nightcrew.repo import Target, commit_test, is_source, module_name, prepare
from nightcrew.report import ItemResult, Speak, write_report
from nightcrew.runner import measure_repo, run_command, run_tests
from nightcrew.saboteur import sabotage
from nightcrew.store import Night, StageRow, Store
from nightcrew.tester import Ask, TesterReport, write_tests
from nightcrew.time_machine import replay
from nightcrew.timeline import log_event, redact

STAGES = ("scout", "test", "learn", "sabotage", "time machine")
MAX_ATTEMPTS = 3
MIN_MUTANT_TIMEOUT = 10.0
IMPORT_TIMEOUT = 120.0

Output = dict[str, Any]
MakeAsk = Callable[[Night, int], Ask]


@dataclass(frozen=True)
class Options:
    hours: float = 6
    max_files: int = 40
    mutants: int = 20


class Crew:
    def __init__(self, target: Target, store: Store, make_ask: MakeAsk, options: Options, runs: Path) -> None:
        self._target, self._store, self._make_ask, self._options, self._runs = target, store, make_ask, options, runs

    def _run_dir(self, night: Night) -> Path:
        return self._runs / f"{night.started:%Y-%m-%d-%H%M%S}-{self._target.name}"

    def _log(self, night: Night, agent: str, step: str, file: str = "-", note: str = "-") -> None:
        log_event(self._run_dir(night), agent, step, file, note)
        print(redact(f"{agent}: {f'{file}: ' if file != '-' else ''}{note}"), flush=True)

    def _past_hours(self, night: Night) -> bool:
        return datetime.now().astimezone() - night.started >= timedelta(hours=self._options.hours)

    def _coverage(self, base: str) -> dict[str, dict[str, float]]:
        """Coverage from the repo's own tests, measured once per commit."""
        saved = self._target.state_dir / f"coverage-{base[:12]}.json"
        if not saved.exists():
            print("running the repo's own tests to find weak files", flush=True)
            saved.write_text(json.dumps(measure_repo(self._target.path, self._target.python)))
        found: dict[str, dict[str, float]] = json.loads(saved.read_text())
        return found

    # The stages. Each takes the outputs of the ones before it and returns its own.

    def _scout(self, base: str) -> Output | None:
        """The file with the most untested lines that no night has tried."""
        tried = self._store.tried_files()
        weak = [
            (file, lines)
            for file, lines in self._coverage(base).items()
            if is_source(file) and lines["missing_lines"] and file not in tried
        ]
        weak.sort(key=lambda entry: (-entry[1]["missing_lines"], entry[1]["percent_covered"], entry[0]))
        # A file for an optional package that isn't installed can't be tested, so don't pay the model to try.
        found = next(((file, lines) for file, lines in weak if self._imports(file)), None)
        if not found:
            return None
        file, lines = found
        coverage = round(lines["percent_covered"], 2)
        return {
            "file": file,
            "coverage": coverage,
            "note": f"{coverage}% covered, {lines['missing_lines']:.0f} lines untested",
        }

    def _imports(self, file: str) -> bool:
        command = [self._target.python, "-c", f"import {module_name(self._target.path, file)}"]
        code, _ = run_command(command, self._target.path, IMPORT_TIMEOUT)
        if code != 0:
            print(f"scout: skipping {file}: it can't be imported here", flush=True)
        return code == 0

    def _test(self, file: str, ask: Ask) -> Output:
        report = write_tests(self._target, file, ask)
        sha = commit_test(self._target, report.test_file, f"test: night shift tests for {file}")
        note = f"kept {report.cases} tests, {report.line_coverage}% of lines covered, {report.repairs} repairs"
        return {**asdict(report), "sha": sha, "note": note}

    def _timeout(self, test_file: str) -> float:
        """How long the tests may take with a bug planted: five times a normal run."""
        started = time.monotonic()
        run_tests(self._target.path, [test_file], self._target.python)
        return max(MIN_MUTANT_TIMEOUT, (time.monotonic() - started) * 5)

    def _learn(self, file: str, tested: Output, ask: Ask) -> Output:
        first = _saved_tests(tested)
        report = learn(self._target, file, first, ask, self._options.mutants, self._timeout(first.test_file))
        if not report:
            return {"note": "too few bugs in this file to learn from"}
        sha = commit_test(self._target, first.test_file, f"test: catch more bugs in {file}") if report.tests else None
        return {
            **asdict(report),
            "ml_before": report.before.ml_caught,
            "sha": sha,
            "note": f"kept {report.lessons_kept} of {report.lessons} lessons, {report.practice_before} then "
            f"{report.practice_after} of {report.practice_total} practice bugs",
        }

    def _sabotage(self, file: str, test_file: str) -> Output:
        reachable, left_out = reachable_bugs((self._target.path / file).read_bytes(), self._target)
        bugs = pick(split(reachable)[1], self._options.mutants)
        report = sabotage(self._target.path, file, [test_file], self._target.python, bugs, self._timeout(test_file))
        return {
            **asdict(report),
            "left_out": left_out,
            "ml_total": report.ml_total,
            "ml_caught": report.ml_caught,
            "note": f"caught {report.caught} of {report.total} planted bugs, "
            f"{report.ml_caught} of {report.ml_total} ML bugs",
        }

    def _time_machine(self, file: str, test_file: str) -> Output:
        bugs = replay(self._target, file, test_file)
        count = {outcome: sum(bug.outcome == outcome for bug in bugs) for outcome in ("caught", "missed", "could not run")}
        return {
            "bugs": [asdict(bug) for bug in bugs],
            "caught": count["caught"],
            "checked": count["caught"] + count["missed"],
            "not_run": count["could not run"],
            "note": ", ".join(f"{number} {outcome}" for outcome, number in count.items()),
        }

    def _work(self, night: Night, item: int, stage: str) -> Output | None:
        if stage == "scout":
            return self._scout(night.base)
        file = (self._store.output(night, item, "scout") or {})["file"]
        if stage == "test":
            return self._test(file, self._make_ask(night, item))
        tested = self._store.output(night, item, "test") or {}
        if stage == "learn":
            return self._learn(file, tested, self._make_ask(night, item))
        test_file = tested["test_file"]
        return self._sabotage(file, test_file) if stage == "sabotage" else self._time_machine(file, test_file)

    # The loop.

    def _stage(self, night: Night, item: int, stage: str) -> Output | None:
        """Runs one stage, with retries. None when it gave up, or when the Scout found nothing left."""
        file = (self._store.output(night, item, "scout") or {}).get("file", "-")
        for attempt in range(self._store.attempts(night, item, stage) + 1, MAX_ATTEMPTS + 1):
            if self._past_hours(night):
                raise StopNight(f"stopped: {self._options.hours:g} hours are up")
            saved = [self._store.output(night, item, name) or {} for name in ("learn", "test")]
            sha = next((output["sha"] for output in saved if output.get("sha")), night.base)
            if stage != "scout":
                branch = f"night-shift/{night.started:%Y%m%d-%H%M%S}-{item}"
                prepare(self._target, branch, sha)
            self._store.begin(night, item, stage, attempt)
            try:
                output = self._work(night, item, stage)
            except StopNight as stop:
                self._store.end(night, item, stage, attempt, "stopped", error=redact(str(stop)))
                raise
            except Exception as error:  # one bad file must not end the night
                self._store.end(night, item, stage, attempt, "failed", error=redact(str(error)))
                self._log(night, stage, "failed", file, f"attempt {attempt}/{MAX_ATTEMPTS}: {error}")
                continue
            self._store.end(night, item, stage, attempt, "done" if output else "nothing left", output)
            if output:
                self._log(night, stage, "done", output.get("file", file), output["note"])
            return output
        return None

    def _item(self, night: Night, item: int) -> bool:
        """False when there are no files left."""
        for stage in STAGES:
            if self._store.output(night, item, stage):
                continue
            if self._stage(night, item, stage) is None:
                return stage != "scout"
        return True

    def _results(self, night: Night) -> list[ItemResult]:
        rows = self._store.rows(night)
        return [
            _result(item, [row for row in rows if row.item == item], self._store.spent(night, item))
            for item in sorted({row.item for row in rows if row.stage == "scout" and row.status == "done"})
        ]

    def _report(self, night: Night, stopped: str | None = None, speak: Speak | None = None) -> Path:
        return write_report(self._run_dir(night), self._target.name, self._results(night), stopped, speak)

    def _finish(self, night: Night, stopped: str | None, speak: Speak | None) -> Path:
        self._log(night, "crew", "end", note=stopped or "finished")
        report = self._report(night, stopped, speak)
        self._store.finish_night(night)
        return report

    def run(self, base: str, speak: Speak | None = None) -> Path:
        """Works until the files, hours or budget run out, then writes the report. Continues an interrupted night."""
        night = self._store.open_night()
        if night and self._past_hours(night):
            self._finish(night, "interrupted, and its hours ran out before the crew was started again", speak)
            night = None
        resumed = night is not None
        if night is None:
            self._coverage(base)  # a repo whose own tests don't run stops here, before a night begins or money is spent
            night = self._store.start_night(base)
        self._log(night, "crew", "resume" if resumed else "start", note=f"commit {night.base[:7]}")
        stopped: str | None = None
        unavailable: ModelUnavailable | None = None
        try:
            for item in range(1, self._options.max_files + 1):
                if not self._item(night, item):
                    break
                self._report(night)
        except StopNight as stop:
            stopped = str(stop)
            unavailable = stop if isinstance(stop, ModelUnavailable) else None
        report = self._finish(night, stopped, speak)
        if unavailable:
            raise SetupError(redact(f"{unavailable}\nreport: {report}")) from unavailable
        return report


def _saved_tests(saved: Output) -> TesterReport:
    """The Tester's saved report. A night saved by an older version may lack the newer fields."""
    return TesterReport(**{field.name: saved[field.name] for field in fields(TesterReport) if field.name in saved})


def _result(item: int, rows: list[StageRow], cost: float) -> ItemResult:
    done = {row.stage: row.output or {} for row in rows if row.status == "done"}
    failed = next((row for row in reversed(rows) if row.stage not in done and row.status in ("failed", "stopped")), None)
    learned, planted, past = done.get("learn", {}), done.get("sabotage", {}), done.get("time machine", {})
    test = learned.get("tests") or done.get("test", {})
    before = learned.get("before") if planted else None
    return ItemResult(
        item=item,
        file=done["scout"]["file"],
        coverage_before=done["scout"]["coverage"],
        coverage_new=test.get("line_coverage"),
        cases=test.get("cases"),
        repairs=done.get("test", {}).get("repairs", 0),
        flaky=len(test.get("flaky", [])),
        suspected_bugs=tuple(test.get("suspected_bugs", [])),
        dropped=tuple(test.get("dropped", [])),
        planted=planted.get("total", 0),
        planted_caught=planted.get("caught", 0),
        ml_planted=planted.get("ml_total", 0),
        ml_caught=planted.get("ml_caught", 0),
        past_checked=past.get("checked", 0),
        past_caught=past.get("caught", 0),
        past_not_run=past.get("not_run", 0),
        cost=cost,
        left_out=planted.get("left_out", 0),
        planted_before=before["caught"] if before else None,
        ml_before=learned["ml_before"] if before else None,
        problem=f"{failed.stage}: {failed.error}" if failed else None,
    )


def status(store: Store) -> str:
    """What an interrupted night has finished, and where it will pick up."""
    night = store.open_night()
    if not night:
        return "nothing to resume: the next run starts a new night"
    lines = [f"interrupted night from {night.started:%Y-%m-%d %H:%M}, ${store.spent(night):.2f} spent so far"]
    latest = {(row.item, row.stage): row for row in store.rows(night)}
    lines += [
        f"  file {row.item} | {row.stage} | attempt {row.attempt} | "
        f"{'interrupted, will run again' if row.status == 'running' else row.status}"
        for row in latest.values()
    ]
    return "\n".join(lines)
