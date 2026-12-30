"""Two people at one piece of work in the same moment (T-154).

Every write to a submission's marks holds the submission row, so whoever comes
second sees what the first did. **Postgres only**: SQLite drops FOR UPDATE, so
nothing here would wait and the tests would prove nothing. They run in CI's
"Backend tests (Postgres)" job.

Each test holds the row itself, starts both writers, waits until both are queued
behind it and lets go, so the order they go in is the order they were started."""

import asyncio
import contextlib
import os

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from app.db import async_session
from app.models import (
    QuestionMark,
    RemarkRequest,
    RemarkRequestStatus,
    Submission,
    SubmissionStatus,
)
from app.workers.jobs import process_one_job
from tests.conftest import PNG_BYTES
from tests.redo_world import (  # noqa: F401 — fixtures
    API,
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
from tests.test_marks_on_opened_work import (  # noqa: F401 — the autouse fixture
    BUSY,
    CHANGED,
    _ask_again,
    _decisions,
    _open,
    _refused,
    _return,
    _save,
    _stored,
    _the_tutor_signs_off,
    ai_marks_count,
)

pytestmark = pytest.mark.skipif(
    not os.environ.get("TEST_DATABASE_URL", "").startswith("postgresql"),
    reason="needs a real row lock: on SQLite the two would race with no lock at all",
)


@contextlib.asynccontextmanager
async def _holding(submission_id: int):
    async with async_session() as session:
        await session.execute(
            select(Submission.id).where(Submission.id == submission_id).with_for_update()
        )
        yield
        await session.rollback()


async def _until_waiting(count: int) -> None:
    """Until this many connections are queued on a lock."""
    async with asyncio.timeout(20), async_session() as session:
        while True:
            waiting = await session.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE datname = current_database() AND wait_event_type = 'Lock'"
                )
            )
            await session.rollback()
            if waiting >= count:
                return
            await asyncio.sleep(0.02)


async def _in_this_order(submission_id: int, first, second):
    """Both answers, with `first` at the front of the queue for the row."""
    async with _holding(submission_id):
        one = asyncio.create_task(first)
        await _until_waiting(1)
        two = asyncio.create_task(second)
        await _until_waiting(2)
    return await one, await two


@pytest.mark.parametrize("press", ["save", "return"])
@pytest.mark.parametrize("student_first", [True, False], ids=["pages-first", "marks-first"])
async def test_new_pages_and_the_tutors_marks_at_once_one_wins(attempt, press, student_first):  # noqa: F811
    seen = await _open(attempt)

    def tutor():
        if press == "save":
            return _save(attempt, _decisions(seen), seen["version"])
        return _return(attempt, seen["version"])

    sid = attempt.submission_id
    if student_first:
        pages, marks = await _in_this_order(sid, attempt.hand_in(), tutor())
        assert pages.status_code == 201, pages.text
        _refused(marks, CHANGED)
        submission, stored, evidence = await _stored(sid)
        assert submission.status == SubmissionStatus.submitted
        assert (stored, evidence) == ([], 0)
    else:
        marks, pages = await _in_this_order(sid, tutor(), attempt.hand_in())
        assert marks.status_code == 200, marks.text
        assert pages.status_code == 409, pages.text
        now = await _open(attempt)
        assert now["files"] == seen["files"]
        assert now["submitted_at"] == seen["submitted_at"]
        assert all(m["final_marks"] is not None for m in now["marks"])


