"""WS2: the auto-marking trust model — confident scheme-backed marks count
without a tutor, everything else queues for review, overrides are audited, and
a student can contest any mark that counted."""

import pytest
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.db import async_session
from app.models import (
    AssignmentQuestion,
    Evidence,
    Job,
    JobStatus,
    MarkOverrideAudit,
    Notification,
    NotificationKind,
    QuestionMark,
    RemarkRequest,
    RemarkRequestStatus,
    Submission,
    SubmissionStatus,
)
from app.services.attempts import attempt_is_locked
from app.workers.jobs import process_one_job
from tests.conftest import PNG_BYTES, fake_extraction
from tests.factories import as_opened


@pytest.fixture
async def assignment_all_scheme(client, tutor, group, classified, subject, monkeypatch):  # noqa: F811
    """A published assignment whose questions all have mark-scheme coverage —
    the case that should need no tutor at all.

    Built on `classified`, which uploads a real mark_scheme file, because
    "scheme-backed" means a scheme the model actually read: `prompts.py` defines
    has_mark_scheme as true "ONLY when an official mark scheme ... appears in the
    provided documents", and ADR-0009 keeps it a separate requirement from
    confidence precisely because the scheme is what makes the mark checkable.
    This fixture used to create a bare assignment and hand-set the flag, so it
    asserted auto-finalize on a state the system says cannot exist — and would
    have passed even after the gate stopped requiring an attached scheme."""
    monkeypatch.setattr("app.services.extraction._run_extraction", fake_extraction(subject))
    created = await client.post(
        "/api/v1/assignments",
        json={
            "group_id": group["id"],
            "classified_id": classified["id"],
            "title": "Fully covered homework",
            "question_range": "Q1-2",
        },
        headers=tutor["headers"],
    )
    aid = created.json()["id"]
    assert await process_one_job() is True  # extraction publishes on success

    # fake_extraction leaves Q2 uncovered; this fixture is the all-covered case.
    async with async_session() as session:
        for q in (
            await session.scalars(
                select(AssignmentQuestion).where(AssignmentQuestion.assignment_id == aid)
            )
        ).all():
            q.has_mark_scheme = True
        await session.commit()
    return aid


def _confident_result(*, confidence="high"):
    from app.services.marking import MarkingResult, QuestionMarkDraft

    return MarkingResult(
        questions=[
            QuestionMarkDraft(
                number="1",
                transcription="Same protons, different neutrons.",
                proposed_marks=2,
                feedback="Correct.",
                confidence=confidence,
            ),
            QuestionMarkDraft(
                number="2",
                transcription="Electrostatic attraction between oppositely charged ions.",
                proposed_marks=3,
                feedback="Nearly — mention the transfer of electrons.",
                confidence=confidence,
            ),
        ]
    )


async def _submit(client, aid, student):  # noqa: F811
    await client.post(
        f"/api/v1/assignments/{aid}/submissions",
        files=[("files", ("page1.png", PNG_BYTES, "image/png"))],
        headers=student["headers"],
    )
    assert await process_one_job() is True


