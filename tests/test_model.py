import io
import urllib.error
from typing import Any

import pytest

from nightcrew.errors import ModelUnavailable, StopNight
from nightcrew.model import Gemini


def answer(text: str, reason: str = "STOP") -> dict[str, Any]:
    usage = {"promptTokenCount": 1000, "candidatesTokenCount": 1000, "thoughtsTokenCount": 1000}
    parts = [{"text": "hmm", "thought": True}, {"text": text}]
    return {"candidates": [{"content": {"parts": parts}, "finishReason": reason}], "usageMetadata": usage}


def http_error(code: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError("u", code, "m", None, io.BytesIO(b"why"))  # type: ignore[arg-type]


class Fake:
    def __init__(self, *replies: dict[str, Any] | Exception, budget: float = 1.0, model: str = "m") -> None:
        self.replies, self.bodies, self.charges, self.waits = list(replies), [], [], []  # type: ignore[var-annotated]
        self.ask = Gemini(
            model, (0.3, 2.5), self.send, lambda: sum(self.charges), self.charges.append, budget, self.waits.append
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


@pytest.mark.parametrize(
    ("model", "level"), [("gemini-3.5-flash-lite", "high"), ("gemini-helium", "xhigh"), ("another-model", None)]
)
def test_asks_a_known_model_to_think_as_hard_as_it_can(model: str, level: str | None) -> None:
    fake = Fake(answer("hi"), model=model)
    fake.ask("p")
    assert fake.bodies[0]["generationConfig"].get("thinkingConfig") == (level and {"thinkingLevel": level})


def test_a_cut_off_answer_gets_one_more_try_with_less_thinking() -> None:
    fake = Fake(answer("ha", "MAX_TOKENS"), answer("whole"), model="gemini-helium")
    assert fake.ask("p") == "whole"
    levels = [body["generationConfig"]["thinkingConfig"]["thinkingLevel"] for body in fake.bodies]
    assert levels == ["xhigh", "high"]
    with pytest.raises(RuntimeError, match="cut off twice"):
        Fake(answer("", "MAX_TOKENS"), answer("", "MAX_TOKENS")).ask("p")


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
