"""One syllabus read at a time per workspace (T-028).

A read can now run for up to 45 minutes on the model's full answer length, so a
workspace may not start a second one while the first is still going: upload and
retry answer 409 until it finishes.

The check has to hold when two requests arrive together, so the route locks the
workspace's organization row (`SELECT ... FOR UPDATE`) before it looks.

What each test here can prove depends on the database:

- On SQLite (the default suite) `FOR UPDATE` is silently dropped, so nothing
  here can show the lock *serialising* two requests. What SQLite does prove is
  the behaviour one request at a time, the tenancy boundary, and that the route
  asks for the lock on the organization row before it reads the uploads
  (`test_the_workspace_is_locked_before_the_check`), which is the part a later
  edit could quietly break.
- Only Postgres proves the race itself:
  `test_two_uploads_at_the_same_moment_start_one_read` sends two at once and
  needs one 201 and one 409. It skips on SQLite rather than passing, because
  there it would race with no lock at all. CI's "Backend tests (Postgres)" job
  runs it.
"""

import asyncio
import os

import pytest
from sqlalchemy import event
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Session

from app.api import syllabus_uploads
from app.api.syllabus_uploads import SYLLABUS_BEING_READ_MESSAGE
from app.services import storage
from app.workers.jobs import process_one_job

API = "/api/v1/syllabus-uploads"
PDF_BYTES = b"%PDF-1.4 fake test syllabus pdf"


async def _post(client, who, title="Chemistry"):
    return await client.post(
        API,
        data={"title": title},
        files={"file": ("syllabus.pdf", PDF_BYTES, "application/pdf")},
        headers=who["headers"],
    )


async def _register(client, email: str) -> dict:
    resp = await client.post(
        "/api/v1/auth/register/tutor",
        json={"name": "Other", "email": email, "password": "password123"},
    )
    assert resp.status_code == 201, resp.text
    data = resp.json()
    return {
        "user": data["user"],
        "headers": {"Authorization": f"Bearer {data['tokens']['access_token']}"},
    }


@pytest.fixture
def reads_do_nothing(monkeypatch):
    async def _fake(session, upload):
        upload.draft = None

    monkeypatch.setattr("app.services.syllabus_extraction._run_extraction", _fake)


class _Unreadable(ValueError):
    #: A failure a retry cannot fix, so the job ends `failed` at once and
    #: nothing is left queued behind the upload.
    job_retryable = False


@pytest.fixture
def reads_fail(monkeypatch):
    async def _fail(session, upload):
        raise _Unreadable("unreadable")

    monkeypatch.setattr("app.services.syllabus_extraction._run_extraction", _fail)


@pytest.fixture
def reads_fail_then_retry(monkeypatch):
    """A failure the worker retries after its backoff: the upload shows
    `extraction_failed` while its job waits `pending` to run again."""

    async def _fail(session, upload):
        raise ValueError("the provider had a problem")

    monkeypatch.setattr("app.services.syllabus_extraction._run_extraction", _fail)


async def test_a_second_upload_while_one_is_being_read_is_refused(client, tutor):
    first = await _post(client, tutor)
    assert first.status_code == 201, first.text

    second = await _post(client, tutor, title="Physics")
    assert second.status_code == 409, second.text
    assert second.json()["detail"] == SYLLABUS_BEING_READ_MESSAGE


async def test_a_refused_upload_stores_nothing_and_queues_nothing(client, tutor):
    from sqlalchemy import func, select

    from app.db import async_session
    from app.models import Job, SyllabusUpload

    assert (await _post(client, tutor)).status_code == 201
    assert (await _post(client, tutor)).status_code == 409
    async with async_session() as session:
        assert await session.scalar(select(func.count(SyllabusUpload.id))) == 1
        assert await session.scalar(select(func.count(Job.id))) == 1


async def test_once_the_read_finishes_the_next_upload_goes_ahead(client, tutor, reads_do_nothing):
    assert (await _post(client, tutor)).status_code == 201
    assert await process_one_job() is True
    assert (await _post(client, tutor, title="Physics")).status_code == 201


