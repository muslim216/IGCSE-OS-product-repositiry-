"""Marks go on the work the tutor opened (T-154).

The review page is given a `version` with the work and sends it back with the
marks and with Return. If anything it was shown has changed since, nothing is
written and the tutor is asked to look again. The same for homework, a past
paper and a mock.

What needs a real row lock is in `test_marks_races.py`."""

import pytest
from sqlalchemy import event, func, select
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import DBAPIError, OperationalError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.api import submissions as submissions_api
from app.config import get_settings
from app.db import async_session
from app.models import (
    Evidence,
    Job,
    JobStatus,
    MistakeSource,
    QuestionMark,
    RemarkRequest,
    RemarkRequestStatus,
    Submission,
    SubmissionStatus,
)
from app.schemas.homework import StudentAssignment, StudentMarkRow, StudentSubmissionView
from app.schemas.mock import MockSubmissionOut
from app.workers.jobs import process_one_job
from tests.conftest import PNG_BYTES
from tests.factories import (
    add_mistake,
    as_opened,
    make_mistake_category,
    org_id,
    register_other_tutor,
)
from tests.redo_world import (  # noqa: F401 — fixtures
    API,
    Attempt,
    _drain_due,
    _no_real_ai,
    assignment_all_scheme,
    attempt,
    homework_attempt,
    mock_attempt,
    mock_paper,
    past_paper,
    past_paper_attempt,
)
from tests.test_auto_marking import _confident_result

CHANGED = "This work has changed since you opened it. Check it again before you return it."
OUT_OF_DATE = "This page is out of date. Reload it, then check the marks."
BUSY = "This work is being changed by something else right now. Try again in a moment."
FINALIZED = "This submission is already finalized"


@pytest.fixture(autouse=True)
def _the_tutor_signs_off(monkeypatch):
    """The live setting: the AI's marks wait for the tutor, and the student may
    replace their pages until then."""
    monkeypatch.setattr(get_settings(), "marking_auto_finalize", False)