async def test_ai_marks_that_land_between_save_and_return_are_looked_at_first(
    client,
    tutor,
    student,
    assignment_all_scheme,  # noqa: F811
    monkeypatch,
    fake_ai,
):
    """The tutor decides one question while the AI is still reading. Its mark for
    the other lands as soon as the save lets go of the work, so it is not in the
    save's answer, and the Return that follows is refused."""
    handed_in = await client.post(
        f"{API}/assignments/{assignment_all_scheme}/submissions",
        files=[("files", ("page1.png", PNG_BYTES, "image/png"))],
        headers=student["headers"],
    )
    sid = handed_in.json()["submission_id"]
    url = f"{API}/submissions/{sid}"
    seen = (await client.get(url, headers=tutor["headers"])).json()
    asked, answer_now = asyncio.Event(), asyncio.Event()
    answer = fake_ai(_confident_result())

    async def model(**kwargs):
        asked.set()
        await answer_now.wait()
        return await answer(**kwargs)

    monkeypatch.setattr("app.services.marking.structured_complete", model)
    marking = asyncio.create_task(process_one_job())
    await asyncio.wait_for(asked.wait(), 20)

    async with _holding(sid):
        saving = asyncio.create_task(
            client.put(
                f"{url}/marks",
                params={"version": seen["version"]},
                json=_decisions(seen)[:1],
                headers=tutor["headers"],
            )
        )
        await _until_waiting(1)
        answer_now.set()
        await _until_waiting(2)
    saved = await saving
    assert await marking is True
    assert saved.status_code == 200, saved.text
    assert [m["ai_marks"] for m in saved.json()["marks"]] == [None, None]

    now = (await client.get(url, headers=tutor["headers"])).json()
    # The tutor's own mark stood, and the AI filled in the other.
    assert [m["final_marks"] for m in now["marks"]] == [1, 3]
    returned = await client.post(
        f"{url}/finalize", params={"version": saved.json()["version"]}, headers=tutor["headers"]
    )
    _refused(returned, CHANGED)
    again = await client.post(
        f"{url}/finalize", params={"version": now["version"]}, headers=tutor["headers"]
    )
    assert again.status_code == 200, again.text


@pytest.mark.parametrize("student_first", [True, False], ids=["asked-first", "returned-first"])
async def test_a_question_asked_about_while_the_work_is_returned_is_never_lost(
    ai_marks_count,  # noqa: F811
    homework_attempt,  # noqa: F811
    student_first,
):
    sid = homework_attempt.submission_id
    async with async_session() as session:
        # Already with the tutor, so asking changes no status the student's
        # request can see before it holds the row.
        waiting = await session.get(Submission, sid)
        waiting.status = SubmissionStatus.needs_review
        await session.commit()
    seen = await _open(homework_attempt)
    ask = _ask_again(homework_attempt, seen["marks"][0]["question_id"])
    send_back = _return(homework_attempt, seen["version"])
    if student_first:
        asked, returned = await _in_this_order(sid, ask, send_back)
        _refused(returned, CHANGED)
    else:
        returned, asked = await _in_this_order(sid, send_back, ask)
        assert returned.status_code == 200, returned.text
    assert asked.status_code == 201, asked.text
    submission, _, _ = await _stored(sid)
    assert submission.status == SubmissionStatus.needs_review
    async with async_session() as session:
        assert (await session.scalar(select(RemarkRequest))).status == RemarkRequestStatus.open


@pytest.mark.parametrize("press", ["save", "return"])
async def test_a_childs_data_being_deleted_meanwhile_is_a_sentence(
    homework_attempt,  # noqa: F811
    press,
):
    """A deletion takes the marks and then the submission; the tutor's write
    takes them the other way round. The database refuses one of the two, and
    the tutor is asked to try again."""
    sid = homework_attempt.submission_id
    seen = await _open(homework_attempt)
    async with async_session() as deleting:
        await deleting.execute(
            select(QuestionMark.id).where(QuestionMark.submission_id == sid).with_for_update()
        )
        writing = asyncio.create_task(
            _save(homework_attempt, _decisions(seen), seen["version"])
            if press == "save"
            else _return(homework_attempt, seen["version"])
        )
        await _until_waiting(1)
        # The tutor's request has waited longest, so it is the one refused; the
        # deletion going first instead would leave nothing here to check.
        with contextlib.suppress(DBAPIError):
            await deleting.execute(
                select(Submission.id).where(Submission.id == sid).with_for_update()
            )
        await deleting.rollback()
    _refused(await writing, BUSY)
    assert await _open(homework_attempt) == seen
