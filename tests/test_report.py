from dataclasses import replace
from pathlib import Path

import pytest

from nightcrew.report import ItemResult, format_dashboard, format_markdown, spoken_summary, write_report
from nightcrew.timeline import log_event

DONE = ItemResult(1, "pkg/loss.py", 40.0, 90.0, 5, 1, 0, ("mean ignores the mask",), 20, 15, 8, 5, 2, 1, 3, 0.05, None)
FAILED = ItemResult(2, "pkg/b.py", 40.0, None, None, 0, 0, (), 0, 0, 0, 0, 0, 0, 0, 0.05, "test: gave up")


def test_report_keeps_missed_and_not_run_apart() -> None:
    text = format_markdown("x", [DONE, FAILED], None)
    assert "- Planted bugs caught: 15/20 (75%)" in text
    assert "- Of those, ML bugs: 5/8 (62%)" in text
    assert "would have caught: 1/2 (3 could not run)" in text
    assert "- `pkg/b.py`: test: gave up" in text
    assert "| `pkg/b.py` | 40.0% | – | – | – | – | – | $0.05 |" in text


def test_dropped_tests_are_shown_because_a_real_bug_could_be_why() -> None:
    result = replace(DONE, suspected_bugs=(), dropped=("test_mean: assert 1 == <b>2</b>",))
    assert "- `pkg/loss.py`: test_mean: assert 1 == <b>2</b>" in format_markdown("x", [result], None)
    page = format_dashboard("t", [result], None, [], "", False)
    assert "Dropped test_mean: assert 1 == &lt;b&gt;2&lt;/b&gt;" in page
    assert "1 dropped test to check" in page and "nothing needs you" not in page


def test_spoken_summary() -> None:
    text = spoken_summary([DONE, FAILED])
    assert (
        "worked on 2 files and kept new tests for 1 of them. It found 1 suspected bug worth a look. In loss.py: mean ignores"
        in text
    )
    assert "nothing to report" in spoken_summary([])


def test_dashboard_escapes_text_from_the_night() -> None:
    evil = "</script><script>alert(1)</script>"
    result = replace(DONE, file=evil, suspected_bugs=(evil,), problem=evil)
    page = format_dashboard(
        "t", [result], evil, [f"2026-12-31T01:02:03+05:30 | {evil} | s | - | n"], spoken_summary([result]), False
    )
    assert "<script>alert" not in page
    assert page.count("</script>") == 2
    assert "<td>01:02:03</td>" in page


def test_a_broken_voice_does_not_lose_the_report(tmp_path: Path) -> None:
    def speak(text: str, path: Path) -> None:
        raise OSError("no say")

    assert write_report(tmp_path, "x", [DONE], speak=speak).exists()


def test_timeline_masks_secrets_and_stays_one_line(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "very-secret-value")
    log_event(tmp_path, "test", "failed", note="key very-secret-value\nghp_abcdefghijkl | https://me:pw@host/x")
    line = (tmp_path / "timeline.log").read_text()
    assert line.endswith("| key [redacted] [redacted]   https://[redacted]host/x\n")
    assert line.count("\n") == 1
