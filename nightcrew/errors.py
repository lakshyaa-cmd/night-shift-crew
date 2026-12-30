"""Reasons the crew stops. Anything else only fails the stage it happened in."""


class SetupError(Exception):
    """The night can't start, and trying again won't help until something is fixed."""


class AlreadyRunning(Exception):
    """Another crew is working on this repo."""


class StopNight(Exception):
    """No more work tonight, but the report is still written."""


class ModelUnavailable(StopNight):
    """A bad key, a missing model or spent quota: every later call would fail too."""
