"""The `nightcrew` command."""

import argparse
import json
import os
import platform
import signal
import subprocess
import sys
from collections.abc import Sequence
from dataclasses import asdict
from pathlib import Path

from nightcrew.crew import Crew, Options, status
from nightcrew.errors import AlreadyRunning, SetupError
from nightcrew.evaluate import CannotScore, evaluate, format_result
from nightcrew.model import DEFAULT_MODEL, PRICES, Gemini, http_send
from nightcrew.repo import git, only_crew, open_target
from nightcrew.report import mac_voice
from nightcrew.store import Night, Store
from nightcrew.tester import Ask
from nightcrew.timeline import redact

FAILED, BAD_SETUP, ALREADY_RUNNING = 1, 2, 3


def _count(text: str) -> int:
    value = int(text)
    if value < 1:
        raise argparse.ArgumentTypeError("must be 1 or more")
    return value


def _positive(text: str) -> float:
    value = float(text)
    if not 0 < value < float("inf"):
        raise argparse.ArgumentTypeError("must be more than 0")
    return value


def _price(text: str) -> tuple[float, float]:
    into, out = text.split(",")
    return _positive(into), _positive(out)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="nightcrew", description="AI agents that write tests for Python and ML code overnight"
    )
    commands = parser.add_subparsers(required=True)

    night = commands.add_parser("run", help="work on a repo until the files, hours or budget run out; run again to resume")
    night.set_defaults(command=_run)
    night.add_argument("repo", help="https:// address, or a folder with a .git; the crew works in its own clone")
    night.add_argument("--hours", type=_positive, default=6)
    night.add_argument(
        "--budget", type=_positive, default=5, help="most to spend on the model in one night, in USD (default: 5)"
    )
    night.add_argument("--max-files", type=_count, default=40)
    night.add_argument("--mutants", type=_count, default=20, help="bugs to plant per file (default: 20)")
    night.add_argument(
        "--with",
        dest="packages",
        nargs="+",
        default=[],
        metavar="PACKAGE",
        help="extra packages the repo's tests need, such as torch",
    )
    night.add_argument("--python", help="use this Python, with everything installed, instead of making an environment")
    night.add_argument("--model", default=DEFAULT_MODEL, help=f"a Gemini model (default: {DEFAULT_MODEL})")
    night.add_argument(
        "--price", type=_price, metavar="IN,OUT", help="USD per million tokens, for a model the crew has no price for"
    )
    night.add_argument("--targets", type=Path, default=Path("targets"), help="where the clones are kept (default: targets)")
    night.add_argument("--runs", type=Path, default=Path("runs"), help="where reports are written (default: runs)")
    night.add_argument("--status", action="store_true", help="only say what an interrupted night has finished")

    score = commands.add_parser("eval", help="score tests against one source file, with no AI model")
    score.set_defaults(command=_eval)
    score.add_argument("--target", type=Path, default=Path(), help="the repo (default: this folder)")
    score.add_argument("--file", required=True, help="source file, relative to the repo")
    score.add_argument("--tests", required=True, nargs="+", help="test files, relative to the repo")
    score.add_argument("--python", help="the repo's Python (default: its .venv, or this one)")
    score.add_argument("--mutants", type=_count, default=20, help="bugs to plant (default: 20)")
    score.add_argument("--json", action="store_true")
    return parser


def load_key() -> str:
    """GEMINI_API_KEY from the environment, or from .env here or one folder up."""
    for path in (Path(".env"), Path("../.env")):
        if "GEMINI_API_KEY" in os.environ or not path.exists():
            continue
        for line in path.read_text(encoding="utf8").splitlines():
            name, _, value = line.strip().removeprefix("export ").partition("=")
            if name.strip() == "GEMINI_API_KEY":
                os.environ["GEMINI_API_KEY"] = value.strip().strip("\"'")
    if key := os.environ.get("GEMINI_API_KEY"):
        return key
    raise SetupError("no GEMINI_API_KEY: set it, or put it in .env")


def _stop(number: int, _frame: object) -> None:
    raise SystemExit(128 + number)


def _run(args: argparse.Namespace) -> int:
    price = args.price or PRICES.get(args.model)
    if not price:
        raise SetupError(f"no price for {args.model}, so the budget can't be kept: add --price IN,OUT")
    send = http_send(load_key())
    # A stop request unwinds properly, so test processes are ended and planted bugs removed. A closed terminal is ignored.
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    if platform.system() == "Darwin":
        subprocess.Popen(["caffeinate", "-i", "-w", str(os.getpid())])
    with only_crew(args.targets):
        target = open_target(args.repo, args.targets, args.packages, args.python)
        store = Store(target.state_dir / "state.db")
        if args.status:
            print(status(store))
            return 0

        def make_ask(night: Night, item: int) -> Ask:
            return Gemini(
                args.model,
                price,
                send,
                lambda: store.spent(night),
                lambda usd: store.add_spend(night, item, usd),
                args.budget,
            ).ask

        crew = Crew(target, store, make_ask, Options(args.hours, args.max_files, args.mutants), args.runs)
        report = crew.run(git(target.path, "rev-parse", "origin/HEAD"), mac_voice)
    print(f"report: {report}")
    return 0


def _eval(args: argparse.Namespace) -> int:
    target = args.target.resolve()
    path = (target / args.file).resolve()
    if not path.is_file() or not path.is_relative_to(target):
        raise SetupError(f"no such file in {target}: {args.file}")
    venv = target / ".venv/bin/python"
    python = args.python or (str(venv) if venv.exists() else sys.executable)
    try:
        result = evaluate(target, args.file, args.tests, python, args.mutants)
    except (CannotScore, SyntaxError) as error:
        print(f"cannot score {args.file}: {error}", file=sys.stderr)
        return FAILED
    print(json.dumps(asdict(result), indent=2) if args.json else format_result(result))
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        return int(args.command(args))
    except (SetupError, AlreadyRunning) as error:
        print(redact(str(error)), file=sys.stderr)
        return ALREADY_RUNNING if isinstance(error, AlreadyRunning) else BAD_SETUP


if __name__ == "__main__":
    sys.exit(main())
