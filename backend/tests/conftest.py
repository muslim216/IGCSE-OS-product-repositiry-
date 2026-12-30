import os

# Configure the app for tests BEFORE any app module is imported.
import tempfile

# SQLite in memory is the default and stays the default: the suite is fast,
# needs no service, and QA-11 covers migrations separately. TEST_DATABASE_URL
# overrides it for the tests that are meaningless on SQLite — the multi-worker
# claim tests need real `FOR UPDATE SKIP LOCKED`, which SQLite silently drops
# (task 1.3, AV-82).
#
# Be clear about the blast radius: this sets DATABASE_URL process-wide, so
# TEST_DATABASE_URL points the WHOLE run at that database, not just the
# Postgres-only tests. What keeps everything else on SQLite is selecting only
# those tests — which is what CI does (`pytest tests/test_worker_concurrency.py`
# in the migrations job). Setting it for a full run is supported but means
# every test runs against that database, so point it at a throwaway one.
os.environ["DATABASE_URL"] = os.environ.get("TEST_DATABASE_URL", "sqlite+aiosqlite:///:memory:")
# The whole suite on a disposable Postgres (CI's "Backend tests (Postgres)"):
# TEST_DATABASE_THROWAWAY=1 says the database may be emptied after every test.
# Without it a TEST_DATABASE_URL run never deletes anything (see `_db_schema`).
# Each test has its own event loop, so no connection may outlive one: no pool.
os.environ["DB_NULL_POOL"] = str(
    os.environ.get("TEST_DATABASE_THROWAWAY") == "1"
    and os.environ["DATABASE_URL"].startswith("postgresql")
).lower()
os.environ["JWT_SECRET"] = "test-secret-key-0123456789-abcdefghijklmnop"
os.environ["UPLOAD_DIR"] = tempfile.mkdtemp(prefix="igcse-test-uploads-")
os.environ["REFRESH_COOKIE_SECURE"] = "false"
# As the live app runs: a tutor signs off every mark. AI-11's auto-finalize path
# stays built and must keep working for the day it is switched back on, so tests
# of it ask for it by name (`marks_count_at_once`).
os.environ["MARKING_AUTO_FINALIZE"] = "false"
# A shell on Render has RENDER=true, which makes a weak sign-in secret stop
# startup; the suite builds settings with short test secrets of its own.
os.environ.pop("RENDER", None)

import contextlib
import functools

import bcrypt
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.engine import make_url

from app.config import get_settings
from app.db import engine
from app.main import app
from app.models import AssignmentQuestion, Base, QuestionTopic, Topic
from app.services import storage
from app.services.ai import AiProvider, AiResponse
from app.workers.jobs import process_one_job
from tests.factories import subject_defaults

#: Whether this run is against the disposable in-memory SQLite. Guards the
#: destructive schema teardown in `_db_schema`, which must never drop tables in
#: a real database. Read at fixture time, so it sits below the imports rather
#: than in the env block above.
_USING_THROWAWAY_SQLITE = "TEST_DATABASE_URL" not in os.environ
#: The whole suite on a disposable Postgres, emptied after every test.
_THROWAWAY_POSTGRES = os.environ["DB_NULL_POOL"] == "true"
# Emptying every table after each test is only ever meant for a database on
# this machine (CI's service container). A shared one is refused outright.
if _THROWAWAY_POSTGRES and make_url(os.environ["DATABASE_URL"]).host not in (
    "localhost",
    "127.0.0.1",
):
    raise RuntimeError("TEST_DATABASE_THROWAWAY=1 is only allowed for a Postgres on localhost")


# Passwords are hashed for real but cheaply. bcrypt's own default takes about a
# quarter of a second on purpose, and a test that signs up a tutor and two
# students pays it several times over: it was most of the suite's running time.
# The work factor is stored in each hash, so checking one is unchanged.
bcrypt.gensalt = functools.partial(bcrypt.gensalt, rounds=4)


def _fake_structured_complete(parsed, *, model: str = "test-model", tokens: int = 10):
    async def _call(**kwargs) -> AiResponse:
        return AiResponse(
            provider=AiProvider.anthropic,
            model=model,
            prompt_version="test",
            input_tokens=tokens,
            output_tokens=tokens,
            parsed=parsed,
        )

    return _call


@pytest.fixture
def marks_count_at_once(monkeypatch):
    """Marking with the tutor's check switched off, which the live app never
    does: a confident, scheme-backed mark is final as soon as it is made. For
    tests of that switch, and of what follows a settled mark, where it saves
    returning the work by hand. Opt in with
    `@pytest.mark.usefixtures("marks_count_at_once")`."""
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "marking_auto_finalize", True)


