"""Fifty pretend users against a test copy of Avora (T-072). Never production.

    python scripts/load_test.py http://localhost:8000 --users 50 --minutes 3

Needs `python -m seed.demo` and `python -m seed.load_users` on that copy first.
`.github/workflows/load-test.yml` does all of it on a throwaway Postgres.

Each pretend user signs in, then opens the screens a real one opens. A screen
is the set of calls its page makes at once (the tutor's Today page makes six),
fired together, then a pause. Five users are the tutor; the rest are students,
and every student hands in one homework photo partway through. At the end it
prints, per call: how many, how many failed, and the median, 95th-percentile
and slowest answer times, plus error codes, requests per second, and how many
users never got in.

Exits 1 when more than 1% of requests fail, any hand-in fails, or a user could
not sign in, so a run in CI goes red when something broke.

The target must be on this machine unless `--allow-remote HOST` names the very
host being tested, and the live app's addresses are refused outright: fifty
users at once against the real app is the owner's decision, not this script's.
"""

import argparse
import asyncio
import io
import random
import statistics
import sys
import time
from collections import defaultdict
from dataclasses import dataclass, field
from urllib.parse import urlparse

import httpx

PASSWORD = "demo1234"
TUTOR = "demo-tutor@example.com"
TUTOR_SESSIONS = 5
LIVE_HOSTS = ("igcse-os-product-repositiry.vercel.app", "igcse-os-api")
LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")
SLOW_MS = 1000
MAX_FAILURE_RATE = 0.01
HAND_IN = "hand in homework (photo)"

# Each screen is the calls its page makes together, from frontend/src.
STUDENT_SCREENS = {
    "home": ["/api/v1/readiness/me", "/api/v1/me/lessons", "/api/v1/me/assignments"],
    "classes": ["/api/v1/me/groups", "/api/v1/me/attendance"],
    "progress": ["/api/v1/readiness/me", "/api/v1/me/activity"],
}
TUTOR_SCREENS = {
    "today": [
        "/api/v1/today",
        "/api/v1/today/overview",
        "/api/v1/today/reminders",
        "/api/v1/assignments/attention",
        "/api/v1/groups",
        "/api/v1/me/organization",
    ],
    "class": [
        "/api/v1/groups/{group}",
        "/api/v1/today/classes/{group}",
        "/api/v1/groups/{group}/narrative",
    ],
    "students": ["/api/v1/students"],
    "homework": ["/api/v1/assignments", "/api/v1/submissions/review-queue"],
}


@dataclass
class Results:
    times: dict[str, list[float]] = field(default_factory=lambda: defaultdict(list))
    errors: dict[str, dict[str, int]] = field(
        default_factory=lambda: defaultdict(lambda: defaultdict(int))
    )
    signed_in: int = 0
    users: int = 0
    # Things that went wrong without a request to time: no open homework, a
    # user whose script crashed. Kept apart so they do not skew the times.
    problems: dict[str, int] = field(default_factory=lambda: defaultdict(int))

    def record(self, name: str, ms: float, problem: str | None) -> None:
        self.times[name].append(ms)
        if problem:
            self.errors[name][problem] += 1


def _photo() -> bytes:
    """A phone-sized JPEG of noise, so the upload path does real work."""
    from PIL import Image

    img = Image.effect_noise((1200, 1600), 40).convert("RGB")
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=80)
    return buf.getvalue()


async def _call(client, res: Results, name: str, method: str, url: str, **kw):
    start = time.perf_counter()
    try:
        resp = await client.request(method, url, **kw)
    except httpx.HTTPError as exc:
        res.record(name, (time.perf_counter() - start) * 1000, exc.__class__.__name__)
        return None
    ms = (time.perf_counter() - start) * 1000
    res.record(name, ms, None if resp.status_code < 400 else f"HTTP {resp.status_code}")
    return resp


