"""Homework that has been settled keeps its questions when a read of its paper
turns up late.

A read that fails is retried a minute later. In that minute a tutor can type the
questions or press "Try reading it again", and either way the class may already
be working from the result when the old retry runs."""

import pytest
from sqlalchemy import select, update

from app.api import assignments as assignments_api
from app.db import async_session
from app.models import Assignment, AssignmentQuestion, AssignmentStatus, Job, JobStatus
from app.services.ai import AITimeoutError
from app.services.extraction import ExtractedQuestion, ExtractionResult
from app.workers.jobs import process_one_job

API = "/api/v1"
MODEL = "app.services.extraction.structured_complete"
TYPED = [
    {
        "number": "1",
        "text_summary": "typed by the tutor",
        "max_marks": 5,
        "has_mark_scheme": False,
        "topic_ids": [],
    }
]


def _read_as(text: str) -> ExtractionResult:
    return ExtractionResult(
        questions=[
            ExtractedQuestion(
                number="1", text_summary=text, max_marks=2, topic_codes=[], has_mark_scheme=True
            )
        ]
    )


async def _times_out(**_):
    raise AITimeoutError("The AI did not answer in time")


async def _must_not_be_asked(**_):
    pytest.fail("settled homework must not be read again")


async def _state(assignment_id: int) -> tuple[AssignmentStatus, list[str], str | None]:
    async with async_session() as session:
        assignment = await session.get(Assignment, assignment_id)
        questions = await session.scalars(
            select(AssignmentQuestion.text_summary)
            .where(AssignmentQuestion.assignment_id == assignment_id)
            .order_by(AssignmentQuestion.position)
        )
        return assignment.status, list(questions), assignment.extraction_error


async def _reads_waiting() -> int:
    async with async_session() as session:
        waiting = await session.scalars(
            select(Job.id).where(Job.type == "extract_assignment", Job.status == JobStatus.pending)
        )
        return len(waiting.all())


async def _run_the_waiting_retry() -> None:
    """Make the failed read's retry due now, and run it."""
    assert await _reads_waiting() == 1
    async with async_session() as session:
        await session.execute(
            update(Job).where(Job.type == "extract_assignment").values(run_after=None)
        )
        await session.commit()
    while await _reads_waiting():
        assert await process_one_job() is True


@pytest.fixture
async def failed_read(client, tutor, group, classified, monkeypatch) -> int:
    """Homework whose first read timed out, with its retry waiting."""
    monkeypatch.setattr(MODEL, _times_out)
    created = await client.post(
        f"{API}/assignments",
        json={"group_id": group["id"], "classified_id": classified["id"], "title": "Bonding"},
        headers=tutor["headers"],
    )
    assert await process_one_job() is True
    assignment_id = created.json()["id"]
    assert (await _state(assignment_id))[0] is AssignmentStatus.extraction_failed
    return assignment_id


async def _type_questions(client, tutor, assignment_id: int) -> None:
    resp = await client.put(
        f"{API}/assignments/{assignment_id}/questions", json=TYPED, headers=tutor["headers"]
    )
    assert resp.status_code == 200, resp.text


async def _publish(client, tutor, assignment_id: int) -> None:
    resp = await client.post(f"{API}/assignments/{assignment_id}/publish", headers=tutor["headers"])
    assert resp.status_code == 200, resp.text


async def test_a_waiting_retry_leaves_published_homework_alone(
    client, tutor, failed_read, monkeypatch
):
    await _type_questions(client, tutor, failed_read)
    await _publish(client, tutor, failed_read)
    monkeypatch.setattr(MODEL, _must_not_be_asked)

    await _run_the_waiting_retry()

    assert (await _state(failed_read))[:2] == (AssignmentStatus.published, ["typed by the tutor"])


async def test_a_waiting_retry_leaves_a_typed_draft_unpublished(
    client, tutor, failed_read, monkeypatch
):
    await _type_questions(client, tutor, failed_read)
    monkeypatch.setattr(MODEL, _must_not_be_asked)

    await _run_the_waiting_retry()

    assert (await _state(failed_read))[:2] == (AssignmentStatus.review, ["typed by the tutor"])


async def test_a_waiting_retry_still_reads_homework_nobody_has_fixed(
    failed_read, monkeypatch, fake_ai
):
    monkeypatch.setattr(MODEL, fake_ai(_read_as("from the paper")))

    await _run_the_waiting_retry()

    assert await _state(failed_read) == (AssignmentStatus.published, ["from the paper"], None)


async def test_trying_again_uses_the_waiting_retry_instead_of_adding_a_read(
    client, tutor, failed_read, monkeypatch, fake_ai
):
    resp = await client.post(
        f"{API}/assignments/{failed_read}/retry-extraction", headers=tutor["headers"]
    )
    assert resp.status_code == 200, resp.text
    assert await _reads_waiting() == 1
    monkeypatch.setattr(MODEL, fake_ai(_read_as("from the paper")))

    assert await process_one_job() is True

    assert (await _state(failed_read))[:2] == (AssignmentStatus.published, ["from the paper"])
    assert await _reads_waiting() == 0


