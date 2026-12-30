"""Fixed-window throttling for failed logins, shared across API instances.

Counters live in Redis when `REDIS_URL` is set, so N instances enforce **one**
limit rather than N copies of it — the third and last link of `RISK-1`'s
single-instance pinning (task 1.4, AV-83). **Redis holds rate-limit counters and
nothing else** (`E18`): Postgres remains the source of truth for all application
state, and a second use of Redis is a separate decision, not an extension of
this one.

Unset `REDIS_URL` keeps the counters in process memory, which is exactly the
behaviour that shipped before this module grew a second store — correct at one
instance, and the documented mode for local development and tests. That mirrors
`AI-20`/`INF-9`: a missing dependency degrades its own surface with a clear
message and never blocks startup.

**Redis must not become an authentication dependency in either direction**
(threat review F4, AV-97). A store that is configured but unreachable falls back
to the in-process counter and raises an alarm. Blocking every login when Redis
is sick would be an outage an attacker can trigger by degrading Redis; letting
failures go uncounted would be a free credential-stuffing window. Degrading from
one global limit to one per instance is the middle, and it is precisely today's
behaviour. The fallback is loud — `rate_limit_health()` feeds `/health/ready`
and the first failure logs at ERROR — because a silent fallback is the same as
no fallback.

Throttling is per identifier, never per IP (`SEC-14`): the API sits behind a
proxy where one shared address would mean a global lockout instead of one
blocked attacker.

The window is fixed rather than sliding: a burst that straddles a boundary can
briefly exceed the limit. That is an acceptable trade for a counter that is one
`INCR` — the goal is to make credential stuffing impractical, not to enforce an
exact quota.
"""

import asyncio
import hashlib
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Literal

from app.config import get_settings

log = logging.getLogger("rate_limit")


@dataclass
class FixedWindowLimiter:
    """Counts hits per key in process memory and reports when a key is over its
    allowance.

    Pure and clock-injectable so the policy is unit-testable without sleeping.
    This is the fallback store, and the only store when `REDIS_URL` is unset.
    """

    limit: int
    window_seconds: float
    _hits: dict[str, tuple[float, int]] = field(default_factory=dict)

    def _window_start(self, now: float) -> float:
        return now - (now % self.window_seconds)

    def is_limited(self, key: str, *, now: float | None = None) -> bool:
        """Whether `key` has already used up its allowance in this window."""
        now = time.monotonic() if now is None else now
        start, count = self._hits.get(key, (self._window_start(now), 0))
        if start != self._window_start(now):
            return False
        return count >= self.limit

    def record(self, key: str, *, now: float | None = None) -> None:
        """Count one failure against `key`."""
        now = time.monotonic() if now is None else now
        window = self._window_start(now)
        start, count = self._hits.get(key, (window, 0))
        self._hits[key] = (window, count + 1) if start == window else (window, 1)
        self._evict(window)

    def reset(self, key: str) -> None:
        """Forget a key's failures — called on a successful login so a user who
        finally remembers their password is not still locked out."""
        self._hits.pop(key, None)

    def refund(self, key: str, *, now: float | None = None) -> None:
        """Give back one use counted in the current window. Never below zero,
        and never into an earlier window, which no longer counts."""
        now = time.monotonic() if now is None else now
        start, count = self._hits.get(key, (None, 0))
        if start == self._window_start(now) and count > 0:
            self._hits[key] = (start, count - 1)

    def _evict(self, current_window: float) -> None:
        """Drop keys from earlier windows so a long-running process does not
        accumulate an entry per attempted username forever."""
        if len(self._hits) < 10_000:
            return
        stale = [k for k, (start, _) in self._hits.items() if start != current_window]
        for key in stale:
            del self._hits[key]