async def test_a_retry_while_another_upload_is_being_read_is_refused(
    client, tutor, monkeypatch, reads_fail
):
    failed = await _post(client, tutor)
    assert failed.status_code == 201
    await process_one_job()
    await process_one_job()
    detail = await client.get(f"{API}/{failed.json()['id']}", headers=tutor["headers"])
    assert detail.json()["status"] == "extraction_failed"

    assert (await _post(client, tutor, title="Physics")).status_code == 201
    retry = await client.post(f"{API}/{failed.json()['id']}/retry", headers=tutor["headers"])
    assert retry.status_code == 409, retry.text
    assert retry.json()["detail"] == SYLLABUS_BEING_READ_MESSAGE
    # Refused means untouched: still failed, and still retryable later.
    detail = await client.get(f"{API}/{failed.json()['id']}", headers=tutor["headers"])
    assert detail.json()["status"] == "extraction_failed"


async def test_a_retry_with_nothing_else_being_read_goes_ahead(client, tutor, reads_fail):
    failed = await _post(client, tutor)
    await process_one_job()
    await process_one_job()
    retry = await client.post(f"{API}/{failed.json()['id']}/retry", headers=tutor["headers"])
    assert retry.status_code == 200, retry.text
    assert retry.json()["status"] == "extracting"


async def test_another_workspace_s_read_does_not_block_this_one(client, tutor):
    """Negative tenancy case: the lock and the check are per organization."""
    other = await _register(client, "other@example.com")
    assert (await _post(client, other)).status_code == 201

    mine = await _post(client, tutor)
    assert mine.status_code == 201, mine.text


async def test_another_workspace_s_read_does_not_block_a_retry_here(client, tutor, reads_fail):
    failed = await _post(client, tutor)
    await process_one_job()
    await process_one_job()
    other = await _register(client, "other@example.com")
    assert (await _post(client, other)).status_code == 201

    retry = await client.post(f"{API}/{failed.json()['id']}/retry", headers=tutor["headers"])
    assert retry.status_code == 200, retry.text


async def _status_of(client, tutor, upload_id: int) -> str:
    resp = await client.get(f"{API}/{upload_id}", headers=tutor["headers"])
    return resp.json()["status"]


async def test_an_upload_stuck_extracting_with_no_live_job_does_not_block(client, tutor):
    """A read whose job is over (its give-up step never ran, say) is not being
    read. Blocking on the status alone would lock the workspace out for good."""
    from sqlalchemy import update

    from app.db import async_session
    from app.models import Job, JobStatus

    stuck = await _post(client, tutor)
    assert stuck.status_code == 201
    async with async_session() as session:
        await session.execute(update(Job).values(status=JobStatus.failed))
        await session.commit()
    assert await _status_of(client, tutor, stuck.json()["id"]) == "extracting"

    second = await _post(client, tutor, title="Physics")
    assert second.status_code == 201, second.text


async def test_a_read_waiting_for_its_retry_still_blocks_an_upload(
    client, tutor, reads_fail_then_retry
):
    first = await _post(client, tutor)
    assert await process_one_job() is True
    # Shown as failed, but its job is queued to run again after the backoff.
    assert await _status_of(client, tutor, first.json()["id"]) == "extraction_failed"

    second = await _post(client, tutor, title="Physics")
    assert second.status_code == 409, second.text
    assert second.json()["detail"] == SYLLABUS_BEING_READ_MESSAGE


async def test_a_read_waiting_for_its_retry_refuses_a_manual_retry(
    client, tutor, reads_fail_then_retry
):
    """Otherwise the tutor's retry queues a second job for the same upload
    beside the one already waiting."""
    from sqlalchemy import func, select

    from app.db import async_session
    from app.models import Job

    first = await _post(client, tutor)
    assert await process_one_job() is True
    assert await _status_of(client, tutor, first.json()["id"]) == "extraction_failed"

    retry = await client.post(f"{API}/{first.json()['id']}/retry", headers=tutor["headers"])
    assert retry.status_code == 409, retry.text
    async with async_session() as session:
        assert await session.scalar(select(func.count(Job.id))) == 1


async def _detail_of(client, who, upload_id: int) -> dict:
    return (await client.get(f"{API}/{upload_id}", headers=who["headers"])).json()


async def test_a_stuck_read_says_so_and_can_be_retried(client, tutor):
    """Its job ended without reporting, so the page showed a spinner for good
    with no way out (T-031)."""
    from sqlalchemy import update

    from app.db import async_session
    from app.models import Job, JobStatus

    upload_id = (await _post(client, tutor)).json()["id"]
    assert (await _detail_of(client, tutor, upload_id))["read_in_progress"] is True
    live = await client.post(f"{API}/{upload_id}/retry", headers=tutor["headers"])
    assert live.status_code == 409, live.text

    async with async_session() as session:
        await session.execute(update(Job).values(status=JobStatus.failed))
        await session.commit()
    assert (await _detail_of(client, tutor, upload_id))["read_in_progress"] is False
    retry = await client.post(f"{API}/{upload_id}/retry", headers=tutor["headers"])
    assert retry.status_code == 200, retry.text
    assert retry.json()["read_in_progress"] is True


