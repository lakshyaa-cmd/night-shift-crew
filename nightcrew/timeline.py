"""One line per event in the night's timeline.log, with secrets masked."""

import os
import re
from datetime import datetime
from pathlib import Path

from nightcrew.runner import SECRET_NAME

TOKEN_LIKE = re.compile(r"(?:ghp_|gho_|github_pat_|AIza|sk-|hf_)[A-Za-z0-9_-]{8,}|(?<=://)[^\s/?#]+@|(?<=Bearer )\S+")
SHORTEST_SECRET = 8


def redact(text: str) -> str:
    """Masks the values of secret-looking variables, and anything shaped like a token."""
    secrets = [value for name, value in os.environ.items() if SECRET_NAME.search(name) and len(value) >= SHORTEST_SECRET]
    # Longest first, so a secret inside another can't leave the rest of it behind.
    for secret in sorted(secrets, key=len, reverse=True):
        text = text.replace(secret, "[redacted]")
    return TOKEN_LIKE.sub("[redacted]", text)


def log_event(run_dir: Path, agent: str, step: str, file: str = "-", note: str = "-") -> None:
    fields = [datetime.now().astimezone().isoformat(timespec="seconds"), agent, step, file, note]
    line = " | ".join(re.sub(r"[|\r\n]+", " ", redact(field)) for field in fields)
    run_dir.mkdir(parents=True, exist_ok=True)
    with Path(run_dir, "timeline.log").open("a", encoding="utf8") as log:
        log.write(f"{line}\n")
