import io
import urllib.error
from typing import Any

import pytest

from nightcrew.errors import ModelUnavailable, StopNight
from nightcrew.model import OUTPUT_TOKENS, Gemini


def answer(text: str, reason: str = "STOP") -> dict[str, Any]:
    usage = {"promptTokenCount": 1000, "candidatesTokenCount": 1000, "thoughtsTokenCount": 1000}
    parts = [{"text": "hmm", "thought": True}, {"text": text}]
    return {"candidates": [{"content": {"parts": parts}, "finishReason": reason}], "usageMetadata": usage}


def http_error(code: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError("u", code, "m", None, io.BytesIO(b"why"))  # type: ignore[arg-type]


class Fake:
    def __init__(self, *replies: dict[str, Any] | Exception, budget: float = 1.0) -> None:
        self.replies, self.bodies, self.charges, self.waits = list(replies), [], [], []  # type: ignore[var-annotated]
        self.ask = Gemini(
            "m", (0.3, 2.5), self.send, lambda: sum(self.charges), self.charges.append, budget, self.waits.append
        ).ask

    def send(self, url: str, body: dict[str, Any]) -> dict[str, Any]:
        self.bodies.append(body)
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply


def test_returns_the_text_and_charges_for_thinking_too() -> None:
    fake = Fake(answer("hi"))
    assert fake.ask("p") == "hi"
    assert fake.charges == [pytest.approx(0.0003 + 0.005)]


def test_a_cut_off_answer_gets_one_more_try_with_twice_the_room() -> None:
    fake = Fake(answer("ha", "MAX_TOKENS"), answer("whole"))
    assert fake.ask("p") == "whole"
    assert [body["generationConfig"]["maxOutputTokens"] for body in fake.bodies] == [OUTPUT_TOKENS, OUTPUT_TOKENS * 2]


def test_never_makes_a_call_that_could_break_the_budget() -> None:
    fake = Fake(answer("hi"), budget=0.04)
    with pytest.raises(StopNight, match="budget"):
        fake.ask("p")
    assert fake.bodies == []


def test_waits_out_a_busy_model_but_not_a_bad_key() -> None:
    busy = Fake(http_error(503), http_error(429), urllib.error.URLError("offline"), answer("hi"))
    assert busy.ask("p") == "hi"
    assert busy.waits == [10, 30, 60]
    for replies in ([http_error(401)], [http_error(429) for _ in range(5)]):
        with pytest.raises(ModelUnavailable, match="why"):
            Fake(*replies).ask("p")


def test_a_blocked_answer_fails_only_this_file() -> None:
    with pytest.raises(RuntimeError, match="SAFETY"):
        Fake(answer("", "SAFETY")).ask("p")