class RedisWindowStore:
    """The same fixed window, counted in Redis so instances share it.

    The window start is baked into the key and every key carries a TTL, so
    rollover and cleanup are Redis's job rather than an eviction pass — the
    `_evict` this class does not need.

    Unlike `FixedWindowLimiter`, the clock here is `time.time()`, not
    `time.monotonic()`. Monotonic clocks have a per-process epoch, so two
    instances would bucket the same instant into different windows and each
    enforce its own — the exact defect this store exists to remove. The cost is
    that the window boundary moves with wall-clock skew between instances, which
    at worst shifts a boundary by the skew.
    """

    def __init__(self, url: str, *, limit: int, window_seconds: float, timeout: float) -> None:
        self.url = url
        self.limit = limit
        self.window_seconds = window_seconds
        self.timeout = timeout
        self._client: Any | None = None

    def client(self) -> Any:
        """The shared connection pool for this store.

        Built on first use and kept: redis-py's client is a pool, so
        constructing it per call would open a connection per login. Importing
        `redis` lazily keeps a deployment with no `REDIS_URL` from loading it at
        all, the same way `S3Backend` defers `boto3`.
        """
        if self._client is None:
            from redis.asyncio import Redis  # noqa: PLC0415 — deferred on purpose, see above

            self._client = Redis.from_url(
                self.url,
                # Bounded at the socket as well as at the await below, so a
                # half-open connection cannot outlive the request that opened
                # it. decode_responses because the only values here are small
                # integers and reading them as bytes buys nothing.
                socket_timeout=self.timeout,
                socket_connect_timeout=self.timeout,
                decode_responses=True,
            )
        return self._client

    def _window_key(self, key: str) -> str:
        # The bucket *number*, not the epoch second it starts at. Multiplying
        # back out by `int(self.window_seconds)` made every sub-second window
        # collapse to bucket 0 — the counter would then never roll over, only
        # expire after inactivity.
        return f"{key}:{int(time.time() // self.window_seconds)}"

    @property
    def _ttl_seconds(self) -> int:
        # A minute past the window so a counter written at the last instant of a
        # window is still readable for the whole of it, and is gone well before
        # the same bucket comes round again.
        return int(self.window_seconds) + 60

    async def is_limited(self, key: str) -> bool:
        raw = await asyncio.wait_for(self.client().get(self._window_key(key)), self.timeout)
        return int(raw or 0) >= self.limit

    async def record(self, key: str) -> None:
        window_key = self._window_key(key)
        # One round trip, and MULTI/EXEC so the counter can never be left
        # without its TTL — a key that outlives its window would throttle an
        # identifier forever. EXPIRE unconditionally rather than only on the
        # first hit: re-setting the same TTL is idempotent and costs nothing,
        # where a first-hit-only EXPIRE that loses its race leaks the key.
        pipe = self.client().pipeline(transaction=True)
        pipe.incr(window_key)
        pipe.expire(window_key, self._ttl_seconds)
        await asyncio.wait_for(pipe.execute(), self.timeout)

    async def reset(self, key: str) -> None:
        await asyncio.wait_for(self.client().delete(self._window_key(key)), self.timeout)

    #: Decrement only a counter that exists and is above zero, in one step, so
    #: a refund racing the window's expiry cannot leave a negative count (a
    #: free allowance) or a counter with no TTL.
    _REFUND_SCRIPT = (
        "local n = tonumber(redis.call('GET', KEYS[1]) or '0') "
        "if n > 0 then return redis.call('DECR', KEYS[1]) end "
        "return 0"
    )

    async def refund(self, key: str) -> None:
        await asyncio.wait_for(
            self.client().eval(self._REFUND_SCRIPT, 1, self._window_key(key)), self.timeout
        )

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None


