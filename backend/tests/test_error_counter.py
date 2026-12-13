"""T-071: the server-error count the uptime monitor alerts on.

A crash on one page used to be noticed only when a tutor complained. These pin
that every server error is counted, that the health checks are not, that old
errors age out, and that /health/ready reports the count and nothing else.
"""

import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from httpx import ASGITransport, AsyncClient

from app import error_counter
from app.main import _request_context


@pytest.fixture(autouse=True)
def _fresh_count():
    error_counter.reset()
    yield
    error_counter.reset()


def _app_with_failing_routes() -> FastAPI:
    """The real middleware in front of routes that fail on purpose."""
    app = FastAPI()
    app.middleware("http")(_request_context)

    @app.get("/boom")
    async def boom():
        raise RuntimeError("a bug in a page")

    @app.get("/five-hundred")
    async def five_hundred():
        return JSONResponse({"detail": "broken"}, status_code=500)

    @app.get("/not-set-up")
    async def not_set_up():
        return JSONResponse({"detail": "Classroom is not set up"}, status_code=503)

    @app.get("/api/v1/health/boom")
    async def health_boom():
        raise RuntimeError("a bug in a health check")

    @app.get("/fine")
    async def fine():
        return {"ok": True}

    @app.get("/api/v1/health/ready")
    async def ready():
        return JSONResponse({"status": "degraded"}, status_code=503)

    return app


async def _get(app: FastAPI, path: str):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        return await c.get(path)


async def test_an_unhandled_error_is_counted():
    app = _app_with_failing_routes()
    with pytest.raises(RuntimeError):
        await _get(app, "/boom")
    assert error_counter.server_errors_recently() == 1


async def test_a_returned_server_error_is_counted():
    app = _app_with_failing_routes()
    assert (await _get(app, "/five-hundred")).status_code == 500
    assert error_counter.server_errors_recently() == 1


async def test_a_feature_that_is_not_set_up_is_not_counted():
    """A deliberate 503 is not a crash; alerting on it would be noise."""
    app = _app_with_failing_routes()
    assert (await _get(app, "/not-set-up")).status_code == 503
    assert error_counter.server_errors_recently() == 0


async def test_a_crash_in_a_health_check_is_left_to_the_outage_check():
    app = _app_with_failing_routes()
    with pytest.raises(RuntimeError):
        await _get(app, "/api/v1/health/boom")
    assert error_counter.server_errors_recently() == 0


async def test_a_full_connection_pool_is_counted():
    """Users were turned away, so this 503 is one we want to hear about."""
    from sqlalchemy.exc import TimeoutError as PoolTimeoutError

    from app.main import _busy

    app = FastAPI()
    app.middleware("http")(_request_context)
    app.add_exception_handler(PoolTimeoutError, _busy)

    @app.get("/busy")
    async def busy():
        raise PoolTimeoutError("pool exhausted")

    assert (await _get(app, "/busy")).status_code == 503
    assert error_counter.server_errors_recently() == 1


async def test_a_good_answer_is_not_counted():
    app = _app_with_failing_routes()
    assert (await _get(app, "/fine")).status_code == 200
    assert error_counter.server_errors_recently() == 0


async def test_the_health_check_saying_degraded_is_not_counted():
    """Otherwise every monitor check during an outage would add an error, and
    the error alert would keep itself open."""
    app = _app_with_failing_routes()
    assert (await _get(app, "/api/v1/health/ready")).status_code == 503
    assert error_counter.server_errors_recently() == 0


def test_errors_older_than_the_window_age_out(monkeypatch):
    now = [1_000.0]
    monkeypatch.setattr(error_counter.time, "monotonic", lambda: now[0])
    error_counter.record_server_error()
    now[0] += error_counter.WINDOW_SECONDS - 1
    error_counter.record_server_error()
    assert error_counter.server_errors_recently() == 2
    now[0] += 2
    assert error_counter.server_errors_recently() == 1


def test_a_flood_of_errors_is_capped_not_unbounded():
    for _ in range(error_counter.MAX_REMEMBERED + 50):
        error_counter.record_server_error()
    assert error_counter.server_errors_recently() == error_counter.MAX_REMEMBERED


async def test_readiness_reports_the_count_and_nothing_else(client):
    error_counter.record_server_error()
    error_counter.record_server_error()
    body = (await client.get("/api/v1/health/ready")).json()
    assert body["errors"] == {"server_errors_last_15_min": 2}