@pytest.fixture
def fake_ai():
    """Factory for a services.ai.structured_complete stand-in that skips the
    network and hands back `parsed` in the normalized AiResponse shape.
    Monkeypatch it over the *calling* module's name:

        monkeypatch.setattr(
            "app.services.marking.structured_complete", fake_ai(result)
        )
    """
    return _fake_structured_complete


@pytest.fixture
def no_ai_key(monkeypatch):
    """No provider key, so a seed that tried a model call would degrade rather than
    spend. Opt in with `pytestmark = pytest.mark.usefixtures("no_ai_key")`."""
    monkeypatch.setattr(get_settings(), "anthropic_api_key", "", raising=False)


class FakeSigningBackend(storage.LocalBackend):
    """A local backend that also mints signed URLs, standing in for S3 so the
    F3 serving split (proxy vs. signed redirect) can be tested without a real
    object store. Shared here rather than living in one test module, since
    both test_storage.py and test_homework.py need to swap it in — the same
    reason `fake_ai` above lives in conftest rather than one caller's file."""

    def get_signed_url(self, key, *, mime, filename, expires_in):
        return f"https://objects.example/{key}?sig=deadbeef&expires={expires_in}"


@pytest.fixture
def signing_storage(monkeypatch):
    backend = FakeSigningBackend()
    monkeypatch.setattr(storage, "get_storage", lambda: backend)
    return backend


@pytest.fixture
def login_window_that_cannot_roll_over(monkeypatch):
    """The login window is fixed to the clock, in Redis as well as in process. A
    test that straddles a 15-minute boundary has its failures split over two
    windows and never reaches the limit, as happened on CI at 13:30 one day.
    Applied before the first login, so the Redis store is built with it."""
    from app.services.rate_limit import login_limiter

    monkeypatch.setattr(login_limiter, "window_seconds", 10**9)
    monkeypatch.setattr(login_limiter.local, "window_seconds", 10**9)


@pytest.fixture(autouse=True)
async def _reset_login_limiter():
    """The failed-login counters are process-globals, so without this a test that
    submits bad passwords would leak its count into every later test.

    Resets *whichever store is active* (task 1.4, AV-83), not just the in-process
    dict. A test running against a real Redis would otherwise carry its counts
    into the next test through a store this fixture never touched, and a test
    that tripped the breaker would leave every later limiter call degraded —
    both of which fail somewhere other than where they were caused.

    Async, so the Redis flush runs on the test's own loop rather than a loop this
    fixture invented; the same reasoning as `_db_schema` below.
    """
    await _clear_limiters()
    yield
    await _clear_limiters()


async def _clear_limiters():
    from app.services.rate_limit import ALL_LIMITERS, RedisWindowStore, _Degradation

    for limiter in ALL_LIMITERS:
        limiter.local._hits.clear()
        limiter.degradation = _Degradation()
        limiter._local_unsynced.clear()
        url = (get_settings().redis_url or "").strip()
        if not url:
            continue
        # A store built and closed inside this call, NOT `limiter._redis()`.
        # That one caches its pool on a module-global limiter, so the pool would
        # be created on the first test's event loop and reused by every later
        # test on its own — `asyncio_default_fixture_loop_scope = "function"`
        # tears each of those down, and the next checkout fails with
        # "Event loop is closed" from inside this fixture, which is the worst
        # possible place to read a traceback from.
        # The module-global's own pool has to go too, not just be bypassed. The
        # CI slice that sets REDIS_URL drives the login endpoint through
        # `login_limiter`, which caches a real pool on the first test's event
        # loop; `asyncio_default_fixture_loop_scope = "function"` closes that
        # loop, and the next test's checkout fails with "Event loop is closed".
        # Clearing the counters while leaving the pool cached would fix the
        # counts and keep the crash.
        with contextlib.suppress(Exception):
            await limiter.close()
        store = RedisWindowStore(
            url,
            limit=limiter.limit,
            window_seconds=limiter.window_seconds,
            # The configured timeout, not a hardcoded one: an environment that
            # raised it for a slow Redis would otherwise have cleanup time out
            # and leak counters into the next test.
            timeout=get_settings().redis_timeout_seconds,
        )
        try:
            client = store.client()
            # By namespace prefix, because the keys are hashed and there is no
            # identifier list to delete by name. Scoped to this limiter's own
            # prefix, never FLUSHDB: a developer pointing REDIS_URL at a Redis
            # that holds anything else must not lose it.
            async for key in client.scan_iter(match=f"avora:rl:{limiter.purpose}:*", count=500):
                await client.delete(key)
        except Exception:  # noqa: BLE001
            # A stopped local Redis must not turn the whole suite red. The local
            # counter and the breaker were already reset above, which is what
            # isolates the tests that do not need Redis — mirroring the
            # production limiter, which falls back rather than raising (F4).
            pass
        finally:
            with contextlib.suppress(Exception):
                await store.close()