@dataclass
class _Degradation:
    """What `/health/ready` and the logs know about a sick Redis.

    Also the circuit breaker. Without one, every login during a Redis outage
    pays the socket timeout twice (the check and the record) before falling
    back, which turns a degraded dependency into a slow authentication endpoint
    for as long as the outage lasts — a smaller version of the outage F4 says
    must not happen.
    """

    #: Failures before the breaker opens. One is a blip; three in a row is a
    #: dependency that is down and will still be down on the next request.
    FAILURE_THRESHOLD = 3
    #: How long to skip Redis entirely once the breaker is open. Short enough
    #: that a recovered Redis is picked up within a window, long enough that a
    #: sustained outage costs one timeout per cooldown rather than per login.
    COOLDOWN_SECONDS = 30.0
    #: Log at most one ERROR per this interval. A login-rate log storm buries
    #: the alarm it is trying to raise.
    LOG_INTERVAL_SECONDS = 60.0

    consecutive_failures: int = 0
    open_until: float = 0.0
    since: float | None = None
    last_error: str | None = None
    _last_logged_at: float = 0.0

    @property
    def degraded(self) -> bool:
        return self.since is not None

    def is_open(self, now: float) -> bool:
        return now < self.open_until

    def record_failure(self, exc: BaseException, *, purpose: str, now: float) -> None:
        self.consecutive_failures += 1
        self.last_error = exc.__class__.__name__
        if self.since is None:
            self.since = now
        if self.consecutive_failures >= self.FAILURE_THRESHOLD:
            self.open_until = now + self.COOLDOWN_SECONDS
        if now - self._last_logged_at >= self.LOG_INTERVAL_SECONDS:
            self._last_logged_at = now
            # ERROR, not WARNING: throttling has silently dropped from global to
            # per-instance, which multiplies the effective limit by the instance
            # count. That is a security posture change and wants a human.
            log.error(
                "rate limit redis unavailable; falling back to the in-process counter "
                "(purpose=%s error=%s consecutive_failures=%d)",
                purpose,
                self.last_error,
                self.consecutive_failures,
                exc_info=exc,
            )

    def record_success(self) -> None:
        if self.since is not None:
            log.info("rate limit redis recovered; counters are shared again")
        self.consecutive_failures = 0
        self.open_until = 0.0
        self.since = None
        self.last_error = None