@pytest.mark.usefixtures("marks_count_at_once")
async def test_confident_scheme_backed_marks_auto_finalize_with_no_tutor_action(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    await _submit(client, assignment_all_scheme, student)

    subs = await client.get(
        f"/api/v1/assignments/{assignment_all_scheme}/submissions", headers=tutor["headers"]
    )
    assert subs.json()[0]["status"] == "auto_finalized"
    assert subs.json()[0]["total_final"] == 5

    # The student sees the marks immediately — no tutor step happened.
    view = await client.get(
        f"/api/v1/assignments/{assignment_all_scheme}/my-submission",
        headers=student["headers"],
    )
    assert view.json()["status"] == "marked"
    assert view.json()["total"] == 5

    # And nothing is waiting for the tutor.
    queue = await client.get("/api/v1/submissions/review-queue", headers=tutor["headers"])
    assert queue.json() == []


@pytest.mark.usefixtures("marks_count_at_once")
async def test_auto_finalizing_enqueues_a_class_narrative_refresh(
    client,
    tutor,
    student,
    group,  # noqa: F811
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    """Evidence landing (services/marking.record_marks_as_evidence) is the event
    that makes the stored class narrative stale — enqueued from the tail of the
    same evidence build that schedules the readiness recompute, not from a
    router (services/narrative.enqueue_class_narratives_for_student_subject)."""
    from app.models import Job

    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    await _submit(client, assignment_all_scheme, student)

    async with async_session() as session:
        payloads = (
            await session.scalars(select(Job.payload).where(Job.type == "generate_narrative"))
        ).all()
    assert any(
        p.get("audience") == "tutor_class" and p.get("group_id") == group["id"] for p in payloads
    )


@pytest.mark.usefixtures("marks_count_at_once")
async def test_auto_finalized_marks_become_readiness_evidence(
    client,
    tutor,
    student,
    published_assignment,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    """The whole point: marks that count feed the Readiness Engine without
    waiting for a tutor who may never get to them."""
    from app.services.marking import MarkingResult, QuestionMarkDraft

    monkeypatch.setattr(
        "app.services.marking.structured_complete",
        fake_ai(
            MarkingResult(
                questions=[
                    QuestionMarkDraft(
                        number="1",
                        transcription="ok",
                        proposed_marks=2,
                        feedback="Good.",
                        confidence="high",
                    ),
                    QuestionMarkDraft(
                        number="2",
                        transcription="ok",
                        proposed_marks=3,
                        feedback="Good.",
                        confidence="high",
                    ),
                ]
            )
        ),
    )
    # published_assignment's Q2 has no mark scheme, so nothing settles yet.
    await _submit(client, published_assignment["id"], student)
    async with async_session() as session:
        assert (await session.scalar(select(Evidence))) is None

    # Tutor rules on the one unsure question -> finalize -> evidence appears.
    sid = (
        await client.get(
            f"/api/v1/assignments/{published_assignment['id']}/submissions",
            headers=tutor["headers"],
        )
    ).json()[0]["id"]
    detail = (await client.get(f"/api/v1/submissions/{sid}", headers=tutor["headers"])).json()
    unsure = next(m for m in detail["marks"] if m["needs_review"])
    await client.put(
        f"/api/v1/submissions/{sid}/marks",
        params=await as_opened(client, tutor["headers"], sid),
        json=[{"question_id": unsure["question_id"], "final_marks": 3}],
        headers=tutor["headers"],
    )
    final = await client.post(
        f"/api/v1/submissions/{sid}/finalize",
        params=await as_opened(client, tutor["headers"], sid),
        headers=tutor["headers"],
    )
    assert final.status_code == 200, final.text

    async with async_session() as session:
        assert (await session.scalar(select(Evidence))) is not None


@pytest.mark.usefixtures("marks_count_at_once")
async def test_a_low_confidence_mark_goes_to_review_even_with_a_scheme(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    monkeypatch.setattr(
        "app.services.marking.structured_complete",
        fake_ai(_confident_result(confidence="low")),
    )
    await _submit(client, assignment_all_scheme, student)

    queue = (await client.get("/api/v1/submissions/review-queue", headers=tutor["headers"])).json()
    assert len(queue) == 1
    assert queue[0]["unsure_count"] == 2
    assert queue[0]["remark_request_count"] == 0
    assert queue[0]["student_name"] == "Sara"


@pytest.mark.usefixtures("marks_count_at_once")
async def test_a_no_scheme_question_is_marked_but_flagged_unsure(
    client,
    tutor,
    student,
    published_assignment,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    """The AI marks scheme-less questions from the syllabus rather than
    refusing — but the mark is a suggestion, not a result."""
    from app.services.marking import MarkingResult, QuestionMarkDraft

    monkeypatch.setattr(
        "app.services.marking.structured_complete",
        fake_ai(
            MarkingResult(
                questions=[
                    QuestionMarkDraft(
                        number="1",
                        transcription="a",
                        proposed_marks=2,
                        feedback="Good.",
                        confidence="high",
                    ),
                    QuestionMarkDraft(
                        number="2",
                        transcription="b",
                        proposed_marks=3,
                        feedback="Reasonable.",
                        confidence="unsure",
                    ),
                ]
            )
        ),
    )
    await _submit(client, published_assignment["id"], student)
    sid = (
        await client.get(
            f"/api/v1/assignments/{published_assignment['id']}/submissions",
            headers=tutor["headers"],
        )
    ).json()[0]["id"]
    marks = (await client.get(f"/api/v1/submissions/{sid}", headers=tutor["headers"])).json()[
        "marks"
    ]
    no_scheme = next(m for m in marks if not m["has_mark_scheme"])
    assert no_scheme["ai_marks"] == 3, "the AI's suggestion is kept for the tutor"
    assert no_scheme["final_marks"] is None, "but it does not count on its own"
    assert no_scheme["needs_review"] is True


@pytest.mark.usefixtures("marks_count_at_once")
async def test_finalize_only_needs_the_unsure_questions_resolved(
    client,
    tutor,
    student,
    published_assignment,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    from app.services.marking import MarkingResult, QuestionMarkDraft

    monkeypatch.setattr(
        "app.services.marking.structured_complete",
        fake_ai(
            MarkingResult(
                questions=[
                    QuestionMarkDraft(
                        number="1",
                        transcription="a",
                        proposed_marks=2,
                        feedback="Good.",
                        confidence="high",
                    ),
                    QuestionMarkDraft(
                        number="2",
                        transcription="b",
                        proposed_marks=3,
                        feedback="Reasonable.",
                        confidence="unsure",
                    ),
                ]
            )
        ),
    )
    await _submit(client, published_assignment["id"], student)
    sid = (
        await client.get(
            f"/api/v1/assignments/{published_assignment['id']}/submissions",
            headers=tutor["headers"],
        )
    ).json()[0]["id"]
    marks = (await client.get(f"/api/v1/submissions/{sid}", headers=tutor["headers"])).json()[
        "marks"
    ]
    unsure = next(m for m in marks if m["needs_review"])

    # Only the unsure one is submitted — the confident one already has a mark.
    await client.put(
        f"/api/v1/submissions/{sid}/marks",
        params=await as_opened(client, tutor["headers"], sid),
        json=[{"question_id": unsure["question_id"], "final_marks": 2}],
        headers=tutor["headers"],
    )
    final = await client.post(
        f"/api/v1/submissions/{sid}/finalize",
        params=await as_opened(client, tutor["headers"], sid),
        headers=tutor["headers"],
    )
    assert final.status_code == 200, final.text
    assert final.json()["status"] == "finalized"


@pytest.mark.usefixtures("marks_count_at_once")
async def test_overriding_a_mark_that_already_counted_is_audited(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    await _submit(client, assignment_all_scheme, student)
    sid = (
        await client.get(
            f"/api/v1/assignments/{assignment_all_scheme}/submissions",
            headers=tutor["headers"],
        )
    ).json()[0]["id"]
    marks = (await client.get(f"/api/v1/submissions/{sid}", headers=tutor["headers"])).json()[
        "marks"
    ]
    q1 = marks[0]
    assert q1["final_marks"] == 2

    resp = await client.put(
        f"/api/v1/submissions/{sid}/marks",
        params=await as_opened(client, tutor["headers"], sid),
        json=[{"question_id": q1["question_id"], "final_marks": 1}],
        headers=tutor["headers"],
    )
    assert resp.status_code == 200, resp.text

    history = await client.get(
        f"/api/v1/submissions/{sid}/marks/{q1['question_id']}/history",
        headers=tutor["headers"],
    )
    assert history.status_code == 200
    entries = history.json()
    assert len(entries) == 1
    assert entries[0]["old_marks"] == 2
    assert entries[0]["new_marks"] == 1
    assert entries[0]["changed_by_name"] == "Test Tutor"
    assert entries[0]["reason"] is None


@pytest.mark.usefixtures("marks_count_at_once")
async def test_setting_a_mark_for_the_first_time_is_not_an_override(
    client,
    tutor,
    student,
    published_assignment,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    from app.services.marking import MarkingResult, QuestionMarkDraft

    monkeypatch.setattr(
        "app.services.marking.structured_complete",
        fake_ai(
            MarkingResult(
                questions=[
                    QuestionMarkDraft(
                        number="1",
                        transcription="a",
                        proposed_marks=2,
                        feedback="Good.",
                        confidence="high",
                    ),
                    QuestionMarkDraft(
                        number="2",
                        transcription="b",
                        proposed_marks=3,
                        feedback="ok",
                        confidence="unsure",
                    ),
                ]
            )
        ),
    )
    await _submit(client, published_assignment["id"], student)
    sid = (
        await client.get(
            f"/api/v1/assignments/{published_assignment['id']}/submissions",
            headers=tutor["headers"],
        )
    ).json()[0]["id"]
    marks = (await client.get(f"/api/v1/submissions/{sid}", headers=tutor["headers"])).json()[
        "marks"
    ]
    unsure = next(m for m in marks if m["needs_review"])
    await client.put(
        f"/api/v1/submissions/{sid}/marks",
        params=await as_opened(client, tutor["headers"], sid),
        json=[{"question_id": unsure["question_id"], "final_marks": 3}],
        headers=tutor["headers"],
    )
    async with async_session() as session:
        assert (await session.scalar(select(MarkOverrideAudit))) is None


@pytest.mark.usefixtures("marks_count_at_once")
async def test_a_student_can_contest_an_auto_finalized_mark_once(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    await _submit(client, assignment_all_scheme, student)
    async with async_session() as session:
        submission = await session.scalar(select(Submission))
        sid = submission.id
        question_id = await session.scalar(
            select(QuestionMark.question_id).where(QuestionMark.submission_id == sid)
        )

    resp = await client.post(
        f"/api/v1/submissions/{sid}/questions/{question_id}/remark-request",
        json={"reason": "I think my working deserved the second mark"},
        headers=student["headers"],
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["status"] == "open"

    # It lands in front of the tutor, never in front of the AI.
    queue = (await client.get("/api/v1/submissions/review-queue", headers=tutor["headers"])).json()
    assert len(queue) == 1
    assert queue[0]["remark_request_count"] == 1

    detail = (await client.get(f"/api/v1/submissions/{sid}", headers=tutor["headers"])).json()
    contested = next(m for m in detail["marks"] if m["question_id"] == question_id)
    assert contested["remark_requested"] is True
    assert "second mark" in contested["remark_reason"]
    # The AI's original reasoning is still there for the tutor to weigh.
    assert contested["ai_marks"] == 2

    # A second request on the same question is refused.
    again = await client.post(
        f"/api/v1/submissions/{sid}/questions/{question_id}/remark-request",
        json={"reason": "still unhappy"},
        headers=student["headers"],
    )
    assert again.status_code == 409


@pytest.mark.usefixtures("marks_count_at_once")
async def test_resolving_a_remark_request_closes_and_audits_it(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    await _submit(client, assignment_all_scheme, student)
    async with async_session() as session:
        sid = (await session.scalar(select(Submission))).id
        question_id = await session.scalar(
            select(QuestionMark.question_id).where(QuestionMark.submission_id == sid)
        )
    await client.post(
        f"/api/v1/submissions/{sid}/questions/{question_id}/remark-request",
        json={"reason": "please recheck"},
        headers=student["headers"],
    )

    resp = await client.put(
        f"/api/v1/submissions/{sid}/marks",
        params=await as_opened(client, tutor["headers"], sid),
        json=[{"question_id": question_id, "final_marks": 1}],
        headers=tutor["headers"],
    )
    assert resp.status_code == 200, resp.text

    async with async_session() as session:
        request = await session.scalar(select(RemarkRequest))
        assert request.status == RemarkRequestStatus.resolved
        assert request.resolved_at is not None
        audit = await session.scalar(select(MarkOverrideAudit))
        assert audit.reason == "remark_request"
        assert (audit.old_marks, audit.new_marks) == (2, 1)

    # And the question can never be contested again.
    again = await client.post(
        f"/api/v1/submissions/{sid}/questions/{question_id}/remark-request",
        json={"reason": "one more time"},
        headers=student["headers"],
    )
    assert again.status_code == 409


async def test_a_remark_cannot_be_requested_on_an_unmarked_question(
    client,
    tutor,
    student,
    published_assignment,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    from app.services.marking import MarkingResult, QuestionMarkDraft

    monkeypatch.setattr(
        "app.services.marking.structured_complete",
        fake_ai(
            MarkingResult(
                questions=[
                    QuestionMarkDraft(
                        number="1",
                        transcription="a",
                        proposed_marks=2,
                        feedback="Good.",
                        confidence="high",
                    ),
                    QuestionMarkDraft(
                        number="2",
                        transcription="b",
                        proposed_marks=3,
                        feedback="ok",
                        confidence="unsure",
                    ),
                ]
            )
        ),
    )
    await _submit(client, published_assignment["id"], student)
    async with async_session() as session:
        sid = (await session.scalar(select(Submission))).id
        unmarked = await session.scalar(
            select(QuestionMark.question_id).where(
                QuestionMark.submission_id == sid, QuestionMark.final_marks.is_(None)
            )
        )
    resp = await client.post(
        f"/api/v1/submissions/{sid}/questions/{unmarked}/remark-request",
        json={"reason": "too harsh"},
        headers=student["headers"],
    )
    assert resp.status_code == 409


async def test_a_student_cannot_contest_someone_elses_submission(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    await _submit(client, assignment_all_scheme, student)
    async with async_session() as session:
        sid = (await session.scalar(select(Submission))).id
        question_id = await session.scalar(
            select(QuestionMark.question_id).where(QuestionMark.submission_id == sid)
        )

    other = await client.post(
        "/api/v1/auth/register/tutor",
        json={"name": "Nosy", "email": "nosy@example.com", "password": "password123"},
    )
    headers = {"Authorization": f"Bearer {other.json()['tokens']['access_token']}"}
    resp = await client.post(
        f"/api/v1/submissions/{sid}/questions/{question_id}/remark-request",
        json={"reason": "not mine"},
        headers=headers,
    )
    assert resp.status_code == 403


async def test_the_review_queue_is_scoped_to_the_tutors_organization(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    monkeypatch.setattr(
        "app.services.marking.structured_complete",
        fake_ai(_confident_result(confidence="low")),
    )
    await _submit(client, assignment_all_scheme, student)

    other = await client.post(
        "/api/v1/auth/register/tutor",
        json={"name": "Other", "email": "other-queue@example.com", "password": "password123"},
    )
    headers = {"Authorization": f"Bearer {other.json()['tokens']['access_token']}"}
    assert (await client.get("/api/v1/submissions/review-queue", headers=headers)).json() == []
    assert (
        len((await client.get("/api/v1/submissions/review-queue", headers=tutor["headers"])).json())
        == 1
    )


async def test_a_student_cannot_see_the_review_queue(client, tutor, student):  # noqa: F811
    resp = await client.get("/api/v1/submissions/review-queue", headers=student["headers"])
    assert resp.status_code == 403


@pytest.mark.usefixtures("marks_count_at_once")
async def test_resubmission_is_blocked_once_marks_have_counted(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    await _submit(client, assignment_all_scheme, student)
    async with async_session() as session:
        submission = await session.scalar(select(Submission))
        assert submission.status == SubmissionStatus.auto_finalized

    resp = await client.post(
        f"/api/v1/assignments/{assignment_all_scheme}/submissions",
        files=[("files", ("page2.png", PNG_BYTES, "image/png"))],
        headers=student["headers"],
    )
    assert resp.status_code == 409


@pytest.mark.usefixtures("marks_count_at_once")
async def test_a_remark_request_does_not_reopen_the_upload(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    """A remark moves the submission back to `needs_review` so the tutor sees
    it. That status is not settled, and re-uploading used to be allowed there:
    it deleted every mark, the ones that had already counted included. One
    final mark is what locks the attempt, whatever the status says."""
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    await _submit(client, assignment_all_scheme, student)
    async with async_session() as session:
        sid = (await session.scalar(select(Submission))).id
        before = {
            m.id: m.final_marks
            for m in await session.scalars(
                select(QuestionMark).where(QuestionMark.submission_id == sid)
            )
        }
        question_id = await session.scalar(
            select(QuestionMark.question_id).where(QuestionMark.submission_id == sid)
        )
    assert before
    assert all(marks is not None for marks in before.values())

    asked = await client.post(
        f"/api/v1/submissions/{sid}/questions/{question_id}/remark-request",
        json={"reason": "please recheck"},
        headers=student["headers"],
    )
    assert asked.status_code == 201, asked.text
    async with async_session() as session:
        assert (await session.get(Submission, sid)).status == SubmissionStatus.needs_review

    again = await client.post(
        f"/api/v1/assignments/{assignment_all_scheme}/submissions",
        files=[("files", ("page2.png", PNG_BYTES, "image/png"))],
        headers=student["headers"],
    )
    assert again.status_code == 409, again.text

    async with async_session() as session:
        after = {
            m.id: m.final_marks
            for m in await session.scalars(
                select(QuestionMark).where(QuestionMark.submission_id == sid)
            )
        }
        assert after == before
        # Still in front of the tutor, with the request open.
        assert (await session.get(Submission, sid)).status == SubmissionStatus.needs_review
        assert (await session.scalar(select(RemarkRequest))).status == RemarkRequestStatus.open


@pytest.mark.usefixtures("marks_count_at_once")
async def test_pages_replaced_while_being_marked_are_marked_fresh(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    """The student swaps the photo while the model is reading the first one
    (`DB-08`). The first answer must not count, and the replacement must be
    marked rather than skipped as though every question were decided."""
    first = fake_ai(_confident_result())
    second = fake_ai(
        _confident_result().model_copy(
            update={
                "questions": [
                    q.model_copy(update={"proposed_marks": 1})
                    for q in _confident_result().questions
                ]
            }
        )
    )
    calls = 0

    async def model(**kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            # The replacement lands mid-call, as a second request would.
            replaced = await client.post(
                f"/api/v1/assignments/{assignment_all_scheme}/submissions",
                files=[("files", ("page1-again.png", PNG_BYTES, "image/png"))],
                headers=student["headers"],
            )
            assert replaced.status_code == 201, replaced.text
            return await first(**kwargs)
        return await second(**kwargs)

    monkeypatch.setattr("app.services.marking.structured_complete", model)
    await _submit(client, assignment_all_scheme, student)  # the first marking job
    assert await process_one_job() is True  # the replacement's own job

    assert calls == 2
    subs = await client.get(
        f"/api/v1/assignments/{assignment_all_scheme}/submissions", headers=tutor["headers"]
    )
    assert subs.json()[0]["status"] == "auto_finalized"
    assert subs.json()[0]["total_final"] == 2  # the replacement's marks, not 5
    async with async_session() as session:
        marks = (await session.scalars(select(QuestionMark))).all()
        evidence = (await session.scalars(select(Evidence))).all()
    assert len(marks) == 2
    assert len(evidence) == len(marks)
    async with async_session() as session:
        submission = await session.scalar(select(Submission))
    assert submission.ai_error is None


@pytest.mark.usefixtures("marks_count_at_once")
async def test_a_failure_on_replaced_pages_does_not_mark_the_replacement_failed(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    """The old pages' model call fails after the student replaced them. That
    failure belongs to pages that no longer exist: the replacement is not shown
    as failed, and the old job is not retried into marking it a second time."""
    second = fake_ai(_confident_result())
    calls = 0

    async def model(**kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            replaced = await client.post(
                f"/api/v1/assignments/{assignment_all_scheme}/submissions",
                files=[("files", ("page1-again.png", PNG_BYTES, "image/png"))],
                headers=student["headers"],
            )
            assert replaced.status_code == 201, replaced.text
            raise RuntimeError("provider timed out")
        return await second(**kwargs)

    monkeypatch.setattr("app.services.marking.structured_complete", model)
    await _submit(client, assignment_all_scheme, student)
    async with async_session() as session:
        submission = await session.scalar(select(Submission))
    assert submission.status == SubmissionStatus.submitted
    assert submission.ai_error is None

    assert await process_one_job() is True  # the replacement's job
    async with async_session() as session:
        markings = (await session.scalars(select(Job).where(Job.type == "mark_submission"))).all()
    # Both done, once each: the old job is not left to retry into a third call.
    assert [(job.status, job.attempts) for job in markings] == [(JobStatus.done, 1)] * 2
    assert calls == 2
    subs = await client.get(
        f"/api/v1/assignments/{assignment_all_scheme}/submissions", headers=tutor["headers"]
    )
    assert subs.json()[0]["status"] == "auto_finalized"


async def test_the_marking_call_holds_no_database_transaction(
    client,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    """While the model reads the pages, the job's connection is back in the
    pool, not idle in a transaction for minutes (`CAP-6`)."""
    from app.services import marking

    held = {}
    real_release = marking.release_connection

    async def spy(session):
        await real_release(session)
        held["session"] = session

    answer = fake_ai(_confident_result())

    async def model(**kwargs):
        # Recorded, not asserted here: the job would catch the assertion as
        # an AI failure and the test would never see it.
        held["open_during_call"] = held["session"].in_transaction()
        return await answer(**kwargs)

    monkeypatch.setattr(marking, "release_connection", spy)
    monkeypatch.setattr(marking, "structured_complete", model)
    await _submit(client, assignment_all_scheme, student)
    assert held["open_during_call"] is False


# --- T-095: the beta default, where a tutor signs off every AI mark ---------


def test_marks_wait_for_a_tutor_unless_auto_finalize_is_switched_on():
    """The default is what the live service runs with, since it does not read
    render.yaml's settings. Off means no AI mark reaches a student unchecked."""
    from app.config import Settings

    assert Settings.model_fields["marking_auto_finalize"].default is False


async def test_a_confident_mark_waits_for_the_tutor(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    await _submit(client, assignment_all_scheme, student)

    subs = await client.get(
        f"/api/v1/assignments/{assignment_all_scheme}/submissions", headers=tutor["headers"]
    )
    sid = subs.json()[0]["id"]
    assert subs.json()[0]["status"] == "needs_review"

    # The student sees nothing yet: no marks, no total.
    view = await client.get(
        f"/api/v1/assignments/{assignment_all_scheme}/my-submission",
        headers=student["headers"],
    )
    assert view.json()["status"] == "being_marked"
    assert view.json().get("total") is None
    assert not view.json().get("marks")

    # It is in the tutor's queue, with the AI's marks already filled in.
    queue = await client.get("/api/v1/submissions/review-queue", headers=tutor["headers"])
    assert [s["submission_id"] for s in queue.json()] == [sid]
    marks = (await client.get(f"/api/v1/submissions/{sid}", headers=tutor["headers"])).json()[
        "marks"
    ]
    assert sorted(m["final_marks"] for m in marks) == [2, 3]
    assert all(m["needs_review"] for m in marks)

    # Nothing has reached readiness, and nobody was told it is marked.
    async with async_session() as session:
        assert (await session.scalars(select(Evidence))).all() == []
        told = await session.scalars(
            select(Notification).where(Notification.kind == NotificationKind.marked_work_ready)
        )
        assert told.all() == []

    # The student may still replace their pages: nothing on them has counted.
    async with async_session() as session:
        submission = await session.scalar(
            select(Submission).where(Submission.id == sid).options(selectinload(Submission.marks))
        )
        assert attempt_is_locked(submission) is False

    # And cannot spend their one remark request on a mark they cannot see.
    question_id = marks[0]["question_id"]
    remark = await client.post(
        f"/api/v1/submissions/{sid}/questions/{question_id}/remark-request",
        json={"reason": "checking"},
        headers=student["headers"],
    )
    assert remark.status_code == 409


async def test_one_finalize_accepts_the_ai_marks(
    client,
    tutor,
    student,
    assignment_all_scheme,
    monkeypatch,
    fake_ai,  # noqa: F811
):
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    await _submit(client, assignment_all_scheme, student)
    sid = (
        await client.get(
            f"/api/v1/assignments/{assignment_all_scheme}/submissions",
            headers=tutor["headers"],
        )
    ).json()[0]["id"]

    # The tutor agrees with every mark: one press, no edits.
    final = await client.post(
        f"/api/v1/submissions/{sid}/finalize",
        params=await as_opened(client, tutor["headers"], sid),
        headers=tutor["headers"],
    )
    assert final.status_code == 200, final.text
    assert final.json()["status"] == "finalized"

    view = await client.get(
        f"/api/v1/assignments/{assignment_all_scheme}/my-submission",
        headers=student["headers"],
    )
    assert view.json()["status"] == "marked"
    assert view.json()["total"] == 5
    async with async_session() as session:
        assert (await session.scalars(select(Evidence))).all() != []
        # Signed off by the tutor, so no longer counted as standing unchecked.
        rows = (
            await session.scalars(select(QuestionMark).where(QuestionMark.submission_id == sid))
        ).all()
        assert rows and not any(r.auto_finalized or r.needs_review for r in rows)
    queue = await client.get("/api/v1/submissions/review-queue", headers=tutor["headers"])
    assert queue.json() == []