@pytest.fixture(autouse=True)
def _clean_pricing_flag():
    """config.pricing_status.problem is a process global; a test that sets it must not
    leave /health/ready returning 503 for the tests after it."""
    from app import config

    config.pricing_status.problem = None
    yield
    config.pricing_status.problem = None


@pytest.fixture(autouse=True)
def _fresh_in_flight_lock(monkeypatch):
    """The worker's in-flight lock is a process global, and an asyncio lock
    binds to the first event loop that waits on it. Production has one loop;
    every test has its own, so each gets its own lock."""
    import asyncio

    from app.workers import jobs

    monkeypatch.setattr(jobs, "_in_flight_lock", asyncio.Lock())


@pytest.fixture
def foreign_keys_unchecked():
    """For tests whose rows point at ids that do not exist, on purpose: the
    worker's give-up path, an unresolved topic id. SQLite runs with keys off;
    on Postgres this turns their checks off for the test's connections, so
    such a test keeps testing what it is about. Never for a test of a delete
    or of key order, where the check is the point (`RISK-3`)."""
    if not _THROWAWAY_POSTGRES:
        yield
        return
    from sqlalchemy import event

    def keys_off(dbapi_connection, _record):
        dbapi_connection.run_async(
            lambda conn: conn.execute("SET session_replication_role = replica")
        )

    event.listen(engine.sync_engine, "connect", keys_off)
    try:
        yield
    finally:
        event.remove(engine.sync_engine, "connect", keys_off)


#: For a test that simulates a race by writing from a second session while the
#: request under test holds the row lock: on Postgres that write waits for the
#: lock, correctly, and the test waits on itself until the statement timeout.
sqlite_only_race = pytest.mark.skipif(
    _THROWAWAY_POSTGRES,
    reason="simulates a race SQLite cannot have; on Postgres the row lock makes the rival wait",
)


@pytest.fixture(autouse=True)
async def _db_schema():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield
    # Only ever drop the throwaway in-memory SQLite schema. Against a real
    # database (TEST_DATABASE_URL) this teardown would drop every table after
    # every test — in CI's migrations job that means deleting the schema
    # Alembic just built and verified, and against any other Postgres someone
    # points this at, it is straightforward data loss. Postgres-only tests
    # clean up the rows they create instead; see tests/test_worker_concurrency.py.
    if _USING_THROWAWAY_SQLITE:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)
    elif _THROWAWAY_POSTGRES:
        # Emptied rather than dropped: one statement instead of rebuilding
        # eighty tables per test, and ids start again from 1 as on SQLite.
        tables = ", ".join(f'"{t.name}"' for t in Base.metadata.sorted_tables)
        async with engine.begin() as conn:
            await conn.exec_driver_sql(f"TRUNCATE {tables} RESTART IDENTITY CASCADE")


@pytest.fixture
async def client():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


@pytest.fixture
async def tutor(client):
    """A registered tutor with auth headers ready to use."""
    resp = await client.post(
        "/api/v1/auth/register/tutor",
        json={"name": "Test Tutor", "email": "tutor@example.com", "password": "password123"},
    )
    assert resp.status_code == 201, resp.text
    data = resp.json()
    return {
        "user": data["user"],
        "headers": {"Authorization": f"Bearer {data['tokens']['access_token']}"},
        "tokens": data["tokens"],
        # Not in the JSON body (SEC-2) — only ever available from the cookie.
        "refresh_token": resp.cookies.get("igcse_refresh"),
    }


# ---------------------------------------------------------------------------
# The homework pipeline's fixture chain.
#
# Shared here rather than in one test module, on the same reasoning as `fake_ai`
# above: three files now build a published assignment to submit against
# (test_homework.py, test_typed_answers.py, and the marking tests), and a copy
# per file is how they stop agreeing about what "a published assignment" is.
# ---------------------------------------------------------------------------

PDF_BYTES = b"%PDF-1.4 fake test pdf"
PNG_BYTES = b"\x89PNG\r\n\x1a\n fake test png"
#: A number of marks no integer column takes, so the write fails in the database.
TOO_BIG_TO_STORE = 10**30


@pytest.fixture
async def subject(client, tutor):
    from app.db import async_session
    from app.models import Subject

    async with async_session() as session:
        s = Subject(
            **await subject_defaults(session),
            exam_board="Edexcel IGCSE",
            code="4CH1",
            name="Chemistry",
            grade_scale="9-1",
        )
        session.add(s)
        await session.flush()
        t1 = Topic(subject_id=s.id, code="1.3", title="Atomic structure")
        t2 = Topic(subject_id=s.id, code="1.6", title="Ionic bonding")
        session.add_all([t1, t2])
        await session.commit()
        return {"id": s.id, "topic1": t1.id, "topic2": t2.id}