class RateLimiter:
    """A named limit, counted in Redis when it is available and in process
    memory when it is not.

    Async because the Redis round trip is; `BE-13`/`PERF-1` forbid a blocking
    call anywhere in a request path, and the worker shares the API's event loop.
    """

    def __init__(self, *, purpose: str, limit: int, window_seconds: float) -> None:
        self.purpose = purpose
        self.limit = limit
        self.window_seconds = window_seconds
        self.local = FixedWindowLimiter(limit=limit, window_seconds=window_seconds)
        self.degradation = _Degradation()
        #: Per key, until when the local counter may hold failures Redis never
        #: saw — set whenever a `record()` fails to reach the store. Per key and
        #: not per limiter: one identifier's missed write must not make every
        #: *other* identifier consult the local counter too, which would leave
        #: an unrelated user 429ing after another instance reset them.
        self._local_unsynced: dict[str, float] = {}
        self._store: RedisWindowStore | None = None
        self._store_url: str | None = None

    # -- keys ------------------------------------------------------------- #

    def key(self, identifier: str, *, tenant: str | int | None = None) -> str:
        """The namespaced counter key for `identifier`.

        Namespaced by purpose and tenant so one caller cannot consume or collide
        with another's allowance (F4). Login is deliberately `global`: the
        lookup in `api/auth.py` matches an email or username across every
        organization, so there is no tenant to scope to until *after* the
        credential is accepted, and pretending otherwise would let an attacker
        pick a fresh allowance by guessing a tenant.

        **Known gap, pre-dating this module's Redis support:** the key is the
        identifier the caller typed, and `api/auth.py` matches an account by
        email *or* username. One account addressed both ways therefore gets two
        counters and twice the allowance. Resolving to a user id first would
        mean looking the account up before throttling, which reintroduces the
        timing oracle `_dummy_hash()` exists to close. Recorded as a Known Gap
        in §07 rather than fixed here.

        The identifier is hashed, not embedded. The counters are keyed by email
        address, and a Redis keyspace is readable by anything with the
        connection string, `KEYS`/`SCAN` included — a store that is explicitly
        not the source of truth should not become a roster of who has an
        account. Debugging costs a hash of the address to match against.
        """
        digest = hashlib.sha256(identifier.encode()).hexdigest()[:32]
        # `tenant:` prefixed rather than interpolated bare, so a caller that
        # passes the literal string "global" as a tenant cannot land on the
        # unscoped counter and spend an allowance that is not theirs.
        scope = "global" if tenant is None else f"tenant:{tenant}"
        return f"avora:rl:{self.purpose}:{scope}:{digest}"

    # -- store resolution -------------------------------------------------- #

    def _redis(self) -> RedisWindowStore | None:
        """The configured store, or None when Redis is not configured.

        Re-reads `REDIS_URL` through `get_settings()` (`BE-15`) and rebuilds when
        it changes, so a test that swaps the setting is not answered by a client
        pinned to the previous value. `get_settings()` is `lru_cache`d, so the
        URL cannot actually change under a running process — the rebuild branch
        exists for those tests, which close their own stores. Production's one
        store is closed by `close_all_limiters()` in the app's lifespan.
        """
        url = (get_settings().redis_url or "").strip()
        if not url:
            self._store = None
            self._store_url = None
            return None
        if self._store is None or self._store_url != url:
            self._store = RedisWindowStore(
                url,
                limit=self.limit,
                window_seconds=self.window_seconds,
                timeout=get_settings().redis_timeout_seconds,
            )
            self._store_url = url
        return self._store

    def _available(self, now: float) -> RedisWindowStore | None:
        store = self._redis()
        if store is None or self.degradation.is_open(now):
            return None
        return store

    # -- the limit --------------------------------------------------------- #

    async def is_limited(self, identifier: str, *, tenant: str | int | None = None) -> bool:
        """Whether `identifier` has already used up its allowance.

        Redis is authoritative when it answers — **except while the local
        counter may hold failures Redis never saw.** Both halves of that matter,
        and getting either wrong is a real defect:

        - Trusting Redis unconditionally hands an attacker a fresh allowance the
          moment Redis recovers. Failures counted during the outage are never
          backfilled, so Redis starts that identifier at zero while the local
          counter already holds ten.
        - OR-ing the local counter unconditionally breaks `reset()`. A user who
          fails twice on instance #1 and then signs in successfully through
          instance #2 clears the shared counter and instance #1's own — but not
          instance #1's copy, so that instance keeps them locked out for the
          rest of the window. `reset()` exists precisely to stop that.

        So the local counter is consulted only until this key's entry in
        `_local_unsynced`, which a failed `record()` pushes one window into the
        future. That is exactly as long as an unsynced failure could still
        matter, and no longer: with no outage no deadline is ever set and Redis
        alone decides, which is what makes a cross-instance `reset()` work.

        The two stores bucket on different clocks (`monotonic` locally,
        `time.time()` in Redis), so within that window an identifier can stay
        limited into the start of the next Redis window. Conservative, bounded,
        and cleared by any successful login on the same instance.
        """
        key = self.key(identifier, tenant=tenant)
        now = time.time()
        store = self._available(now)
        if store is not None:
            try:
                limited = await store.is_limited(key)
            except Exception as exc:  # noqa: BLE001 — every failure means "fall back"
                self.degradation.record_failure(exc, purpose=self.purpose, now=now)
            else:
                self.degradation.record_success()
                if now >= self._local_unsynced.get(key, 0.0):
                    return limited
                return limited or self.local.is_limited(key)
        return self.local.is_limited(key)

    async def record(self, identifier: str, *, tenant: str | int | None = None) -> None:
        """Count one failure against `identifier`.

        The in-process counter is written **as well as** Redis, not instead of
        it. A failure that lands just before an outage must still be visible to
        the store that takes over, and the local copy is per-process and
        short-lived anyway — double-counting an identifier that is already
        failing to authenticate costs it nothing it did not ask for.

        Accepted residual: failures counted while the breaker is open are
        **never backfilled into Redis**. The instance that saw them keeps
        enforcing them (`is_limited` ORs its local counter in), but the other
        instances never learn about them, so throttling during an outage is
        per-instance — which is the degradation F4 accepts, not a separate gap.
        Backfilling would mean queueing writes against a store already known to
        be failing, and replaying them into a window that has since rolled over.
        """
        key = self.key(identifier, tenant=tenant)
        now = time.time()
        store = self._available(now)
        reached_redis = False
        if store is not None:
            try:
                await store.record(key)
            except Exception as exc:  # noqa: BLE001 — every failure means "fall back"
                self.degradation.record_failure(exc, purpose=self.purpose, now=now)
            else:
                self.degradation.record_success()
                reached_redis = True
        if not reached_redis and (store is not None or self._redis() is not None):
            # This failure exists only in the local counter. Keep consulting it
            # for one window — long enough to cover the counter it belongs to,
            # short enough that it cannot outlive its own relevance.
            self._local_unsynced[key] = now + self.window_seconds
            self._prune_unsynced(now)
        self.local.record(key)

    async def reset(self, identifier: str, *, tenant: str | int | None = None) -> None:
        """Forget an identifier's failures, on both stores.

        Clearing only Redis would leave a user locked out by whichever instance
        counted their fumbled attempts during an outage — and the unsynced
        deadline goes with it, or the local counter would keep being consulted
        for a key that has just been declared clear.
        """
        key = self.key(identifier, tenant=tenant)
        now = time.time()
        self._local_unsynced.pop(key, None)
        store = self._available(now)
        if store is not None:
            try:
                await store.reset(key)
            except Exception as exc:  # noqa: BLE001 — every failure means "fall back"
                self.degradation.record_failure(exc, purpose=self.purpose, now=now)
            else:
                self.degradation.record_success()
        self.local.reset(key)

    async def refund(self, identifier: str, *, tenant: str | int | None = None) -> None:
        """Give back one use `record` counted, on both stores, as `record`
        writes both. For a use that turned out to be ours, not the caller's:
        an upload refused because no file reader could run just then.

        A Redis that fails here falls back as everywhere else; the shared
        counter then keeps the use, which errs towards the limit. The other way
        round errs past it by one: a Redis that comes back between `record` and
        `refund` is given back a use it never counted, freeing one slot."""
        key = self.key(identifier, tenant=tenant)
        now = time.time()
        store = self._available(now)
        if store is not None:
            try:
                await store.refund(key)
            except Exception as exc:  # noqa: BLE001 — every failure means "fall back"
                self.degradation.record_failure(exc, purpose=self.purpose, now=now)
            else:
                self.degradation.record_success()
        self.local.refund(key)

    def _prune_unsynced(self, now: float) -> None:
        """Drop expired deadlines so a long outage against many identifiers does
        not leave an entry per attempted username behind. Same reasoning, and
        same threshold, as `FixedWindowLimiter._evict`."""
        if len(self._local_unsynced) < 10_000:
            return
        for key in [k for k, until in self._local_unsynced.items() if until <= now]:
            del self._local_unsynced[key]

    # -- introspection ------------------------------------------------------ #

    async def health(self) -> dict:
        """What `/health/ready` reports for this limiter.

        **This probes, it does not merely remember.** Reporting only what past
        logins happened to observe would call a freshly started instance healthy
        while its configured Redis was refusing every connection — the alarm
        would stay silent until the next login attempt, which on a quiet night
        is hours. That is the invisible-dependency failure `RISK-4` already made
        this codebase decide it cares about, so a configured store is pinged,
        bounded by the same timeout every other call uses.

        `configured` and `degraded` are separate answers on purpose. No Redis at
        all is the documented single-instance mode and is not a fault; Redis
        configured and unreachable is one, and is the case that needs a human
        before the next credential-stuffing run finds N times the allowance.

        The ping deliberately does not touch the breaker in either direction. A
        readiness check must not be able to degrade the login path, and a
        successful ping does not mean the breaker's cooldown has elapsed — so an
        open breaker still reports degraded, because logins genuinely are being
        counted per-instance until it closes.
        """
        configured = bool((get_settings().redis_url or "").strip())
        if not configured:
            return {
                "purpose": self.purpose,
                "backend": "in_process",
                "configured": False,
                "degraded": False,
                "error": None,
            }

        error = self.degradation.last_error
        reachable = False
        store = self._redis()
        if store is not None:
            try:
                await asyncio.wait_for(store.client().ping(), store.timeout)
                reachable = True
            except Exception as exc:  # noqa: BLE001 — the failure is the answer
                error = exc.__class__.__name__

        breaker_open = self.degradation.is_open(time.time())
        degraded = not reachable or breaker_open
        return {
            "purpose": self.purpose,
            "backend": "in_process" if degraded else "redis",
            "configured": True,
            "degraded": degraded,
            "error": error if degraded else None,
            "reachable": reachable,
            "breaker_open": breaker_open,
        }

    async def close(self) -> None:
        """Release the connection pool. Called from the app's lifespan."""
        if self._store is not None:
            await self._store.close()
            self._store = None
            self._store_url = None


