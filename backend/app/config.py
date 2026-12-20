import json
import logging
import math
from functools import lru_cache
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

#: The value `.env.example` ships with and the default below. The repository
#: is public, so anyone can sign a token with it (`SA-04`).
PLACEHOLDER_JWT_SECRET = "change-me-in-production"
#: HS256 signs with the secret itself; under 32 bytes it can be brute-forced.
MIN_JWT_SECRET_BYTES = 32


log = logging.getLogger(__name__)

PRICE_KEYS = frozenset({"input_per_1m", "output_per_1m", "cache_write_per_1m", "cache_read_per_1m"})


def parse_model_pricing(raw: str) -> dict[str, dict[str, float]]:
    """Strict parse of AI_MODEL_PRICING into {model: {rate: dollars per 1M
    tokens}}. Empty is valid (every model unpriced, AI-17); anything malformed
    raises ValueError with a short message that never echoes the whole value.
    Runtime code uses load_model_pricing(), which never raises."""
    if not raw or not raw.strip():
        return {}
    try:
        data = json.loads(raw)
    except ValueError as exc:
        raise ValueError("AI_MODEL_PRICING is not valid JSON") from exc
    if not isinstance(data, dict):
        raise ValueError("AI_MODEL_PRICING must be a JSON object keyed by model id")
    return {model: _parse_price_entry(model, entry) for model, entry in data.items()}


def _parse_price_entry(model: str, entry: object) -> dict[str, float]:
    if not isinstance(entry, dict):
        raise ValueError(f"AI_MODEL_PRICING entry for {model!r} must be an object")
    for required in ("input_per_1m", "output_per_1m"):
        # A missing side would otherwise price that side at $0.
        if required not in entry:
            raise ValueError(f"AI_MODEL_PRICING entry for {model!r} is missing {required}")
    rates: dict[str, float] = {}
    for key, price in entry.items():
        if key not in PRICE_KEYS:
            raise ValueError(
                f"AI_MODEL_PRICING entry for {model!r} has unknown key {key!r}; "
                f"allowed: {', '.join(sorted(PRICE_KEYS))}"
            )
        if isinstance(price, bool) or not isinstance(price, int | float):
            raise ValueError(f"AI_MODEL_PRICING {model!r}.{key} must be a number")
        if not math.isfinite(price) or price < 0:
            raise ValueError(f"AI_MODEL_PRICING {model!r}.{key} must not be negative")
        rates[key] = float(price)
    return rates


#: `.problem`: why the configured price table was refused, or None when it is fine.
#: /health/ready reports it. A wrong price must not stop the API booting
#: (AI-20, INF-9) — every model is simply unpriced (cost_usd NULL, AI-17) — but
#: it must not stay quiet either (CFG-5).
class _PricingStatus:
    problem: str | None = None


pricing_status = _PricingStatus()


def load_model_pricing(raw: str) -> dict[str, dict[str, float]]:
    """parse_model_pricing that never raises: a malformed table is logged at
    ERROR with the reason (not the value), flagged for /health/ready, and
    treated as empty."""
    try:
        prices = parse_model_pricing(raw)
    except ValueError as exc:
        pricing_status.problem = str(exc)
        log.exception("%s; every model will be recorded as unpriced", exc)
        return {}
    return prices


def _checked_pricing_setting(raw: str) -> str:
    """The setting's value, or "{}" when it is malformed. Resets the flag, so
    it describes the Settings most recently built (a later load_model_pricing
    of the normalised value must not clear it)."""
    pricing_status.problem = None
    load_model_pricing(raw)
    return raw if pricing_status.problem is None else "{}"


