"""Calls Gemini, inside a budget."""

import json
import ssl
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from typing import Any

import certifi

from nightcrew.errors import ModelUnavailable, StopNight

DEFAULT_MODEL = "gemini-3.5-flash-lite"
# USD per million tokens (input, output), from ai.google.dev/gemini-api/docs/pricing on 2026-12-31.
PRICES = {DEFAULT_MODEL: (0.30, 2.50), "gemini-helium": (1.50, 7.50)}
# The most each model offers, then less for a second try: a model can think until no room is left for the answer.
# Flash-Lite hardly thinks unless asked to. A model not listed keeps its own default.
THINKING = {DEFAULT_MODEL: ("high", "medium"), "gemini-helium": ("xhigh", "high")}
# The most these models allow, thinking included.
OUTPUT_TOKENS = 65_536
RETRY_SECONDS = (10, 30, 60, 120)
TRANSIENT = {408, 429, 500, 502, 503, 504}
CALL_TIMEOUT = 900

Send = Callable[[str, dict[str, Any]], dict[str, Any]]


def http_send(key: str) -> Send:
    # Python from python.org has no certificates of its own on a Mac.
    trusted = ssl.create_default_context(cafile=certifi.where())

    def send(url: str, body: dict[str, Any]) -> dict[str, Any]:
        request = urllib.request.Request(
            url, json.dumps(body).encode(), {"Content-Type": "application/json", "x-goog-api-key": key}
        )
        with urllib.request.urlopen(request, timeout=CALL_TIMEOUT, context=trusted) as response:
            answer: dict[str, Any] = json.load(response)
            return answer

    return send


class Gemini:
    """`ask(prompt)` returns the answer's text. It refuses a call that could take the night over budget."""

    def __init__(
        self,
        model: str,
        price: tuple[float, float],
        send: Send,
        spent: Callable[[], float],
        charge: Callable[[float], None],
        budget: float,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        self._levels = THINKING.get(model, (None, None))
        self._price, self._send, self._spent, self._charge = price, send, spent, charge
        self._budget, self._sleep = budget, sleep

    def _cost(self, tokens_in: int, tokens_out: int) -> float:
        return (tokens_in * self._price[0] + tokens_out * self._price[1]) / 1_000_000

    def _post(self, body: dict[str, Any]) -> dict[str, Any]:
        for wait in (*RETRY_SECONDS, None):
            try:
                return self._send(self._url, body)
            except urllib.error.HTTPError as error:
                reason = f"{error.code} {error.read().decode(errors='replace')[:300]}"
                if error.code not in TRANSIENT or wait is None:
                    raise ModelUnavailable(f"model unavailable: {reason}") from error
            except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
                if wait is None:
                    raise ModelUnavailable(f"model unavailable: {error}") from error
            self._sleep(wait)
        raise AssertionError("unreachable")

    def _call(self, prompt: str, level: str | None) -> tuple[str, bool]:
        """The answer, and whether it was cut off."""
        # At least one byte per token, so this is the most the call can cost.
        if self._spent() + self._cost(len(prompt.encode()), OUTPUT_TOKENS) > self._budget:
            raise StopNight("stopped: budget")
        thinking = {"thinkingConfig": {"thinkingLevel": level}} if level else {}
        answer = self._post(
            {
                "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                "generationConfig": {"maxOutputTokens": OUTPUT_TOKENS, **thinking},
            }
        )
        usage = answer.get("usageMetadata", {})
        tokens_out = usage.get("candidatesTokenCount", 0) + usage.get("thoughtsTokenCount", 0)
        self._charge(self._cost(usage.get("promptTokenCount", 0), tokens_out))
        candidate = (answer.get("candidates") or [{}])[0]
        parts = candidate.get("content", {}).get("parts", [])
        text = "".join(part.get("text", "") for part in parts if not part.get("thought"))
        reason = candidate.get("finishReason")
        if reason not in ("STOP", "MAX_TOKENS"):
            raise RuntimeError(f"the model gave no answer ({reason or answer.get('promptFeedback')})")
        return text, reason == "MAX_TOKENS"

    def ask(self, prompt: str) -> str:
        for level in self._levels:
            text, cut_off = self._call(prompt, level)
            if not cut_off:
                return text
        raise RuntimeError("the model's answer was cut off twice")