@pytest.mark.parametrize("answers", [True, False])
@pytest.mark.parametrize("published", [True, False])
async def test_questions_typed_during_the_read_win(
    client, tutor, failed_read, monkeypatch, fake_ai, answers, published
):
    """The model can take minutes. Whether it then answers or fails, what the
    tutor did meanwhile stands."""
    answer = fake_ai(_read_as("from the paper"))

    async def slow_model(**kwargs):
        await _type_questions(client, tutor, failed_read)
        if published:
            await _publish(client, tutor, failed_read)
        return await (answer if answers else _times_out)(**kwargs)

    monkeypatch.setattr(MODEL, slow_model)

    await _run_the_waiting_retry()

    expected = AssignmentStatus.published if published else AssignmentStatus.review
    assert (await _state(failed_read))[:2] == (expected, ["typed by the tutor"])


async def test_published_homework_cannot_be_read_again(client, tutor, failed_read):
    await _type_questions(client, tutor, failed_read)
    await _publish(client, tutor, failed_read)

    resp = await client.post(
        f"{API}/assignments/{failed_read}/retry-extraction", headers=tutor["headers"]
    )

    assert resp.status_code == 409
    assert (await _state(failed_read))[:2] == (AssignmentStatus.published, ["typed by the tutor"])


@pytest.fixture
def meanwhile(monkeypatch):
    """Moves the homework to another status just after a route has loaded it, as
    a finishing read or another tab does."""

    def arrange(status: AssignmentStatus) -> None:
        load = assignments_api._owned_assignment

        async def then_changes(db, user, assignment_id):
            # Once: the route loads it again to build its answer.
            monkeypatch.setattr(assignments_api, "_owned_assignment", load)
            assignment = await load(db, user, assignment_id)
            async with async_session() as other:
                await other.execute(
                    update(Assignment).where(Assignment.id == assignment_id).values(status=status)
                )
                await other.commit()
            return assignment

        monkeypatch.setattr(assignments_api, "_owned_assignment", then_changes)

    return arrange


async def test_trying_again_sees_homework_published_a_moment_ago(
    client, tutor, failed_read, meanwhile
):
    await _type_questions(client, tutor, failed_read)
    meanwhile(AssignmentStatus.published)

    resp = await client.post(
        f"{API}/assignments/{failed_read}/retry-extraction", headers=tutor["headers"]
    )

    assert resp.status_code == 409
    assert (await _state(failed_read))[:2] == (AssignmentStatus.published, ["typed by the tutor"])


async def test_saving_questions_does_not_unpublish_homework_published_a_moment_ago(
    client, tutor, failed_read, meanwhile
):
    meanwhile(AssignmentStatus.published)

    await _type_questions(client, tutor, failed_read)

    assert (await _state(failed_read))[:2] == (AssignmentStatus.published, ["typed by the tutor"])


async def test_homework_being_read_again_in_another_tab_is_not_published(
    client, tutor, failed_read, meanwhile
):
    await _type_questions(client, tutor, failed_read)
    meanwhile(AssignmentStatus.extracting)

    resp = await client.post(f"{API}/assignments/{failed_read}/publish", headers=tutor["headers"])

    assert resp.status_code == 409
    assert (await _state(failed_read))[0] is AssignmentStatus.extracting


async def test_questions_saved_while_a_read_is_queued_are_kept(
    client, tutor, failed_read, monkeypatch
):
    await client.post(f"{API}/assignments/{failed_read}/retry-extraction", headers=tutor["headers"])
    await _type_questions(client, tutor, failed_read)
    monkeypatch.setattr(MODEL, _must_not_be_asked)

    assert await process_one_job() is True

    assert (await _state(failed_read))[:2] == (AssignmentStatus.review, ["typed by the tutor"])


async def test_a_failure_is_recorded_on_homework_sent_to_be_read_again_meanwhile(
    client, tutor, failed_read, monkeypatch
):
    """The retry loaded the homework as failed. The tutor's press then marks it
    as being read, and this failure must still be written."""

    async def model(**kwargs):
        resp = await client.post(
            f"{API}/assignments/{failed_read}/retry-extraction", headers=tutor["headers"]
        )
        assert resp.status_code == 200, resp.text
        return await _times_out(**kwargs)

    monkeypatch.setattr(MODEL, model)
    async with async_session() as session:
        await session.execute(update(Job).values(run_after=None))
        await session.commit()

    assert await process_one_job() is True

    status, _, error = await _state(failed_read)
    assert status is AssignmentStatus.extraction_failed
    assert error