@pytest.fixture
async def group(client, tutor, subject):
    resp = await client.post(
        "/api/v1/groups",
        json={"name": "Chem Y10", "subject_id": subject["id"]},
        headers=tutor["headers"],
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


@pytest.fixture
async def student(client, tutor, group):
    invite = await client.post(f"/api/v1/groups/{group['id']}/invites", headers=tutor["headers"])
    assert invite.status_code == 201, invite.text
    resp = await client.post(
        "/api/v1/auth/register/student",
        json={
            "invite_code": invite.json()["code"],
            "name": "Sara",
            "email": "sara@example.com",
            "password": "password123",
        },
    )
    # Asserted, like its siblings below: a setup step that fails silently here
    # surfaces as a KeyError three frames away in whichever test happened to
    # use it (cubic).
    assert resp.status_code == 201, resp.text
    data = resp.json()
    return {
        "user": data["user"],
        "headers": {"Authorization": f"Bearer {data['tokens']['access_token']}"},
    }


@pytest.fixture
async def classified(client, tutor, subject):
    resp = await client.post(
        "/api/v1/classifieds",
        data={"title": "Atomic structure classified", "subject_id": str(subject["id"])},
        files={
            "file": ("classified.pdf", PDF_BYTES, "application/pdf"),
            "mark_scheme": ("ms.pdf", PDF_BYTES, "application/pdf"),
        },
        headers=tutor["headers"],
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def fake_extraction(subject):
    async def _fake(session, assignment):
        q1 = AssignmentQuestion(
            assignment_id=assignment.id,
            position=0,
            number="1",
            text_summary="Define an isotope",
            max_marks=2,
            has_mark_scheme=True,
        )
        q2 = AssignmentQuestion(
            assignment_id=assignment.id,
            position=1,
            number="2",
            text_summary="Explain ionic bonding in NaCl",
            max_marks=4,
            has_mark_scheme=False,
        )
        session.add_all([q1, q2])
        await session.flush()
        session.add(QuestionTopic(question_id=q1.id, topic_id=subject["topic1"]))
        session.add(QuestionTopic(question_id=q2.id, topic_id=subject["topic2"]))

    return _fake


@pytest.fixture
async def published_assignment(client, tutor, group, classified, subject, monkeypatch):
    monkeypatch.setattr("app.services.extraction._run_extraction", fake_extraction(subject))
    resp = await client.post(
        "/api/v1/assignments",
        json={
            "group_id": group["id"],
            "classified_id": classified["id"],
            "title": "HW1 — Atomic structure",
            "question_range": "Q1-2",
        },
        headers=tutor["headers"],
    )
    assert resp.status_code == 201, resp.text
    assignment = resp.json()
    assert assignment["status"] == "extracting"
    assert await process_one_job() is True

    # Successful extraction publishes automatically — students aren't blocked
    # on the tutor coming back for a second pass.
    detail = await client.get(f"/api/v1/assignments/{assignment['id']}", headers=tutor["headers"])
    assert detail.json()["status"] == "published"
    assert len(detail.json()["questions"]) == 2
    return detail.json()


#: How the PDF sandbox starts its child (`services/pdf_sandbox.py`): an isolated
#: interpreter, which finds `app` only through the installed package, never the
#: working directory. If that install points somewhere else (a stale editable
#: install from another checkout), every child runs that code, not this tree's,
#: and the booklet and sandbox tests fail or, worse, pass against the wrong code.
_ISOLATED_FIND_APP = (
    "import importlib.util as u; s = u.find_spec('app'); "
    "print(s.submodule_search_locations[0] if s and s.submodule_search_locations else '')"
)


def pytest_sessionstart(session):
    import subprocess
    import sys
    from pathlib import Path

    here = Path(__file__).resolve().parent.parent / "app"
    done = subprocess.run(
        [sys.executable, "-I", "-c", _ISOLATED_FIND_APP],
        capture_output=True,
        text=True,
        cwd=tempfile.gettempdir(),
        timeout=60,
        check=False,
    )
    found = done.stdout.strip()
    if not found or Path(found).resolve() != here.resolve():
        raise pytest.UsageError(
            "An isolated interpreter (`python -I`, how the PDF sandbox starts its child) "
            f"imports `app` from {found or 'nowhere'}, not from {here}. Install this "
            "checkout into the environment running the tests, from backend/: "
            "pip install --no-deps --no-build-isolation -e ."
        )