#: Failed logins allowed per identifier, per window.
#: Generous enough that a student fumbling their password never notices, small
#: enough that guessing an 8-character password is not viable online.
LOGIN_FAILURE_LIMIT = 10
LOGIN_WINDOW_SECONDS = 15 * 60

login_limiter = RateLimiter(
    purpose="login",
    limit=LOGIN_FAILURE_LIMIT,
    window_seconds=LOGIN_WINDOW_SECONDS,
)

DAY_SECONDS = 24 * 60 * 60

#: Per workspace, per day (`SA-01`, `RISK-12`): every AI call, every stored
#: file, every message sent. Keyed by organization; the limits are settings.
marking_daily_limiter = RateLimiter(
    purpose="marking_daily",
    limit=get_settings().daily_marking_calls_per_workspace,
    window_seconds=DAY_SECONDS,
)
ai_daily_limiter = RateLimiter(
    purpose="ai_daily",
    limit=get_settings().daily_ai_calls_per_workspace,
    window_seconds=DAY_SECONDS,
)
upload_daily_limiter = RateLimiter(
    purpose="upload_daily",
    limit=get_settings().daily_uploads_per_workspace,
    window_seconds=DAY_SECONDS,
)
#: Keyed by student, inside their workspace's allowance.
student_upload_daily_limiter = RateLimiter(
    purpose="student_upload_daily",
    limit=get_settings().daily_uploads_per_student,
    window_seconds=DAY_SECONDS,
)
message_daily_limiter = RateLimiter(
    purpose="message_daily",
    limit=get_settings().daily_messages_per_workspace,
    window_seconds=DAY_SECONDS,
)
#: The essential surfaces' own allowances (`ai.ESSENTIAL_SURFACES`), per
#: workspace. Their own rather than `ai_daily_limiter`, so other AI use can
#: never stop a tutor reading a syllabus or drafting a plan.
syllabus_daily_limiter = RateLimiter(
    purpose="syllabus_daily",
    limit=get_settings().daily_syllabus_ai_calls_per_workspace,
    window_seconds=DAY_SECONDS,
)
plan_daily_limiter = RateLimiter(
    purpose="plan_daily",
    limit=get_settings().daily_plan_ai_calls_per_workspace,
    window_seconds=DAY_SECONDS,
)
#: Both essential surfaces, every workspace together. Keyed globally, never by
#: tenant: it is the only bound on the bill while sign-up is open, since a new
#: sign-up is a new workspace with fresh allowances of its own.
#:
#: Accepted trade-off (T-028, until sign-up is throttled in T-029): this is one
#: shared pool. Someone with enough throwaway workspaces could spend the day's
#: cap and leave real tutors unable to read a syllabus until the window turns.
#: The refusal logs an ERROR saying it was this cap (`services/ai.py`), so the
#: owner can tell it from one workspace's own limit and raise the setting.
essential_platform_daily_limiter = RateLimiter(
    purpose="essential_ai_platform_daily",
    limit=get_settings().daily_essential_ai_calls_platform,
    window_seconds=DAY_SECONDS,
)
#: The one identifier the platform cap counts under.
PLATFORM_IDENTIFIER = "platform"