class Settings(BaseSettings):
    # `hide_input_in_errors`: a failed validator otherwise prints the whole
    # input, every secret and the database URL with its password, into the
    # startup log that Render keeps for each failed deploy.
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)

    app_name: str = "Avora"
    database_url: str = "postgresql+asyncpg://igcse:igcse@localhost:5432/igcse"

    @field_validator("database_url")
    @classmethod
    def _force_asyncpg(cls, v: str) -> str:
        # Hosting providers (e.g. Render) hand out postgres:// URLs; the async
        # SQLAlchemy engine needs the asyncpg driver spelled out.
        if v.startswith("postgres://"):
            return v.replace("postgres://", "postgresql+asyncpg://", 1)
        if v.startswith("postgresql://"):
            return v.replace("postgresql://", "postgresql+asyncpg://", 1)
        return v

    #: Connections one process may hold: `db_pool_size` kept open, up to
    #: `db_max_overflow` more under load. Every process (each API instance, a
    #: separate worker, and the old and new instance overlapping during a
    #: deploy) holds its own, so the sum must stay under the plan's limit:
    #: Render's Basic-256mb allows 100, 10 of them reserved (render.com compute
    #: plans, read 19 October 2026). 20 each leaves room for four processes.
    #: SQLAlchemy's own default was 15 for the API and its worker together,
    #: which 60 students handing in at once would run out of (`DB-01`).
    db_pool_size: int = 10
    db_max_overflow: int = 10
    #: A fresh connection per checkout, no pool. Only for the test suite run on
    #: Postgres: each test has its own event loop, and an asyncpg connection
    #: pooled on one loop fails on the next. Never set in production.
    db_null_pool: bool = False

    jwt_secret: str = PLACEHOLDER_JWT_SECRET
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 30
    #: A sign-in nobody uses for this long ends; each use of it restarts the count.
    refresh_token_expire_days: int = 7
    #: However often it is used, a sign-in ends this long after the password was
    #: typed, so a stolen session cannot be kept alive for ever (`SA-11`).
    refresh_session_max_days: int = 30
    #: A refresh token is single-use. A browser that fires several requests at
    #: once refreshes several times with the same cookie, so the token just
    #: replaced is still accepted for this long. Past it, a replay means two
    #: parties hold the token, and that sign-in is ended for both.
    refresh_reuse_grace_seconds: int = 30
    #: How long a browser that signed in stays "known" to that account. A known
    #: browser has its own failed-sign-in allowance, so a stranger typing wrong
    #: passwords cannot lock its owner out (`SA-06`).
    known_device_days: int = 90
    anthropic_api_key: str | None = None
    #: The default every surface inherits when its own model is left blank, and
    #: the one line that moves the blank-model surfaces at once (task 3.2,
    #: AV-124).
    #:
    #: Sonnet since October 2026, by the owner's decision ("ill use sonnet not
    #: opus", 11 October 2026). That supersedes the half of AV-124 that put the
    #: judgement surfaces (marking, extraction, booklet, syllabus, readiness,
    #: plan weighting) on Opus: the owner judged Opus's estimated cost per
    #: student too high. UNMEASURED: nobody has compared Sonnet's marks with
    #: Opus's on real papers. The first rehearsal with real papers is where that
    #: is looked at; going back is this one line, or ANTHROPIC_MODEL in the
    #: environment, with a cost somebody chose.
    #:
    #: Checked against Anthropic's model page on 13 October 2026: the id is
    #: valid, and its output limit (128K tokens) is well above the largest
    #: answer any surface asks for (marking, 32,000).
    anthropic_model: str = "claude-sonnet-5"

    @field_validator("anthropic_model")
    @classmethod
    def _blank_anthropic_model_is_the_default(cls, v: str) -> str:
        # `ANTHROPIC_MODEL=` with nothing after it reads as "", and "" went to
        # the provider as the model id for every surface that follows this
        # default, marking included. Blank means "the default" here, the same
        # thing a blank per-surface model means, rather than a failed start:
        # a bad AI setting must never block startup (AI-20).
        return v.strip() or cls.model_fields["anthropic_model"].default

    # Google Gemini. **No surface routes here as of task 3.2** (AV-124) — these
    # two settings and the client in services/ai.py are kept, unused, because
    # the plan says to keep them: retiring a provider is a routing decision, and
    # deleting the code path in the same change would make going back a rewrite
    # rather than a config edit. Unset -> any surface pointed back at gemini
    # fails with a clear "not configured" error; the rest of the app keeps
    # working.
    gemini_api_key: str | None = None
    # Placeholder default. The real model id is owner-supplied: set GEMINI_MODEL
    # in the environment. Never hardcode a marketing name here.
    gemini_model: str = "gemini-2.5-pro"
    # Per-surface model routing (see services/ai.py resolve_surface). Provider
    # is "anthropic" or "gemini"; leaving the model blank uses that provider's
    # default model above.
    #
    # Task 3.2 retired Gemini from every surface **in one change** (AV-124),
    # rather than letting each task flip the surface it happened to touch — a
    # half-migrated table here is worse than the Gemini routing it replaces,
    # because nothing signals which surfaces have already moved.
    #
    # Two shapes below, and the difference is deliberate. A **blank** model
    # inherits `anthropic_model`, so the judgement surfaces — marking,
    # extraction, booklet, syllabus, readiness, plan weighting — move together
    # whenever that default moves. An **explicit** model pins a surface that
    # diverges on purpose, and a pin has to be edited by hand to change. Blank
    # is not "unset": it is a statement that this surface follows the default.
    #
    # Since the default itself became Sonnet (October 2026, see
    # `anthropic_model`), both shapes resolve to the same model today. The pins
    # are kept, and their comments still say "Opus", because what they guard
    # against is unchanged: the day the default moves to a dearer model again,
    # the pinned surfaces must not move with it.
    ai_marking_provider: str = "anthropic"
    ai_marking_model: str = ""
    # Whether a confident, scheme-backed AI mark counts with no tutor step
    # (AI-11). Off by default since the beta (owner, 12 December 2026): every
    # AI mark is still drafted and pre-filled, but it waits in the tutor's
    # queue and counts only when they sign the work off. Defaulted here rather
    # than in render.yaml because the live service does not read most of that
    # file's settings. Turn it on only once tutors agree with the AI's marks.
    marking_auto_finalize: bool = False
    ai_extraction_provider: str = "anthropic"
    ai_extraction_model: str = ""
    # Reading a booklet's table of papers: extraction work, so it follows the
    # same blank-model default as extraction itself.
    ai_booklet_provider: str = "anthropic"
    ai_booklet_model: str = ""
    # Anthropic since task 2.3 (AV-124): the chapter-tree prompt is a
    # structure-and-judgement job, not bulk transcription, and the model left
    # blank inherits `anthropic_model` above.
    ai_syllabus_provider: str = "anthropic"
    ai_syllabus_model: str = ""
    # Sonnet, pinned: prose written from data the platform already computed, not
    # a judgement about a student's work. Pinned rather than blank so a later
    # bump of `anthropic_model` does not silently move it back onto Opus.
    ai_reports_provider: str = "anthropic"
    ai_reports_model: str = "claude-sonnet-5"
    ai_readiness_provider: str = "anthropic"
    ai_readiness_model: str = ""
    ai_class_brief_provider: str = "anthropic"
    ai_class_brief_model: str = "claude-sonnet-5"
    # The stored narrative (services/narrative.py) is a report-shaped paragraph,
    # so it is pinned to Sonnet with reports and the class brief.
    ai_narrative_provider: str = "anthropic"
    ai_narrative_model: str = "claude-sonnet-5"
    # Condensing a tutor's marking rules (task 3.2c): a short summarisation of
    # text a human wrote, not a judgement about a student's work. Pinned to
    # Sonnet with the other prose surfaces, and for the same reason — a later
    # bump of `anthropic_model` must not silently move it onto Opus.
    ai_marking_rules_provider: str = "anthropic"
    ai_marking_rules_model: str = "claude-sonnet-5"
    # Tagging a settled submission's lost-marks questions (task 4.2). Sonnet,
    # pinned — and it is the one surface here pinned on **cost** rather than on
    # what kind of judgement it makes.
    #
    # By the rule above it would take the blank default and follow
    # `anthropic_model` (Opus when this was written), because it is a judgement
    # about a student's work. That is where it started. But it is the most
    # frequent model call in the product: one per settled submission, for every
    # student, forever — where marking is one per submission *that needs
    # marking*, and a tutor finalizing the review queue reaches no model at all.
    # The judgement is also narrow: pick from a list of five or so tutor-written
    # words, given text the marking model already produced. No pages, no mark
    # scheme, no marks to decide.
    #
    # Pinned rather than blank so a later bump of `anthropic_model` cannot
    # silently move the product's highest-volume call back onto its most
    # expensive model. If tagging quality turns out to need Opus, that is a
    # one-line change with a cost somebody chose.
    ai_mistake_tagging_provider: str = "anthropic"
    ai_mistake_tagging_model: str = "claude-sonnet-5"
    # Weighting chapters for the teaching plan (task 6.3): a judgement over a
    # syllabus and a tutor's guidance document. Blank so it follows
    # `anthropic_model` with the other judgement surfaces, wherever that points.
    # It runs once per plan draft, not per student, so it is not the surface
    # whose cost decides which model the default should be.
    ai_plan_weighting_provider: str = "anthropic"
    ai_plan_weighting_model: str = ""
    # How long one Anthropic HTTP request may sit silent (httpx read timeout) —
    # the SDK default, written down because it was implicit: a hung call held
    # the only worker for ~half an hour once the SDK's two retries were added.
    # Connect stays at a fixed 5s in services/ai.py: a host that will not accept
    # a connection is down, and waiting longer does not help it.
    ai_request_timeout_seconds: float = 600.0
    # Retries the SDK makes on a connection error, 429 or 5xx. One, not the SDK
    # default of two: each retry of a marking call can run for the whole request
    # timeout, and the worker retries a failed job itself after a backoff
    # (unless the failure is one a retry cannot fix, workers/jobs.py). The
    # SDK retries only *before the response starts*; a failure partway through a
    # streamed answer is not retried by the SDK at all, only by the job's own
    # retry.
    ai_max_retries: int = 1
    # Total wall-clock cap on one structured AI call (marking, extraction,
    # readiness...), retries included (services/ai.py). The two settings above
    # bound a single silent request; this bounds the call, so a stream that
    # keeps trickling bytes cannot hold the worker, which shares the API's event
    # loop, indefinitely. UNMEASURED: nobody has timed a real 32,000-token
    # marking answer yet. 840 is deliberately under the worker's 900s
    # JOB_STALL_SECONDS so a capped call ends as a clear timeout before the
    # worker is reported hung. Revisit after the first rehearsal with real papers.
    # The worker's own limit on a job follows this number (this plus a margin,
    # workers/jobs.py:job_timeout_seconds), so raising it here is enough.
    ai_call_timeout_seconds: float = 840.0
    # The cap for the two calls the app cannot move on without: reading a
    # syllabus and weighting a teaching plan (`ai.ESSENTIAL_SURFACES`, owner
    # 5 Nov 2026). They ask for the model's whole answer length, and 128,000
    # tokens does not fit in 840 seconds. 45 minutes. Never below
    # `ai_call_timeout_seconds` (checked below): an essential call must not
    # get less time than an ordinary one. Their jobs' time limit is this plus
    # JOB_TIMEOUT_MARGIN_SECONDS (workers/handlers.py), so the AI deadline
    # always ends first, and the orphan sweep waits for the longest job limit,
    # so raising this also slows crash recovery for every job type.
    # UNMEASURED: nobody has timed a real 128,000-token answer.
    ai_essential_call_timeout_seconds: float = 2700.0
    # The same cap for short plain-text calls: the stored narrative and the class
    # brief, a few hundred tokens each. Much lower because the class brief runs
    # inside a web request that holds a database session for the whole wait; two
    # minutes is already generous for 400 tokens. A longer plain-text call (the
    # report writer, run in a background job) passes `ai_call_timeout_seconds`
    # instead.
    ai_text_call_timeout_seconds: float = 120.0
    # Per-token prices used to estimate ai_usage_events.cost_usd, as JSON:
    # {"<model id>": {"input_per_1m": 3.0, "output_per_1m": 15.0}}, plus optional
    # "cache_write_per_1m" / "cache_read_per_1m"; without them cache tokens are unpriced. Deliberately
    # empty by default — a model with no entry records cost_usd = NULL rather
    # than a guessed figure (see services/ai.py model_pricing()).
    ai_model_pricing: str = "{}"

    @field_validator("ai_model_pricing")
    @classmethod
    def _pricing_table_is_well_formed(cls, v: str) -> str:
        # A wrong value does not stop startup (AI-20, INF-9): it is normalised
        # to empty, logged at ERROR and flagged on /health/ready (CFG-5).
        return _checked_pricing_setting(v)

    # Readiness Engine v2 is now what the readiness UI/API serve. This is the
    # kill switch, not a shadow flag: turning it off stops v2 runs being
    # enqueued, and since 5.3b deleted v1 there is nothing behind it — every
    # score freezes at its last snapshot and a subject without one shows "not
    # enough data yet". Kept under its original name so an existing
    # deployment's env var keeps working.
    readiness_v2_shadow_enabled: bool = True
    # Readiness v2 synthesis is an expensive AI call, and auto-marking can
    # finalize a burst of submissions in seconds. Triggers for the same
    # (student, subject) collapse into one run scheduled this many seconds
    # after the first trigger in the burst — see
    # readiness_v2_ai.enqueue_readiness_v2_debounced().
    readiness_v2_coalesce_seconds: int = 600
    # The precomputed narrative (services/narrative.py) adds a recurring model
    # call proportional to evidence volume. This is its kill switch: off stops
    # new narratives being enqueued (class triggers and the weekly parent sweep)
    # while leaving every stored narrative readable — instant rollback, no
    # deploy. Default on.
    narrative_enabled: bool = True
    # How stale a parent narrative may get before the weekly sweep refreshes it.
    narrative_parent_max_age_days: int = Field(default=7, ge=1)
    # The sweep re-enqueues itself this far out; a failed sweep costs one cycle
    # and self-corrects on the next.
    # ge=1: at zero or negative the successor is already due on arrival and the
    # sweep re-arms itself continuously, spinning the worker.
    narrative_sweep_interval_hours: int = Field(default=24, ge=1)
    # How often the past-paper-phase sweep looks for classes whose phase has
    # opened (AV-31). Several times a day so a UTC-day boundary is caught
    # promptly; the sweep is idempotent, so frequency costs nothing. ge=1 for the
    # same reason as the narrative sweep: zero would respin the worker.
    past_paper_phase_sweep_interval_hours: int = Field(default=6, ge=1)
    # Most learners one sweep will enqueue. ge=1: at zero the sweep runs
    # forever and writes nothing. The cap exists so a first run against an
    # established installation drains over several cycles rather than spending
    # one AI call per learner in a single burst.
    narrative_sweep_max_students: int = Field(default=250, ge=1)
    # Extra delay on an evidence-triggered class narrative, on top of
    # readiness_v2_coalesce_seconds. The narrative is grounded in the v2
    # snapshot, so it must run *after* the debounced recompute has written one —
    # otherwise it describes pre-marking readiness and then looks fresh. This is
    # the margin for the run itself, not just for it becoming due.
    narrative_readiness_margin_seconds: int = 300
    # Lessons of an accepted plan count as taught once their local end has passed
    # (services/lesson_autorecord.py, AV-119). A kill switch, not a shadow flag:
    # off, the sweep keeps re-arming itself and records nothing, so turning it
    # back on needs no restart.
    lesson_autorecord_enabled: bool = True
    # How often the sweep runs, and so the lag between a lesson ending and it
    # being recorded; "behind" does not count a lesson inside that lag. ge=1: at
    # zero the successor is due on arrival and the sweep spins the worker.
    lesson_autorecord_interval_minutes: int = Field(default=15, ge=1)
    # The weekly send (services/weekly_send.py, task 8.2). A kill switch, not a
    # shadow flag: off, the sweep keeps re-arming itself and builds nothing, so
    # stored sends stay readable and turning it back on needs no restart.
    weekly_send_enabled: bool = True
    # How often the sweep looks for an organization whose week has closed, and so
    # the most a send can lag its chosen hour. ge=1: at zero the successor is due
    # on arrival and the sweep spins the worker.
    weekly_send_sweep_interval_minutes: int = Field(default=30, ge=1)
    # How long the build waits after the sweep asks the narrative writer to
    # refresh, so the paragraphs it copies are this week's.
    weekly_send_narrative_lead_minutes: int = Field(default=10, ge=0)
    # Messages sent at a moment rather than on an event — homework due tomorrow,
    # a lesson about to start, work waiting for review
    # (services/notifications/triggers.py, task 8.5). A kill switch: off, the
    # sweep keeps re-arming itself and sends nothing.
    message_triggers_enabled: bool = True
    # Five minutes, because the lesson reminder has a fifteen-minute window and
    # must be seen at least twice inside it. ge=1: zero would spin the worker.
    message_trigger_sweep_interval_minutes: int = Field(default=5, ge=1)
    # Google Classroom integration (see services/google_classroom.py). Both
    # unset -> the feature reports "not configured" everywhere and the app
    # runs fine without it, mirroring ANTHROPIC_API_KEY's graceful
    # degradation. From a Google Cloud project's OAuth 2.0 Client with the
    # Classroom + Drive (readonly) APIs enabled.
    google_client_id: str | None = None
    google_client_secret: str | None = None
    google_redirect_uri: str = "http://localhost:5173/settings/classroom/callback"
    # Encrypts stored Google refresh tokens at rest. Falls back to deriving a
    # key from JWT_SECRET when unset, so tokens are never stored in plaintext
    # even without extra config — set a dedicated value in production.
    google_token_encryption_key: str | None = None
    # Zoom and Google Meet attendance (task 7.3, AV-118; services/zoom.py,
    # services/google_meet.py). Unset -> that provider reports "not configured
    # yet" and nothing else is affected; a missing key never blocks startup
    # (`AI-20` style). The redirect URI is a *frontend* page: it must match the
    # one registered with the provider exactly, and the page hands the code to
    # the API with the tutor's own session. Meet uses its own Google client so
    # the dormant Classroom one is not disturbed. Refresh tokens are encrypted
    # with google_token_encryption_key (shared helper).
    zoom_client_id: str | None = None
    zoom_client_secret: str | None = None
    zoom_redirect_uri: str = "http://localhost:5173/tutor/settings/integrations/zoom/callback"
    google_meet_client_id: str | None = None
    google_meet_client_secret: str | None = None
    google_meet_redirect_uri: str = (
        "http://localhost:5173/tutor/settings/integrations/google_meet/callback"
    )
    upload_dir: str = "uploads"
    # "local" writes under upload_dir; "s3" targets any S3-compatible store
    # (AWS S3, Cloudflare R2, MinIO). Local is the default so development and
    # tests need no object store, and so a missing bucket cannot silently
    # become the production configuration. A Literal rather than a bare str:
    # a typo (e.g. "S3") must fail startup, not silently keep production on
    # the single-instance-pinning local disk this task exists to remove
    # (RISK-1).
    storage_backend: Literal["local", "s3"] = "local"
    s3_bucket: str = ""
    # Empty targets AWS itself. R2 and MinIO require their own endpoint.
    s3_endpoint_url: str = ""
    # "auto" is what R2 documents and is correct for a custom endpoint. AWS
    # itself rejects it — see the validator below, which requires a real region
    # when no endpoint is set rather than letting every request fail signing.
    s3_region: str = "auto"
    # None, not "": an empty string is a *present* credential as far as boto3 is
    # concerned, so it overrides the standard credential chain (env vars, shared
    # config, instance role) and every request then fails authentication.
    # Leaving these unset must mean "resolve them the normal way".
    s3_access_key_id: str | None = None
    s3_secret_access_key: str | None = None
    # Signed URLs are bearer credentials that cannot be revoked before they
    # expire, so the window is short by default (threat review F3). They are
    # minted only for tutor material — student submissions proxy through the
    # API so the ownership check runs on every view.
    signed_url_ttl_seconds: int = 300
    # The job worker runs inside the API process by default, which is the
    # deployment today. Task 1.3 (AV-82) also makes it runnable on its own
    # (`python -m app.workers`); set this false ONLY together with actually
    # running that service, since an API with no worker and no worker service
    # means marking, extraction, readiness and reports all stop with no error
    # anywhere — /health/ready reports `not_started`, which is the signal.
    run_worker_in_api: bool = True
    #: How many jobs one worker process runs at once (`CAP-2`). One job at a
    #: time marks about 170 hand-ins an hour at best, so a class handing in at
    #: a deadline waits hours for the last mark. Every slot holds a database
    #: connection only between its model calls (`db.release_connection`), so
    #: this sits well inside `db_pool_size`. One is the default and the only
    #: value used before October 2026; more is switched on deliberately, after
    #: the rehearsal shows it safe (`AV-85`). At most 8: the worker shares the
    #: API's pool (`db_pool_size` + `db_max_overflow`, 20), and a few handlers
    #: still hold a connection across slow outside calls (a WhatsApp send, a
    #: meeting provider fetch).
    worker_concurrency: int = Field(default=1, ge=1, le=8)

    # --- Redis (rate-limit counters only) ---------------------------------
    # Unset -> failed-login counters stay in process memory, which is correct at
    # one instance and is the local/test mode. Set it and every instance shares
    # one limit (task 1.4, AV-83). REDIS IS FOR RATE-LIMIT COUNTERS AND NOTHING
    # ELSE (E18): Postgres stays the source of truth for application state, and
    # a second use of Redis is its own decision. A configured-but-unreachable
    # Redis degrades to the in-process counter and raises an alarm rather than
    # blocking logins (threat review F4) — see services/rate_limit.py.
    redis_url: str | None = None
    # Deliberately sub-second: this bound sits in front of the login endpoint,
    # and a sick Redis must cost a request milliseconds before falling back, not
    # seconds. Two round trips per failed login, so the worst case a caller sees
    # is twice this — and only until the breaker opens.
    redis_timeout_seconds: float = 0.25
    cors_origins: str = "http://localhost:5173"

    # --- Notifications (task 8.1) ------------------------------------------
    # Every one of these is optional and the app boots without them (`INF-9`):
    # an unset channel reports "unconfigured" and notifications record that
    # status instead of failing. WhatsApp is the main channel, SMTP the fallback.
    app_base_url: str = "http://localhost:5173"
    whatsapp_access_token: str | None = None
    whatsapp_phone_number_id: str | None = None
    whatsapp_app_secret: str | None = None
    whatsapp_verify_token: str | None = None
    whatsapp_graph_version: str = "v21.0"
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_username: str | None = None
    smtp_password: str | None = None
    smtp_from: str | None = None
    smtp_starttls: bool = True
    # Implicit TLS from the first byte (port 465). Takes precedence over STARTTLS.
    smtp_use_tls: bool = False
    # Disable only for plain-HTTP local dev/tests; production (HTTPS) should keep this True.
    refresh_cookie_secure: bool = True

    #: Render sets `RENDER=true` in every service it runs. Read to decide
    #: whether a weak sign-in secret stops startup (below) and whether the API
    #: docs are published (`main.create_app`); nothing else branches on where
    #: the app runs. Another host would need the same two checks.
    render: bool = False

    #: The most one file-upload request may send, all files together
    #: (`app/body_limit.py`), and how many files one hand-in may carry. Sized for
    #: a whole past paper photographed page by page; each file is still held to
    #: 20 MB on its own (`services/storage.MAX_FILE_BYTES`).
    max_upload_request_mb: int = 150
    max_files_per_upload: int = 40

    #: What one workspace (organization) may do in a day, so an account nobody
    #: vetted cannot run up the AI bill, the disk or the messaging number
    #: (`SA-01`; tutor sign-up stays open, owner 2026-10-18). About three times
    #: a busy tutor's day with 40 students. Counted in the rate-limit store
    #: (`services/rate_limit.py`) per fixed 24-hour window — up to twice the
    #: figure across a window's edge, and reset on a restart while `REDIS_URL`
    #: is unset. Read at startup, so a change needs a restart.
    #:
    #: Marking has its own allowance, so a day of reports, summaries and
    #: progress recalculations cannot leave students' work unmarked; and one
    #: student's uploads are capped inside the workspace's, so one student
    #: cannot spend the tutor's.
    daily_marking_calls_per_workspace: int = 500
    daily_ai_calls_per_workspace: int = 500
    #: The essential surfaces (`ai.ESSENTIAL_SURFACES`) each have their own
    #: allowance instead of the general one, so a day of other AI work can never
    #: stop a tutor reading their syllabus or drafting their plan. Sized so a
    #: real tutor never meets them: they are abuse guards, not usage limits.
    daily_syllabus_ai_calls_per_workspace: int = 10
    daily_plan_ai_calls_per_workspace: int = 30
    #: Every workspace together, per day, for both essential surfaces. The
    #: per-workspace figures above do not bound the bill while sign-up is open,
    #: because each sign-up is a new workspace; this does. Reaching it logs an
    #: ERROR naming it, and the fix is to raise it.
    daily_essential_ai_calls_platform: int = 300
    daily_uploads_per_workspace: int = 200
    daily_uploads_per_student: int = 50
    daily_messages_per_workspace: int = 300

    @property
    def jwt_secret_is_weak(self) -> bool:
        """The placeholder, or too short to sign with. Reported by
        /health/ready; never the value itself."""
        secret = self.jwt_secret.strip()
        return secret == PLACEHOLDER_JWT_SECRET or len(secret.encode()) < MIN_JWT_SECRET_BYTES

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @model_validator(mode="after")
    def _redis_is_encrypted_off_box(self) -> "Settings":
        # A managed Redis URL carries its password inline, and `redis://` sends
        # that AUTH in cleartext (CWE-319). `Redis.from_url` will happily do it,
        # so the check has to be here.
        #
        # Loopback and single-label hosts are allowed: `redis://localhost` is a
        # developer's own machine, and `redis://redis:6379` is a service name on
        # a private container network (docker-compose.yml uses exactly that). A
        # dotted host or a bare IP is off-box, which is where cleartext stops
        # being defensible — and is also the only shape a hosting provider hands
        # out. Fail startup rather than let it work while leaking the credential.
        url = (self.redis_url or "").strip()
        if not url:
            return self
        # urlsplit rather than string surgery: it lowercases the scheme (so
        # `REDIS://` cannot slip past) and unwraps a bracketed IPv6 literal (so
        # `redis://:pw@[2001:db8::1]:6379` does not parse as the host `[2001`
        # and read as a dotless private name — which is a bypass of exactly the
        # check below).
        parts = urlsplit(url)
        if parts.scheme != "redis":
            return self
        host = (parts.hostname or "").lower()
        if host in {"localhost", "127.0.0.1", "::1", ""}:
            return self
        # A single-label host is a container/service name on a private network.
        # Anything dotted is IPv4 or DNS, anything with a colon is IPv6 — both
        # are off-box, which is where cleartext stops being defensible.
        if "." not in host and ":" not in host:
            return self
        raise ValueError(
            f"REDIS_URL points off-box ({host}) over cleartext redis://. "
            "Use rediss:// so the password in the URL is not sent in the clear."
        )

    @model_validator(mode="after")
    def _jwt_secret_is_real_on_render(self) -> "Settings":
        # With the public placeholder anyone can sign a token for any account
        # (`SA-04`). On the server that is refused at startup: the deploy fails
        # and Render keeps the previous one serving, rather than this one going
        # live forgeable. Checked first in /health/ready (#163), which read true
        # in production before this was switched on. Local development keeps
        # working from `.env.example`; `/health/ready` still says 503 there.
        # No override: the fix for a weak secret is a real one, the same click.
        if self.render and self.jwt_secret_is_weak:
            raise ValueError(
                "JWT_SECRET is the public placeholder or shorter than 32 bytes. Set a "
                "random value of at least 32 bytes before this server can start."
            )
        return self

    @model_validator(mode="after")
    def _redis_timeout_is_sane(self) -> "Settings":
        # Zero or negative makes every Redis call time out instantly, which
        # looks exactly like a permanent outage: the limiter would degrade to
        # per-instance counting on a config typo and only say so in
        # /health/ready. Fail startup instead.
        if not 0 < self.redis_timeout_seconds <= 5:
            raise ValueError("REDIS_TIMEOUT_SECONDS must be between 0 and 5")
        return self

    @model_validator(mode="after")
    def _ai_limits_are_sane(self) -> "Settings":
        # Zero or negative would make every AI call fail instantly with a
        # timeout, which reads as "the AI is down" rather than a config typo.
        if (
            min(
                self.ai_request_timeout_seconds,
                self.ai_call_timeout_seconds,
                self.ai_text_call_timeout_seconds,
            )
            <= 0
        ):
            raise ValueError(
                "AI_REQUEST_TIMEOUT_SECONDS, AI_CALL_TIMEOUT_SECONDS and "
                "AI_TEXT_CALL_TIMEOUT_SECONDS must be above 0"
            )
        if self.ai_max_retries < 0:
            raise ValueError("AI_MAX_RETRIES must be 0 or more")
        # Checked on its own so the message names it. Below the normal deadline
        # would give the longest calls the least time, the opposite of why it
        # exists.
        # NaN compares false to everything, so it would pass both checks
        # below; infinity would give an essential call no deadline at all.
        if not math.isfinite(self.ai_essential_call_timeout_seconds):
            raise ValueError("AI_ESSENTIAL_CALL_TIMEOUT_SECONDS must be a finite number")
        if self.ai_essential_call_timeout_seconds <= 0:
            raise ValueError("AI_ESSENTIAL_CALL_TIMEOUT_SECONDS must be above 0")
        if self.ai_essential_call_timeout_seconds < self.ai_call_timeout_seconds:
            raise ValueError(
                "AI_ESSENTIAL_CALL_TIMEOUT_SECONDS must not be below AI_CALL_TIMEOUT_SECONDS"
            )
        return self

    @model_validator(mode="after")
    def _s3_backend_is_configured(self) -> "Settings":
        # Fail startup rather than let the first real request fail confusingly
        # against an empty bucket name or an unsignable region.
        if self.storage_backend != "s3":
            return self
        if not self.s3_bucket:
            raise ValueError("S3_BUCKET is required when STORAGE_BACKEND=s3")
        # "auto" is an R2-ism. Against AWS (no custom endpoint) it is not a real
        # region and every signed request fails, which is a confusing way to
        # discover a one-word config mistake.
        if not self.s3_endpoint_url and self.s3_region == "auto":
            raise ValueError(
                "S3_REGION must name a real AWS region (e.g. eu-west-2) when "
                "S3_ENDPOINT_URL is unset; 'auto' is only valid for R2"
            )
        if not 0 < self.signed_url_ttl_seconds <= 3600:
            # Zero or negative mints URLs that are already expired; an
            # over-long one keeps an unrevocable bearer credential alive far
            # past the window threat review F3 asks for.
            raise ValueError("SIGNED_URL_TTL_SECONDS must be between 1 and 3600")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
