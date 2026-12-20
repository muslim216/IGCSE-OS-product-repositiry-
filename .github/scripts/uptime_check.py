"""Is the live app up, and has it served errors lately? (T-071)

Run by `.github/workflows/uptime.yml` every five minutes; also runnable by hand
against a local server, which is how the alert path is tested without touching
the live app:

    python .github/scripts/uptime_check.py http://localhost:8000

Standard library only, so the workflow needs no install step.

Prints one line of JSON and writes the same fields to $GITHUB_OUTPUT when set:
    state   "up", "down" (no answer, or /health is not ok) or "degraded"
            (/health/ready answers 503: database, worker, keys)
    errors  server errors in the last 15 minutes, or -1 when unknown
    detail  a short reason, never a response body

A failed check is retried before it counts, because every API deploy is a short
outage (the persistent disk stops the old instance first, §08) and an alert on
every merge would teach everyone to ignore alerts.

Exits 0 whatever it finds: the workflow decides what to do with the answer.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request

ATTEMPTS = int(os.environ.get("UPTIME_ATTEMPTS", "5"))
RETRY_SECONDS = float(os.environ.get("UPTIME_RETRY_SECONDS", "45"))
TIMEOUT_SECONDS = 30


def _get(url: str) -> tuple[int, dict | None, str]:
    """Status code, parsed JSON body (or None), and a short reason."""
    req = urllib.request.Request(url, headers={"User-Agent": "avora-uptime-check"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as resp:
            raw = resp.read(200_000)
            code = resp.status
    except urllib.error.HTTPError as exc:
        raw = exc.read(200_000)
        code = exc.code
    except Exception as exc:  # noqa: BLE001 — any failure to get an answer is "no answer"
        return 0, None, f"no answer ({exc.__class__.__name__})"
    try:
        body = json.loads(raw)
    except ValueError:
        body = None
    return code, body if isinstance(body, dict) else None, f"HTTP {code}"


# The parts /health/ready judges, and how each says it failed. A fixed list, so
# only these names can reach the issue text: the repository is public, and a
# manual run can point the check at any address.
_PART_FAILED = {
    "database": lambda v: v.get("ok") is False,
    "worker": lambda v: v.get("state") not in (None, "running", "not_started"),
    "rate_limit": lambda v: v.get("ok") is False,
    "ai": lambda v: v.get("ok") is False,
    "ai_pricing": lambda v: v.get("ok") is False,
    "auth": lambda v: v.get("secret_ok") is False,
}


def _failing_parts(body: dict) -> list[str]:
    """Which parts failed, by name only, so the alert says where to look."""
    return [
        name
        for name, failed in _PART_FAILED.items()
        if isinstance(body.get(name), dict) and failed(body[name])
    ]


def check_once(base: str) -> dict:
    code, body, reason = _get(f"{base}/api/v1/health")
    if code != 200 or not body or body.get("status") != "ok":
        return {"state": "down", "errors": -1, "detail": f"/health: {reason}"}
    code, body, reason = _get(f"{base}/api/v1/health/ready")
    errors = -1
    if body:
        count = (body.get("errors") or {}).get("server_errors_last_15_min")
        if isinstance(count, int):
            errors = count
    if code != 200:
        where = ", ".join(_failing_parts(body or {})) or reason
        return {
            "state": "degraded",
            "errors": errors,
            "detail": f"/health/ready: {where}",
        }
    return {"state": "up", "errors": errors, "detail": "ok"}


#: The whole check gives up after this, so a slow-drip answer cannot run the
#: job into its own time limit, which would skip the alert step.
DEADLINE_SECONDS = 6 * 60


def check(base: str) -> dict:
    """Up at the first try is up. After a failure, up needs two good answers in
    a row: an app failing four tries in five must not read as healthy."""
    deadline = time.monotonic() + DEADLINE_SECONDS
    result = check_once(base)
    if result["state"] == "up":
        return result
    good_in_a_row = 0
    for _ in range(ATTEMPTS - 1):
        if time.monotonic() + RETRY_SECONDS > deadline:
            break
        time.sleep(RETRY_SECONDS)
        attempt = check_once(base)
        if attempt["state"] == "up":
            good_in_a_row += 1
            if good_in_a_row == 2:
                return attempt
        else:
            good_in_a_row = 0
            result = attempt
    return result


def main() -> None:
    base = (sys.argv[1] if len(sys.argv) > 1 else os.environ["UPTIME_URL"]).rstrip("/")
    if not base.startswith(("https://", "http://")):
        sys.exit("the address must start with https:// or http://")
    try:
        result = check(base)
    except Exception as exc:  # noqa: BLE001 — a crashed check must still alert
        result = {
            "state": "down",
            "errors": -1,
            "detail": f"check crashed ({exc.__class__.__name__})",
        }
    print(json.dumps(result))
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as fh:
            for key, value in result.items():
                # One line each: a newline in a value would start a new output.
                text = str(value).replace("\r", " ").replace("\n", " ")
                fh.write(f"{key}={text}\n")


if __name__ == "__main__":
    main()
