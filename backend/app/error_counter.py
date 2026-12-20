"""How many requests this process answered with a server error, recently.

T-071: a crash used to be noticed when a tutor complained. /health/ready now
reports this count, and the uptime monitor (`.github/workflows/uptime.yml`)
raises an alert when it is above zero, so one broken page reaches us within
minutes while the rest of the app stays up.

A count of timestamps and nothing else: no path, no user, no message. That is
what lets it sit on an unauthenticated endpoint and travel to an outside
monitor with no personal data in it. The log line written beside each error
(`main._request_context`) carries the detail, under the request's id.

In process memory on purpose. The API runs as one instance (§08), so this is
every error it served; a restart clears it, which the outage check covers.
"""

import time
from collections import deque

#: How far back the count looks. Three monitor checks at five minutes apart, so
#: an error is seen even when one scheduled check runs late or not at all.
WINDOW_SECONDS = 15 * 60

#: Ceiling on remembered errors, so a flood of them cannot grow memory without
#: bound. Past it the count reads as at least this many, which is still an alert.
MAX_REMEMBERED = 10_000

_errors: deque[float] = deque(maxlen=MAX_REMEMBERED)


def record_server_error() -> None:
    _errors.append(time.monotonic())


def server_errors_recently() -> int:
    """Server errors in the last `WINDOW_SECONDS`, dropping older ones."""
    cutoff = time.monotonic() - WINDOW_SECONDS
    while _errors and _errors[0] < cutoff:
        _errors.popleft()
    return len(_errors)


def reset() -> None:
    """For tests only."""
    _errors.clear()
