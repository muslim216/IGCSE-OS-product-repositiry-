"""Fifty pretend users against a test copy of Avora (T-072). Never production.

    python scripts/load_test.py http://localhost:8000 --users 50 --minutes 3

Needs `python -m seed.demo` and `python -m seed.load_users` on that copy first.
`.github/workflows/load-test.yml` does all of it on a throwaway Postgres.

Each pretend user signs in, then opens the pages a real one opens, with a pause
between clicks. Five are the tutor; the rest are students, and every student
hands in one homework photo partway through. At the end it prints, per page:
how many requests, how many failed, and the median, 95th-percentile and
slowest answer times, plus any error codes seen.

The target must be on this machine unless `--allow-remote` is given, and the
live app's addresses are refused outright: fifty users at once against the
real app is the owner's decision, not this script's.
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
SLOW_MS = 1000

STUDENT_PAGES = [
    "/api/v1/auth/me",
    "/api/v1/me/groups",
    "/api/v1/me/lessons",
    "/api/v1/me/attendance",
    "/api/v1/me/assignments",
    "/api/v1/readiness/me",
    "/api/v1/me/activity",
]
TUTOR_PAGES = [
    "/api/v1/auth/me",
    "/api/v1/today",
    "/api/v1/today/overview",
    "/api/v1/groups",
    "/api/v1/students",
    "/api/v1/assignments",
    "/api/v1/assignments/attention",
    "/api/v1/submissions/review-queue",
]


@dataclass
class Results:
    times: dict[str, list[float]] = field(default_factory=lambda: defaultdict(list))
    errors: dict[str, dict[str, int]] = field(
        default_factory=lambda: defaultdict(lambda: defaultdict(int))
    )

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
    return True


async def _pause(lo: float, hi: float, until: float) -> bool:
    await asyncio.sleep(random.uniform(lo, hi))
    return time.monotonic() < until


async def tutor(base: str, res: Results, until: float) -> None:
    async with httpx.AsyncClient(base_url=base, timeout=60) as c:
        if not await _sign_in(c, res, TUTOR):
            return
        group_id = None
        resp = await _call(c, res, "/api/v1/groups", "GET", "/api/v1/groups")
        if resp is not None and resp.status_code == 200 and resp.json():
            group_id = resp.json()[0]["id"]
        # (name in the report, address): the class pages are reported under one
        # name whatever the class's id.
        pages = [(p, p) for p in TUTOR_PAGES]
        if group_id:
            pages += [
                ("/api/v1/groups/{id}", f"/api/v1/groups/{group_id}"),
                ("/api/v1/today/classes/{id}", f"/api/v1/today/classes/{group_id}"),
            ]
        while await _pause(2, 6, until):
            name, page = random.choice(pages)
            await _call(c, res, name, "GET", page)


async def student(base: str, res: Results, until: float, n: int, photo: bytes) -> None:
    async with httpx.AsyncClient(base_url=base, timeout=120) as c:
        if not await _sign_in(c, res, f"load_student_{n:02d}"):
            return
        handed_in = False
        hand_in_after = random.randint(2, 6)
        clicks = 0
        while await _pause(2, 6, until):
            clicks += 1
            if not handed_in and clicks >= hand_in_after:
                handed_in = True
                resp = await _call(c, res, "list homework", "GET", "/api/v1/me/assignments")
                open_ids = []
                if resp is not None and resp.status_code == 200:
                    open_ids = [
                        a["id"]
                        for a in resp.json()
                        if a["title"].startswith("Load test homework")
                        and a.get("is_open")
                        and a.get("submission_status") in (None, "not_submitted")
                    ]
                if open_ids:
                    await _call(
                        c,
                        res,
                        "hand in homework (photo)",
                        "POST",
                        f"/api/v1/assignments/{max(open_ids)}/submissions",
                        files={"files": ("page1.jpg", photo, "image/jpeg")},
                    )
                else:
                    res.record("hand in homework (photo)", 0, "no open homework")
                continue
            page = random.choice(STUDENT_PAGES)
            await _call(c, res, page, "GET", page)


def _pct(values: list[float], q: float) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(round(q * (len(ordered) - 1))))]


def report(res: Results, users: int, minutes: float, base: str) -> str:
    total = sum(len(v) for v in res.times.values())
    failed = sum(sum(e.values()) for e in res.errors.values())
    lines = [
        f"## Load test: {users} pretend users for {minutes:g} min against {base}",
        "",
        f"{total} requests, {failed} failed.",
        "",
        "| Page | Requests | Failed | Median ms | 95% ms | Slowest ms |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    rows = sorted(res.times.items(), key=lambda kv: _pct(kv[1], 0.95), reverse=True)
    for name, times in rows:
        errs = sum(res.errors[name].values())
        lines.append(
            f"| {name} | {len(times)} | {errs} | {statistics.median(times):.0f} | "
            f"{_pct(times, 0.95):.0f} | {max(times):.0f} |"
        )
    problems = [
        f"- {name}: " + ", ".join(f"{k} x{v}" for k, v in errs.items())
        for name, errs in res.errors.items()
        if errs
    ]
    slow = [name for name, t in rows if _pct(t, 0.95) > SLOW_MS]
    lines += ["", "**Errors:**", *(problems or ["- none"])]
    lines += [
        "",
        f"**Pages slower than {SLOW_MS} ms for 1 in 20 users:** {', '.join(slow) or 'none'}",
    ]
    return "\n".join(lines)


def _check_target(base: str, allow_remote: bool) -> None:
    host = urlparse(base).hostname or ""
    if any(live in host for live in LIVE_HOSTS):
        sys.exit(f"refusing to load-test {host}: that is the live app")
    if host not in ("localhost", "127.0.0.1") and not allow_remote:
        sys.exit(f"{host} is not this machine; pass --allow-remote for a test copy")


async def main(args: argparse.Namespace) -> str:
    base = args.base.rstrip("/")
    _check_target(base, args.allow_remote)

    res = Results()
    photo = _photo()
    until = time.monotonic() + args.minutes * 60
    tutors = min(TUTOR_SESSIONS, args.users)
    tasks = []
    for i in range(args.users):
        # Spread the sign-ins over the ramp, as a class arriving does.
        await asyncio.sleep(args.ramp_seconds / max(args.users, 1))
        if i < tutors:
            tasks.append(asyncio.create_task(tutor(base, res, until)))
        else:
            tasks.append(asyncio.create_task(student(base, res, until, i - tutors + 1, photo)))
    await asyncio.gather(*tasks)

    return report(res, args.users, args.minutes, base)


def _args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("base", help="the API address, e.g. http://localhost:8000")
    p.add_argument("--users", type=int, default=50)
    p.add_argument("--minutes", type=float, default=3)
    p.add_argument("--ramp-seconds", type=float, default=30)
    p.add_argument("--allow-remote", action="store_true")
    p.add_argument("--out", help="also write the report to this file")
    return p.parse_args()


if __name__ == "__main__":
    args = _args()
    text = asyncio.run(main(args))
    print(text)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text + "\n")
