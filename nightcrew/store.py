"""The crew's memory: one SQLite file per target repo. A finished stage is saved at once and never redone."""

import json
import sqlite3
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS nights (id INTEGER PRIMARY KEY, started TEXT NOT NULL, base TEXT NOT NULL, finished TEXT);
CREATE TABLE IF NOT EXISTS stages (
    night INTEGER NOT NULL, item INTEGER NOT NULL, stage TEXT NOT NULL, attempt INTEGER NOT NULL,
    status TEXT NOT NULL, output TEXT, error TEXT, started TEXT NOT NULL, ended TEXT,
    PRIMARY KEY (night, item, stage, attempt));
CREATE TABLE IF NOT EXISTS spend (night INTEGER NOT NULL, item INTEGER NOT NULL, usd REAL NOT NULL, at TEXT NOT NULL);
"""


@dataclass(frozen=True)
class Night:
    id: int
    started: datetime
    base: str


@dataclass(frozen=True)
class StageRow:
    item: int
    stage: str
    attempt: int
    status: str
    output: dict[str, Any] | None
    error: str | None


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


class Store:
    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        # Autocommit: each write is on disk before the crew goes on, so a `kill -9` loses only the running stage.
        self._db = sqlite3.connect(path, isolation_level=None)
        self._db.executescript(SCHEMA)

    def open_night(self) -> Night | None:
        row = self._db.execute("SELECT id, started, base FROM nights WHERE finished IS NULL ORDER BY id DESC").fetchone()
        return Night(row[0], datetime.fromisoformat(row[1]), row[2]) if row else None

    def start_night(self, base: str) -> Night:
        started = _now()
        night = self._db.execute("INSERT INTO nights (started, base) VALUES (?, ?)", (started, base)).lastrowid
        assert night is not None
        return Night(night, datetime.fromisoformat(started), base)

    def finish_night(self, night: Night) -> None:
        self._db.execute("UPDATE nights SET finished = ? WHERE id = ?", (_now(), night.id))

    def begin(self, night: Night, item: int, stage: str, attempt: int) -> None:
        self._db.execute(
            "INSERT INTO stages (night, item, stage, attempt, status, started) VALUES (?, ?, ?, ?, 'running', ?)",
            (night.id, item, stage, attempt, _now()),
        )

    def end(
        self,
        night: Night,
        item: int,
        stage: str,
        attempt: int,
        status: str,
        output: dict[str, Any] | None = None,
        error: str | None = None,
    ) -> None:
        self._db.execute(
            "UPDATE stages SET status = ?, output = ?, error = ?, ended = ? "
            "WHERE night = ? AND item = ? AND stage = ? AND attempt = ?",
            (status, json.dumps(output) if output is not None else None, error, _now(), night.id, item, stage, attempt),
        )

    def rows(self, night: Night) -> list[StageRow]:
        found = self._db.execute(
            "SELECT item, stage, attempt, status, output, error FROM stages WHERE night = ? ORDER BY rowid", (night.id,)
        )
        return [
            StageRow(item, stage, attempt, status, json.loads(output) if output else None, error)
            for item, stage, attempt, status, output, error in found
        ]

    def output(self, night: Night, item: int, stage: str) -> dict[str, Any] | None:
        return next(
            (row.output for row in self.rows(night) if (row.item, row.stage, row.status) == (item, stage, "done")), None
        )

    def attempts(self, night: Night, item: int, stage: str) -> int:
        return max((row.attempt for row in self.rows(night) if (row.item, row.stage) == (item, stage)), default=0)

    def tried_files(self) -> set[str]:
        """Files any night has worked on, except where the night was cut short (no budget, no model)."""
        found = self._db.execute(
            "SELECT output FROM stages AS scout WHERE stage = 'scout' AND status = 'done' AND NOT EXISTS ("
            "SELECT 1 FROM stages WHERE night = scout.night AND item = scout.item AND status = 'stopped')"
        )
        return {json.loads(output)["file"] for (output,) in found}

    def add_spend(self, night: Night, item: int, usd: float) -> None:
        self._db.execute("INSERT INTO spend VALUES (?, ?, ?, ?)", (night.id, item, usd, _now()))

    def spent(self, night: Night, item: int | None = None) -> float:
        query, values = "SELECT COALESCE(SUM(usd), 0) FROM spend WHERE night = ?", [night.id]
        if item is not None:
            query, values = f"{query} AND item = ?", [night.id, item]
        return float(self._db.execute(query, values).fetchone()[0])