#: Photos one student sent today that the photo reader had to stop: each ran
#: into a limit of its child (`services/pdf_sandbox.py`), holding the one
#: heavy-work slot every upload and booklet shares while it did. After this
#: many, that student's photos are refused without being read until the day
#: turns, so one student cannot keep the slot busy for everyone else. Keyed
#: by student inside their workspace. A photo that is merely unreadable, or
#: too high a resolution, is not counted: those stop at once.
PHOTO_STRIKE_LIMIT = 2
photo_strike_daily_limiter = RateLimiter(
    purpose="photo_strike_daily",
    limit=PHOTO_STRIKE_LIMIT,
    window_seconds=DAY_SECONDS,
)

#: Every limiter the app defines. A list rather than one global so a new
#: limiter joins the health report without changing its shape.
ALL_LIMITERS: list[RateLimiter] = [
    login_limiter,
    marking_daily_limiter,
    ai_daily_limiter,
    upload_daily_limiter,
    student_upload_daily_limiter,
    message_daily_limiter,
    syllabus_daily_limiter,
    plan_daily_limiter,
    essential_platform_daily_limiter,
    photo_strike_daily_limiter,
]


async def spend_daily_allowance(
    limiter: RateLimiter, organization_id: int, *, key: int | None = None
) -> bool:
    """Count one use against an allowance within the workspace — the
    workspace's own, or `key`'s (a student) inside it; False, counting nothing,
    once it is spent. Counted before the work, so a failed AI call or upload
    still uses its place and retries cannot go round the limit. A check then a
    count, not one atomic step: with Redis, callers at the same instant can
    overshoot by a few, which a daily ceiling can afford."""
    identifier = str(organization_id if key is None else key)
    if await limiter.is_limited(identifier, tenant=organization_id):
        return False
    await limiter.record(identifier, tenant=organization_id)
    return True