async def _screen(client, res: Results, paths: list[str], group: int | None) -> None:
    """Every call a screen makes, at once, as the browser does."""
    calls = []
    for path in paths:
        if "{group}" in path and group is None:
            continue
        name = path.replace("{group}", "{id}")
        calls.append(_call(client, res, name, "GET", path.replace("{group}", str(group))))
    await asyncio.gather(*calls)


async def _sign_in(client, res: Results, identifier: str) -> bool:
    resp = await _call(
        client,
        res,
        "sign in",
        "POST",
        "/api/v1/auth/login",
        json={"identifier": identifier, "password": PASSWORD},
    )
    if resp is None or resp.status_code != 200:
        return False
    client.headers["Authorization"] = f"Bearer {resp.json()['tokens']['access_token']}"
    res.signed_in += 1
    return True


async def _pause(until: float) -> bool:
    await asyncio.sleep(random.uniform(5, 15))
    return time.monotonic() < until


async def tutor(base: str, res: Results, minutes: float) -> None:
    async with httpx.AsyncClient(base_url=base, timeout=60) as c:
        if not await _sign_in(c, res, TUTOR):
            return
        until = time.monotonic() + minutes * 60
        group = None
        resp = await _call(c, res, "/api/v1/groups", "GET", "/api/v1/groups")
        if resp is not None and resp.status_code == 200 and resp.json():
            group = resp.json()[0]["id"]
        await _screen(c, res, TUTOR_SCREENS["today"], group)
        while await _pause(until):
            await _screen(c, res, random.choice(list(TUTOR_SCREENS.values())), group)


async def student(base: str, res: Results, minutes: float, n: int, photo: bytes) -> None:
    async with httpx.AsyncClient(base_url=base, timeout=120) as c:
        if not await _sign_in(c, res, f"load_student_{n:02d}"):
            return
        until = time.monotonic() + minutes * 60
        await _screen(c, res, STUDENT_SCREENS["home"], None)
        # Hand in early enough that even a short run includes every hand-in.
        hand_in_at = time.monotonic() + random.uniform(0, min(60.0, minutes * 30))
        handed_in = False
        while await _pause(until) or not handed_in:
            if not handed_in and time.monotonic() >= hand_in_at:
                handed_in = True
                await _hand_in(c, res, photo)
            elif time.monotonic() < until:
                await _screen(c, res, random.choice(list(STUDENT_SCREENS.values())), None)


async def _hand_in(c, res: Results, photo: bytes) -> None:
    resp = await _call(c, res, "list homework", "GET", "/api/v1/me/assignments")
    if resp is None or resp.status_code != 200:
        res.problems["hand-in skipped: homework list failed"] += 1
        return
    open_ids = [
        a["id"]
        for a in resp.json()
        if a["title"].startswith("Load test homework")
        and a.get("is_open")
        and a.get("submission_status") in (None, "not_submitted")
    ]
    if not open_ids:
        res.problems["hand-in skipped: no open load-test homework"] += 1
        return
    await _call(
        c,
        res,
        HAND_IN,
        "POST",
        f"/api/v1/assignments/{max(open_ids)}/submissions",
        files={"files": ("page1.jpg", photo, "image/jpeg")},
    )


async def _guarded(res: Results, coro) -> None:
    """One user's crash is counted, never the end of everyone's run."""
    try:
        await coro
    except Exception as exc:  # noqa: BLE001 — reported in the summary below
        res.problems[f"user script crashed: {exc.__class__.__name__}"] += 1


def _pct(values: list[float], q: float) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(round(q * (len(ordered) - 1))))]


def failed(res: Results) -> list[str]:
    """Why this run should count as a failure; empty when it passed."""
    total = sum(len(v) for v in res.times.values())
    errors = sum(sum(e.values()) for e in res.errors.values())
    reasons = []
    if res.signed_in < res.users:
        reasons.append(f"{res.users - res.signed_in} user(s) could not sign in")
    if total and errors / total > MAX_FAILURE_RATE:
        reasons.append(f"{errors} of {total} requests failed")
    if res.errors.get(HAND_IN) or res.problems:
        reasons.append("a hand-in failed or was skipped, or a user script crashed")
    return reasons


