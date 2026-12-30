"""Task 6: queuing tag_mistakes from where marks settle, plus the manual
backfill. Put in a separate file (not tests/test_mistake_tagging.py, per the
plan) because another agent holds that file for task 4's work concurrently."""

import pytest
from sqlalchemy import select

from app.db import async_session
from app.models import Job, JobStatus, Submission
from tests.factories import as_opened
from tests.test_auto_marking import _confident_result, _submit, assignment_all_scheme  # noqa: F401


async def _settle_and_read_tag_jobs(client, student, assignment_id, monkeypatch, fake_ai):
    """Submit, let the marking job settle the marks, and return the submission
    id. Shared by the dedup tests below: the setup is identical and only what
    happens to the queued job afterwards differs."""
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    await _submit(client, assignment_id, student)
    async with async_session() as session:
        return await session.scalar(select(Submission.id))


async def _tag_job_payloads() -> list[dict]:
    async with async_session() as session:
        rows = (await session.execute(select(Job.type, Job.payload))).all()
    return [payload for job_type, payload in rows if job_type == "tag_mistakes"]


@pytest.mark.usefixtures("marks_count_at_once")
async def test_settling_a_submissions_marks_queues_the_tagging_job(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    """Queued from where evidence is built, not from a router: marks settling
    is the event that makes tagging possible, and it happens on two paths —
    auto-finalize and the tutor's own finalize endpoint. `record_marks_as_
    evidence` is the one place both already meet."""
    submission_id = await _settle_and_read_tag_jobs(
        client, student, assignment_all_scheme, monkeypatch, fake_ai
    )
    tag_jobs = await _tag_job_payloads()
    assert len(tag_jobs) == 1
    # The id, not just the key. A payload naming the wrong submission — or
    # None — satisfies `"submission_id" in payload` and queues a job that
    # tags somebody else's work, or no work at all, with nothing failing.
    assert tag_jobs[0]["submission_id"] == submission_id


@pytest.mark.usefixtures("marks_count_at_once")
async def test_finalizing_an_already_auto_finalized_submission_does_not_queue_a_second_run(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    """`finalize_submission` rejects only `finalized`, not `auto_finalized`, so
    a tutor pressing finalize on a submission the AI already settled reaches
    `record_marks_as_evidence` a second time with nothing changed for the
    second run to find. The handler is safe to re-run (`BE-6`) but not free to
    — each run is a paid AI call (`AI-17`), so the enqueue is deduped against
    pending jobs the way the class narrative beside it already is."""
    submission_id = await _settle_and_read_tag_jobs(
        client, student, assignment_all_scheme, monkeypatch, fake_ai
    )

    second = await client.post(
        f"/api/v1/submissions/{submission_id}/finalize",
        params=await as_opened(client, tutor["headers"], submission_id),
        headers=tutor["headers"],
    )
    assert second.status_code == 200

    async with async_session() as session:
        rows = (await session.execute(select(Job.type, Job.payload))).all()
    tag_jobs = [payload for job_type, payload in rows if job_type == "tag_mistakes"]
    assert len(tag_jobs) == 1
    assert tag_jobs[0]["submission_id"] == submission_id


@pytest.mark.usefixtures("marks_count_at_once")
async def test_a_finalize_during_a_running_job_queues_again_so_the_tags_match(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    """`running` is deliberately outside the dedup, unlike `pending`.

    A claimed job has already read the marks. If a tutor overrides one and
    finalizes inside that window, suppressing the re-enqueue would leave the
    tags describing marks that no longer exist, with nothing left to correct
    them — the tutor's override is the authority (`PROD-7`) and a tag has to
    trace to the mark that produced it (`PROD-1`). The second paid call is the
    correct outcome here, not a leak, which is why this differs from
    `seed/backfill_mistakes.py`, where nothing changes underneath the run.
    """
    submission_id = await _settle_and_read_tag_jobs(
        client, student, assignment_all_scheme, monkeypatch, fake_ai
    )

    async with async_session() as session:
        job = await session.scalar(select(Job).where(Job.type == "tag_mistakes"))
        job.status = JobStatus.running  # claimed, marks already read
        await session.commit()

    second = await client.post(
        f"/api/v1/submissions/{submission_id}/finalize",
        params=await as_opened(client, tutor["headers"], submission_id),
        headers=tutor["headers"],
    )
    assert second.status_code == 200

    tag_jobs = await _tag_job_payloads()
    assert len(tag_jobs) == 2
    assert {p["submission_id"] for p in tag_jobs} == {submission_id}