async def refund_daily_allowance(
    limiter: RateLimiter, organization_id: int, *, key: int | None = None
) -> None:
    """Give back one use `spend_daily_allowance` counted, with the same
    arguments. Only for work that never happened through no fault of the
    caller's."""
    identifier = str(organization_id if key is None else key)
    await limiter.refund(identifier, tenant=organization_id)


async def spend_essential_allowance(
    limiter: RateLimiter, organization_id: int
) -> Literal["workspace", "platform"] | None:
    """Count one essential call against the workspace's own allowance for that
    surface and against the platform cap. None when both had room; otherwise
    which one refused, having counted nothing against either. Both are checked
    before either is counted, so a workspace refused its own allowance does not
    use up the platform's, and a call the platform refuses does not use up the
    workspace's. A check then a count, as in `spend_daily_allowance`."""
    identifier = str(organization_id)
    if await limiter.is_limited(identifier, tenant=organization_id):
        return "workspace"
    if await essential_platform_daily_limiter.is_limited(PLATFORM_IDENTIFIER):
        return "platform"
    await limiter.record(identifier, tenant=organization_id)
    await essential_platform_daily_limiter.record(PLATFORM_IDENTIFIER)
    return None


async def rate_limit_health() -> dict:
    """Every limiter's state, for `/health/ready`."""
    reports = [await limiter.health() for limiter in ALL_LIMITERS]
    return {"ok": not any(r["degraded"] for r in reports), "limiters": reports}


async def close_all_limiters() -> None:
    """Close every limiter's connection pool, on app shutdown.

    Without this the process exits with an open asyncio pool and redis-py logs
    an "unclosed client" warning — noise that trains an operator to ignore
    shutdown logs, which is where a real failure would appear.
    """
    for limiter in ALL_LIMITERS:
        await limiter.close()