async def test_a_read_about_to_try_again_by_itself_says_so(client, tutor, reads_fail_then_retry):
    upload_id = (await _post(client, tutor)).json()["id"]
    assert await process_one_job() is True
    detail = await _detail_of(client, tutor, upload_id)
    assert (detail["status"], detail["read_in_progress"]) == ("extraction_failed", True)


async def test_the_automatic_second_try_leaves_a_corrected_draft_alone(client, tutor, monkeypatch):
    """The tutor fixed the draft by hand while the second try was waiting."""
    from app.db import async_session
    from app.models import SyllabusUpload, SyllabusUploadStatus
    from app.services import syllabus_extraction

    async def _must_not_run(session, upload):
        raise AssertionError("the read ran over the tutor's corrections")

    upload_id = (await _post(client, tutor)).json()["id"]
    async with async_session() as session:
        upload = await session.get(SyllabusUpload, upload_id)
        upload.status = SyllabusUploadStatus.review
        await session.commit()
        monkeypatch.setattr(syllabus_extraction, "_run_extraction", _must_not_run)
        await syllabus_extraction.extract_syllabus(session, {"syllabus_upload_id": upload_id})
        assert upload.status == SyllabusUploadStatus.review


async def test_a_read_that_ends_after_the_tutor_corrected_the_draft_is_dropped(
    client, tutor, monkeypatch, fake_ai
):
    """The page stays editable while the second try runs, and that can take most
    of an hour. What the tutor typed meanwhile must still be there after it."""
    from app.db import async_session
    from app.models import SyllabusUpload, SyllabusUploadStatus
    from app.services import syllabus_extraction
    from app.services.syllabus_extraction import (
        ExtractedChapter,
        ExtractedTopic,
        SyllabusExtractionResult,
    )

    upload_id = (await _post(client, tutor)).json()["id"]
    answer = fake_ai(
        SyllabusExtractionResult(
            exam_board="AI board",
            code="AI1",
            name="AI name",
            grade_scale="9-1",
            chapters=[
                ExtractedChapter(
                    code="1", title="One", topics=[ExtractedTopic(code="1.1", title="T")]
                )
            ],
        )
    )

    async def _answer_after_an_edit(**kwargs):
        async with async_session() as other:
            upload = await other.get(SyllabusUpload, upload_id)
            upload.status = SyllabusUploadStatus.review
            upload.draft = {"name": "The tutor's own"}
            await other.commit()
        return await answer(**kwargs)

    monkeypatch.setattr(syllabus_extraction, "structured_complete", _answer_after_an_edit)
    async with async_session() as session:
        await syllabus_extraction.extract_syllabus(session, {"syllabus_upload_id": upload_id})
        await session.commit()
    async with async_session() as session:
        upload = await session.get(SyllabusUpload, upload_id)
        assert upload.status == SyllabusUploadStatus.review
        assert upload.draft == {"name": "The tutor's own"}


async def test_another_workspace_s_queued_retry_does_not_block_this_one(
    client, tutor, reads_fail_then_retry
):
    """Negative tenancy case, for a live job rather than a status."""
    other = await _register(client, "other@example.com")
    assert (await _post(client, other)).status_code == 201
    assert await process_one_job() is True

    mine = await _post(client, tutor)
    assert mine.status_code == 201, mine.text


@pytest.mark.parametrize("route", ["upload", "retry"])
async def test_the_workspace_is_locked_before_the_check(client, tutor, reads_fail, route):
    """What SQLite can prove about the race: the route asks for a row lock on the
    organization, and asks before it reads the uploads. Without that order two
    requests on Postgres would both see nothing in progress."""
    if route == "retry":
        failed = await _post(client, tutor)
        await process_one_job()
        await process_one_job()

    seen: list = []

    def _record(state):
        seen.append(state.statement)

    event.listen(Session, "do_orm_execute", _record)
    try:
        if route == "upload":
            resp = await _post(client, tutor)
            assert resp.status_code == 201, resp.text
        else:
            resp = await client.post(f"{API}/{failed.json()['id']}/retry", headers=tutor["headers"])
            assert resp.status_code == 200, resp.text
    finally:
        event.remove(Session, "do_orm_execute", _record)

    compiled = [str(s.compile(dialect=postgresql.dialect())) for s in seen]
    lock_at = next(
        (
            i
            for i, sql in enumerate(compiled)
            if "FROM organizations" in sql and "FOR NO KEY UPDATE" in sql
        ),
        None,
    )
    check_at = next(
        (i for i, sql in enumerate(compiled) if "FROM jobs" in sql and "jobs.status IN" in sql),
        None,
    )
    assert lock_at is not None, "the organization row must be locked FOR NO KEY UPDATE"
    assert check_at is not None, "the route must look for a live read job"
    assert lock_at < check_at