async def _open(work: Attempt) -> dict:
    resp = await work.client.get(
        f"{API}/submissions/{work.submission_id}", headers=work.tutor["headers"]
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _save(work: Attempt, marks: list[dict], version: str | None):
    return await work.client.put(
        f"{API}/submissions/{work.submission_id}/marks",
        params={} if version is None else {"version": version},
        json=marks,
        headers=work.tutor["headers"],
    )


async def _return(work: Attempt, version: str | None):
    return await work.client.post(
        f"{API}/submissions/{work.submission_id}/finalize",
        params={} if version is None else {"version": version},
        headers=work.tutor["headers"],
    )


def _decisions(opened: dict, marks: int = 1, feedback: str = "from the tutor") -> list[dict]:
    return [
        {"question_id": m["question_id"], "final_marks": marks, "final_feedback": feedback}
        for m in opened["marks"]
    ]


async def _stored(submission_id: int) -> tuple[Submission, list[QuestionMark], int]:
    """The submission, its marks and how many evidence rows exist."""
    async with async_session() as session:
        submission = await session.get(Submission, submission_id)
        marks = list(
            await session.scalars(
                select(QuestionMark)
                .where(QuestionMark.submission_id == submission_id)
                .order_by(QuestionMark.id)
            )
        )
        return submission, marks, await session.scalar(select(func.count(Evidence.id)))


def _refused(resp, detail: str) -> None:
    assert (resp.status_code, resp.json()["detail"]) == (409, detail)


# ---- new pages ----------------------------------------------------------------


@pytest.mark.parametrize("marked_again", [False, True], ids=["unmarked", "marked-again"])
async def test_marks_for_the_first_pages_do_not_go_on_the_new_ones(attempt, marked_again):  # noqa: F811
    seen = await _open(attempt)
    assert seen["status"] == "needs_review"

    assert (await attempt.hand_in()).status_code == 201
    if marked_again:
        await _drain_due()

    _refused(await _save(attempt, _decisions(seen), seen["version"]), CHANGED)
    _refused(await _return(attempt, seen["version"]), CHANGED)

    submission, marks, evidence = await _stored(attempt.submission_id)
    assert submission.status == (
        SubmissionStatus.needs_review if marked_again else SubmissionStatus.submitted
    )
    assert submission.finalized_at is None
    assert "from the tutor" not in [m.final_feedback for m in marks]
    assert len(marks) == (2 if marked_again else 0)
    assert evidence == 0
    # And the student may still replace them: nothing has been decided.
    assert (await attempt.hand_in()).status_code == 201


async def test_the_work_the_tutor_opened_is_saved_and_returned(attempt):  # noqa: F811
    seen = await _open(attempt)
    saved = await _save(attempt, _decisions(seen), seen["version"])
    assert saved.status_code == 200, saved.text
    # The answer is the page's new starting point: Return follows with it.
    assert saved.json()["version"] != seen["version"]
    assert saved.json() == await _open(attempt)

    done = await _return(attempt, saved.json()["version"])
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "finalized"
    _, marks, evidence = await _stored(attempt.submission_id)
    assert [m.final_marks for m in marks] == [1, 1]
    assert evidence > 0


async def test_a_page_that_sends_no_version_is_asked_to_reload(attempt):  # noqa: F811
    seen = await _open(attempt)
    _refused(await _save(attempt, _decisions(seen), None), OUT_OF_DATE)
    _refused(await _return(attempt, None), OUT_OF_DATE)
    assert await _open(attempt) == seen


# ---- marks that arrive, or are saved elsewhere, while the page is open ----------


async def test_marks_that_arrive_while_the_page_is_open_are_looked_at_first(
    client,
    tutor,
    student,
    assignment_all_scheme,  # noqa: F811
):
    handed_in = await client.post(
        f"{API}/assignments/{assignment_all_scheme}/submissions",
        files=[("files", ("page1.png", PNG_BYTES, "image/png"))],
        headers=student["headers"],
    )
    sid = handed_in.json()["submission_id"]
    before = await as_opened(client, tutor["headers"], sid)
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("app.services.marking.structured_complete", _answering(_confident_result()))
        assert await process_one_job() is True
    returned = await client.post(
        f"{API}/submissions/{sid}/finalize", params=before, headers=tutor["headers"]
    )
    _refused(returned, CHANGED)


def _answering(result):
    from tests.conftest import _fake_structured_complete

    return _fake_structured_complete(result)


async def test_a_second_tab_does_not_write_over_the_first(homework_attempt):  # noqa: F811
    seen = await _open(homework_attempt)
    first = await _save(homework_attempt, _decisions(seen, 2, "first tab"), seen["version"])
    assert first.status_code == 200, first.text
    _refused(
        await _save(homework_attempt, _decisions(seen, 0, "second tab"), seen["version"]), CHANGED
    )
    _, marks, _ = await _stored(homework_attempt.submission_id)
    assert [m.final_feedback for m in marks] == ["first tab", "first tab"]


async def test_marks_written_just_after_a_save_are_not_in_its_answer(
    homework_attempt,  # noqa: F811
    monkeypatch,
):
    """Save answers with what it saved. A mark written the moment it lets go of
    the work was not on the tutor's page, so the Return that follows is refused
    rather than sending it."""
    seen = await _open(homework_attempt)
    commit = AsyncSession.commit
    written = []

    async def commit_then_a_mark_arrives(self):
        await commit(self)
        if written:
            return
        written.append(True)
        async with async_session() as other:
            mark = await other.scalar(select(QuestionMark).order_by(QuestionMark.id.desc()))
            mark.ai_feedback = "a later reading"
            await commit(other)

    monkeypatch.setattr(AsyncSession, "commit", commit_then_a_mark_arrives)
    saved = await _save(homework_attempt, _decisions(seen)[:1], seen["version"])
    assert saved.status_code == 200, saved.text
    assert written
    assert "a later reading" not in [m["ai_feedback"] for m in saved.json()["marks"]]
    _refused(await _return(homework_attempt, saved.json()["version"]), CHANGED)


@pytest.mark.parametrize("press", ["save", "return"])
async def test_the_work_is_read_again_once_it_is_held(attempt, press, monkeypatch):  # noqa: F811
    """The ownership check loads the submission, and new pages may arrive before
    the lock is taken. What counts is the work as it is under the lock."""
    seen = await _open(attempt)
    owns = submissions_api._tutor_owns
    arrived = []

    async def owns_then_new_pages(db, user, submission):
        answer = await owns(db, user, submission)
        if not arrived:
            # Kept, so the session cannot let its earlier copy go and read a new
            # one by luck.
            arrived.append(submission)
            # The row alone, as `open_attempt` moves it: with the marks left as
            # they were, only the submission says these are other pages.
            async with async_session() as other:
                row = await other.get(Submission, attempt.submission_id)
                row.submitted_at = submissions_api.datetime.now(submissions_api.timezone.utc)
                await other.commit()
        return answer

    monkeypatch.setattr(submissions_api, "_tutor_owns", owns_then_new_pages)
    if press == "save":
        answer = await _save(attempt, _decisions(seen), seen["version"])
    else:
        answer = await _return(attempt, seen["version"])
    assert arrived
    _refused(answer, CHANGED)


@pytest.mark.parametrize("press", ["save", "return", "ask"])
async def test_the_submission_is_held_before_its_marks_are_read(
    ai_marks_count,
    homework_attempt,  # noqa: F811
    press,
):
    """SQLite drops FOR UPDATE, so the suite cannot show anyone waiting; what it
    can show is that Postgres is asked to hold the row, and asked first."""
    seen = await _open(homework_attempt)
    statements = []

    def record(state):
        statements.append(str(state.statement.compile(dialect=postgresql.dialect())))

    event.listen(Session, "do_orm_execute", record)
    try:
        if press == "save":
            answer = await _save(homework_attempt, _decisions(seen), seen["version"])
        elif press == "return":
            answer = await _return(homework_attempt, seen["version"])
        else:
            answer = await _ask_again(homework_attempt, seen["marks"][0]["question_id"])
    finally:
        event.remove(Session, "do_orm_execute", record)
    assert answer.status_code in (200, 201), answer.text
    held = [i for i, sql in enumerate(statements) if "FOR UPDATE" in sql]
    marks = [i for i, sql in enumerate(statements) if "question_marks" in sql]
    assert held
    assert "FROM submissions" in statements[held[0]]
    assert held[0] < marks[0]


async def test_returned_work_is_not_returned_or_saved_again(attempt):  # noqa: F811
    """Returning changes no mark, so the version is still the right one: it is
    the status that says the work is done with."""
    seen = await _open(attempt)
    assert (await _return(attempt, seen["version"])).status_code == 200
    assert (await _open(attempt))["version"] == seen["version"]
    _refused(await _return(attempt, seen["version"]), FINALIZED)
    _refused(await _save(attempt, _decisions(seen, 0), seen["version"]), FINALIZED)
    _, marks, _ = await _stored(attempt.submission_id)
    assert [m.final_marks for m in marks] == [2, 3]


# ---- what a tutor does on the page ----------------------------------------------


@pytest.fixture
def unsure_ai(monkeypatch, fake_ai):
    monkeypatch.setattr(
        "app.services.marking.structured_complete", fake_ai(_confident_result(confidence="low"))
    )


async def _unsure_homework(client, student, assignment_id) -> int:
    handed_in = await client.post(
        f"{API}/assignments/{assignment_id}/submissions",
        files=[("files", ("page1.png", PNG_BYTES, "image/png"))],
        headers=student["headers"],
    )
    assert handed_in.status_code == 201, handed_in.text
    await _drain_due()
    return handed_in.json()["submission_id"]


async def test_a_low_confidence_mark_the_tutor_leaves_as_it_is_can_be_returned(
    client,
    tutor,
    student,
    assignment_all_scheme,  # noqa: F811
    unsure_ai,
):
    """Pressing Return accepts the mark on screen: the page sends it as the
    tutor's, then finalizes."""
    sid = await _unsure_homework(client, student, assignment_all_scheme)
    url = f"{API}/submissions/{sid}"
    seen = (await client.get(url, headers=tutor["headers"])).json()
    assert [m["final_marks"] for m in seen["marks"]] == [None, None]
    # Finalize alone still will not settle a question nobody decided.
    alone = await client.post(
        f"{url}/finalize", params={"version": seen["version"]}, headers=tutor["headers"]
    )
    assert alone.status_code == 422

    saved = await client.put(
        f"{url}/marks",
        params={"version": seen["version"]},
        json=[
            {
                "question_id": m["question_id"],
                "final_marks": m["ai_marks"],
                "final_feedback": m["ai_feedback"],
            }
            for m in seen["marks"]
        ],
        headers=tutor["headers"],
    )
    assert saved.status_code == 200, saved.text
    done = await client.post(
        f"{url}/finalize", params={"version": saved.json()["version"]}, headers=tutor["headers"]
    )
    assert done.status_code == 200, done.text
    assert [(m["final_marks"], m["overridden"]) for m in done.json()["marks"]] == [
        (2, False),
        (3, False),
    ]


async def test_saving_feedback_alone_decides_no_mark(
    client,
    tutor,
    student,
    assignment_all_scheme,  # noqa: F811
    unsure_ai,
):
    sid = await _unsure_homework(client, student, assignment_all_scheme)
    url = f"{API}/submissions/{sid}"
    seen = (await client.get(url, headers=tutor["headers"])).json()
    saved = await client.put(
        f"{url}/marks",
        params={"version": seen["version"]},
        json=[
            {
                "question_id": seen["marks"][0]["question_id"],
                "final_marks": None,
                "final_feedback": "Show your working.",
            }
        ],
        headers=tutor["headers"],
    )
    assert saved.status_code == 200, saved.text
    first, second = saved.json()["marks"]
    assert (first["final_marks"], first["final_feedback"]) == (None, "Show your working.")
    assert first["needs_review"] is True
    assert (second["final_marks"], second["final_feedback"]) == (None, None)
    done = await client.post(
        f"{url}/finalize", params={"version": saved.json()["version"]}, headers=tutor["headers"]
    )
    assert done.status_code == 422


async def test_two_students_of_one_homework_are_two_pieces_of_work(
    client,
    tutor,
    group,
    homework_attempt,  # noqa: F811
):
    """Walking the queue shows the same questions again for the next student. The
    page of one is never the page of the other."""
    invite = await client.post(f"{API}/groups/{group['id']}/invites", headers=tutor["headers"])
    joined = await client.post(
        f"{API}/auth/register/student",
        json={
            "invite_code": invite.json()["code"],
            "name": "Omar",
            "email": "omar@example.com",
            "password": "password123",
        },
    )
    assert joined.status_code == 201, joined.text
    omar = {"Authorization": f"Bearer {joined.json()['tokens']['access_token']}"}
    second = await _unsure_homework(client, {"headers": omar}, homework_attempt.parent_id)

    sara_page = await _open(homework_attempt)
    omar_page = await as_opened(client, tutor["headers"], second)
    assert sara_page["version"] != omar_page["version"]
    crossed = await client.post(
        f"{API}/submissions/{second}/finalize",
        params={"version": sara_page["version"]},
        headers=tutor["headers"],
    )
    _refused(crossed, CHANGED)

    assert (await _return(homework_attempt, sara_page["version"])).status_code == 200
    # One student's work being returned does not disturb the other's page.
    done = await client.post(
        f"{API}/submissions/{second}/finalize", params=omar_page, headers=tutor["headers"]
    )
    assert done.status_code == 200, done.text


async def test_a_retagged_mistake_leaves_the_page_current(
    homework_attempt,  # noqa: F811
    student,
    subject,
):
    seen = await _open(homework_attempt)
    _, marks, _ = await _stored(homework_attempt.submission_id)
    async with async_session() as session:
        category = await make_mistake_category(
            session, organization_id=await org_id(session), subject_id=subject["id"]
        )
        await add_mistake(
            session,
            student_id=student["user"]["id"],
            mark_id=marks[0].id,
            category_id=category.id,
            severity=1,
            topic_ids=[],
            source=MistakeSource.ai,
        )
        await session.commit()
    now = await _open(homework_attempt)
    assert now["marks"][0]["mistakes"]
    assert now["version"] == seen["version"]


# ---- the student asks for a question to be looked at again ------------------------


@pytest.fixture
def ai_marks_count(monkeypatch):
    """Marks that count without a tutor, so there is something to contest."""
    monkeypatch.setattr(get_settings(), "marking_auto_finalize", True)


async def _ask_again(work: Attempt, question_id: int):
    return await work.client.post(
        f"{API}/submissions/{work.submission_id}/questions/{question_id}/remark-request",
        json={"reason": "I think I said that"},
        headers=work.student["headers"],
    )


async def test_a_question_to_look_at_again_makes_the_page_out_of_date(
    ai_marks_count,
    homework_attempt,  # noqa: F811
):
    seen = await _open(homework_attempt)
    asked = await _ask_again(homework_attempt, seen["marks"][0]["question_id"])
    assert asked.status_code == 201, asked.text
    _refused(await _save(homework_attempt, _decisions(seen), seen["version"]), CHANGED)
    now = await _open(homework_attempt)
    assert now["version"] != seen["version"]
    assert now["marks"][0]["remark_requested"] is True
    async with async_session() as session:
        assert (await session.scalar(select(RemarkRequest))).status == RemarkRequestStatus.open


async def test_a_question_asked_about_as_the_work_is_returned_reaches_the_tutor(
    ai_marks_count,
    homework_attempt,  # noqa: F811
    monkeypatch,
):
    """The work is with the tutor over the first question when the student asks
    about the second. The tutor returns it in the same moment, and the second
    question must still bring it back to them."""
    q1, q2 = [m["question_id"] for m in (await _open(homework_attempt))["marks"]]
    assert (await _ask_again(homework_attempt, q1)).status_code == 201
    held = submissions_api._held_and_reread
    returned = []

    async def returned_first(db, submission_id):
        if not returned:
            returned.append(True)
            page = await _open(homework_attempt)
            saved = await _save(homework_attempt, _decisions(page)[:1], page["version"])
            done = await _return(homework_attempt, saved.json()["version"])
            assert done.status_code == 200, done.text
        return await held(db, submission_id)

    monkeypatch.setattr(submissions_api, "_held_and_reread", returned_first)
    asked = await _ask_again(homework_attempt, q2)
    assert returned
    assert asked.status_code == 201, asked.text
    submission, _, _ = await _stored(homework_attempt.submission_id)
    assert submission.status == SubmissionStatus.needs_review


# ---- a marking job that fails after the work is settled ---------------------------


async def _homework_marked_while(client, student, assignment_id, meanwhile, monkeypatch) -> int:
    """Hand homework in and run its marking; `meanwhile(submission_id)` happens
    while the model is being asked, and then the model fails."""

    async def model(**_kwargs):
        async with async_session() as session:
            submission_id = await session.scalar(select(Submission.id))
        await meanwhile(submission_id)
        raise RuntimeError("the model did not answer")

    monkeypatch.setattr("app.services.marking.structured_complete", model)
    return await _unsure_homework(client, student, assignment_id)


async def test_a_failed_marking_leaves_returned_work_returned(
    client,
    tutor,
    student,
    assignment_all_scheme,  # noqa: F811
    monkeypatch,
):
    async def the_tutor_marks_it_by_hand(sid):
        url = f"{API}/submissions/{sid}"
        opened = (await client.get(url, headers=tutor["headers"])).json()
        saved = await client.put(
            f"{url}/marks",
            params={"version": opened["version"]},
            json=_decisions(opened),
            headers=tutor["headers"],
        )
        done = await client.post(
            f"{url}/finalize", params={"version": saved.json()["version"]}, headers=tutor["headers"]
        )
        assert done.status_code == 200, done.text

    sid = await _homework_marked_while(
        client, student, assignment_all_scheme, the_tutor_marks_it_by_hand, monkeypatch
    )
    submission, marks, _ = await _stored(sid)
    assert (submission.status, submission.ai_error) == (SubmissionStatus.finalized, None)
    assert [m.final_marks for m in marks] == [1, 1]
    async with async_session() as session:
        job = await session.scalar(select(Job).where(Job.type == "mark_submission"))
    # Finished, not queued to try again: there is nothing left to mark.
    assert job.status == JobStatus.done


async def test_a_failed_marking_leaves_work_another_marking_settled(
    client,
    student,
    assignment_all_scheme,  # noqa: F811
    monkeypatch,
):
    async def another_marking_settles_it(sid):
        async with async_session() as session:
            row = await session.get(Submission, sid)
            row.status = SubmissionStatus.auto_finalized
            await session.commit()

    sid = await _homework_marked_while(
        client, student, assignment_all_scheme, another_marking_settles_it, monkeypatch
    )
    submission, _, _ = await _stored(sid)
    assert (submission.status, submission.ai_error) == (SubmissionStatus.auto_finalized, None)


async def test_a_marking_that_fails_while_settling_still_says_so(
    ai_marks_count,
    client,
    student,
    assignment_all_scheme,  # noqa: F811
    monkeypatch,
    fake_ai,
):
    """Settled by this very job a moment before it failed is not settled: the
    marks never became evidence, and the tutor has to be told."""

    async def no_evidence(*_args):
        raise RuntimeError("the evidence could not be written")

    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    monkeypatch.setattr("app.services.marking.record_marks_as_evidence", no_evidence)
    sid = await _unsure_homework(client, student, assignment_all_scheme)
    submission, _, _ = await _stored(sid)
    assert submission.status == SubmissionStatus.ai_failed
    assert submission.ai_error


# ---- clashes, and who may do this at all --------------------------------------------


@pytest.mark.parametrize("press", ["save", "return", "ask"])
async def test_a_clash_with_another_writer_is_a_sentence(
    ai_marks_count,
    homework_attempt,  # noqa: F811
    press,
    monkeypatch,
):
    seen = await _open(homework_attempt)

    async def clash(*_args, **_kwargs):
        raise OperationalError("UPDATE question_marks", {}, Exception("deadlock detected"))

    monkeypatch.setattr(AsyncSession, "commit", clash)
    if press == "save":
        answer = await _save(homework_attempt, _decisions(seen), seen["version"])
    elif press == "return":
        answer = await _return(homework_attempt, seen["version"])
    else:
        answer = await _ask_again(homework_attempt, seen["marks"][0]["question_id"])
    monkeypatch.undo()
    _refused(answer, BUSY)
    assert await _open(homework_attempt) == seen


async def test_a_database_fault_is_not_called_a_clash(homework_attempt, monkeypatch):  # noqa: F811
    seen = await _open(homework_attempt)

    async def fault(*_args, **_kwargs):
        raise DBAPIError("UPDATE question_marks", {}, Exception("disk full"))

    monkeypatch.setattr(AsyncSession, "commit", fault)
    with pytest.raises(DBAPIError):
        await _return(homework_attempt, seen["version"])


@pytest.mark.parametrize("with_version", [True, False])
async def test_another_tutor_is_told_nothing(attempt, with_version):  # noqa: F811
    """`404` whether or not they send a version, and even the right one: the
    answer never says the work exists (`SEC-9`)."""
    seen = await _open(attempt)
    other = await register_other_tutor(attempt.client)
    version = seen["version"] if with_version else None
    params = {"version": version} if with_version else {}
    url = f"{API}/submissions/{attempt.submission_id}"
    saved = await attempt.client.put(
        f"{url}/marks", params=params, json=_decisions(seen), headers=other["headers"]
    )
    returned = await attempt.client.post(f"{url}/finalize", params=params, headers=other["headers"])
    for answer in (saved, returned):
        assert (answer.status_code, answer.json()["detail"]) == (404, "Submission not found")
    assert await _open(attempt) == seen


async def test_a_student_cannot_mark_their_own_work(homework_attempt, student):  # noqa: F811
    seen = await _open(homework_attempt)
    url = f"{API}/submissions/{homework_attempt.submission_id}"
    params = {"version": seen["version"]}
    saved = await homework_attempt.client.put(
        f"{url}/marks", params=params, json=_decisions(seen), headers=student["headers"]
    )
    returned = await homework_attempt.client.post(
        f"{url}/finalize", params=params, headers=student["headers"]
    )
    assert (saved.status_code, returned.status_code) == (403, 403)
    assert await _open(homework_attempt) == seen


def test_the_version_is_for_the_tutor_only():
    """It is made from the AI's drafts, which a student is never shown."""
    for shape in (StudentSubmissionView, StudentMarkRow, StudentAssignment, MockSubmissionOut):
        assert "version" not in shape.model_fields