def report(res: Results, minutes: float, base: str, seconds: float) -> str:
    total = sum(len(v) for v in res.times.values())
    errors = sum(sum(e.values()) for e in res.errors.values())
    lines = [
        f"## Load test: {res.users} pretend users for {minutes:g} min against {base}",
        "",
        f"{res.signed_in} of {res.users} users signed in. {total} requests, {errors} failed, "
        f"{total / max(seconds, 1):.1f} requests a second.",
        "",
        "Hand-ins all land in the first minute or so: a harsher spike than a real day.",
        "",
        "| Call | Requests | Failed | Median ms | 95% ms | 99% ms | Slowest ms |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    rows = sorted(res.times.items(), key=lambda kv: _pct(kv[1], 0.95), reverse=True)
    for name, times in rows:
        errs = sum(res.errors[name].values())
        lines.append(
            f"| {name} | {len(times)} | {errs} | {statistics.median(times):.0f} | "
            f"{_pct(times, 0.95):.0f} | {_pct(times, 0.99):.0f} | {max(times):.0f} |"
        )
    codes = [
        f"- {name}: " + ", ".join(f"{k} x{v}" for k, v in errs.items())
        for name, errs in res.errors.items()
        if errs
    ]
    codes += [f"- {what} x{n}" for what, n in res.problems.items()]
    slow = [name for name, t in rows if _pct(t, 0.95) > SLOW_MS]
    verdict = failed(res)
    lines += ["", "**Errors:**", *(codes or ["- none"])]
    lines += [
        "",
        f"**Calls slower than {SLOW_MS} ms for 1 in 20 users:** {', '.join(slow) or 'none'}",
    ]
    lines += ["", f"**Result:** {'FAILED: ' + '; '.join(verdict) if verdict else 'passed'}"]
    return "\n".join(lines)


def _check_target(base: str, allow_remote: str | None) -> None:
    host = (urlparse(base).hostname or "").lower()
    if any(live in host for live in LIVE_HOSTS):
        sys.exit(f"refusing to load-test {host}: that is the live app")
    if host in LOCAL_HOSTS:
        return
    # Typing the host a second time is the point: a copied command cannot be
    # pointed somewhere else by changing only the address.
    if allow_remote is None or allow_remote.lower() != host:
        sys.exit(f"{host} is not this machine; pass --allow-remote {host} for a test copy")


async def main(args: argparse.Namespace) -> Results:
    base = args.base.rstrip("/")
    _check_target(base, args.allow_remote)

    res = Results(users=args.users)
    photo = _photo()
    tutors = min(TUTOR_SESSIONS, args.users)
    tasks = []
    for i in range(args.users):
        # Spread the sign-ins over the ramp, as a class arriving does. Each
        # user then gets the full --minutes from its own start.
        await asyncio.sleep(args.ramp_seconds / max(args.users, 1))
        if i < tutors:
            job = tutor(base, res, args.minutes)
        else:
            job = student(base, res, args.minutes, i - tutors + 1, photo)
        tasks.append(asyncio.create_task(_guarded(res, job)))
    await asyncio.gather(*tasks)
    return res


def _args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("base", help="the API address, e.g. http://localhost:8000")
    p.add_argument("--users", type=int, default=50)
    p.add_argument("--minutes", type=float, default=3)
    p.add_argument("--ramp-seconds", type=float, default=30)
    p.add_argument("--allow-remote", metavar="HOST", help="the test copy's host, typed again")
    p.add_argument("--out", help="also write the report to this file")
    return p.parse_args()


if __name__ == "__main__":
    args = _args()
    started = time.monotonic()
    results = asyncio.run(main(args))
    text = report(results, args.minutes, args.base, time.monotonic() - started)
    print(text)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text + "\n")
    sys.exit(1 if failed(results) else 0)