@pytest.mark.skipif(
    not os.environ.get("TEST_DATABASE_URL", "").startswith("postgresql"),
    reason=(
        "needs real Postgres: SQLite drops FOR UPDATE, so two requests at once would "
        "race with no lock and this would prove nothing"
    ),
)
async def test_two_uploads_at_the_same_moment_start_one_read(client, tutor, monkeypatch):
    # Slow the file save, which comes after the check, so that without the lock
    # both requests would pass the check before either wrote its row.
    real_save = storage.save_upload

    async def slow_save(*args, **kwargs):
        await asyncio.sleep(0.5)
        return await real_save(*args, **kwargs)

    monkeypatch.setattr(syllabus_uploads.storage, "save_upload", slow_save)

    first, second = await asyncio.gather(_post(client, tutor), _post(client, tutor, "Physics"))

    assert sorted([first.status_code, second.status_code]) == [201, 409], (
        first.text,
        second.text,
    )


async def _reviewed_upload(tutor, title: str = "One") -> int:
    """An upload already read and waiting in review, with a small draft."""
    from app.db import async_session
    from app.models import SyllabusUpload, SyllabusUploadStatus

    topic = {"code": "1.1", "title": "T", "weight": 1.0, "children": []}
    async with async_session() as session:
        upload = SyllabusUpload(
            tutor_id=tutor["user"]["id"],
            title=title,
            file_path="x.pdf",
            file_name="x.pdf",
            file_mime="application/pdf",
            status=SyllabusUploadStatus.review,
            draft={
                "exam_board": "Edexcel",
                "code": "4ZZ9",
                "name": "Chemistry",
                "level": "igcse",
                "grade_scale": "9-1",
                "chapters": [{"code": "1", "title": "One", "topics": [topic]}],
            },
        )
        session.add(upload)
        await session.commit()
        return upload.id


async def test_apply_locks_the_workspace_before_it_looks_for_the_subject(client, tutor):
    """What SQLite can prove about two applies at once: without this order both
    would find no subject and both insert it (T-034)."""
    upload_id = await _reviewed_upload(tutor)
    seen: list = []

    def _record(state):
        seen.append(state.statement)

    event.listen(Session, "do_orm_execute", _record)
    try:
        resp = await client.post(f"{API}/{upload_id}/apply", headers=tutor["headers"])
        assert resp.status_code == 200, resp.text
    finally:
        event.remove(Session, "do_orm_execute", _record)

    compiled = [str(s.compile(dialect=postgresql.dialect())) for s in seen]
    locks = [i for i, sql in enumerate(compiled) if "FOR NO KEY UPDATE" in sql]
    looks = [i for i, sql in enumerate(compiled) if "FROM subjects" in sql]
    assert locks, "the organization row must be locked FOR NO KEY UPDATE"
    assert "FROM organizations" in compiled[locks[0]]
    assert looks, "apply must look for the subject it may already have"
    assert locks[0] < looks[0]


@pytest.mark.skipif(
    not os.environ.get("TEST_DATABASE_URL", "").startswith("postgresql"),
    reason="needs a real row lock: on SQLite the two would race with no lock at all",
)
async def test_two_applies_at_the_same_moment_make_one_subject(client, tutor, monkeypatch):
    """Both used to find no subject and insert one; the second was a 500 (T-034)."""
    from sqlalchemy import func, select

    from app.db import async_session
    from app.models import Subject

    ids = [await _reviewed_upload(tutor, title) for title in ("One", "Two")]

    answers = await asyncio.gather(
        *(client.post(f"{API}/{i}/apply", headers=tutor["headers"]) for i in ids)
    )
    assert [a.status_code for a in answers] == [200, 200], [a.text for a in answers]
    async with async_session() as session:
        assert (
            await session.scalar(select(func.count(Subject.id)).where(Subject.code == "4ZZ9")) == 1
        )
