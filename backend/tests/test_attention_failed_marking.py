"""A past paper or a mock the AI could not mark is on the tutor's list.

`GET /assignments/attention` listed homework only, and the review queue holds
only work waiting on a review, so a failed past paper or mock reached nobody.
Each test here says who is shown a row, or which rows they are shown."""

import pytest
from sqlalchemy import select, update

from app.db import async_session
from app.models import (
    AssessableWork,
    Mock,
    Organization,
    PastPaper,
    PastPaperQuestion,
    Submission,
    SubmissionStatus,
    User,
    UserRole,
    WorkKind,
)
from app.models.base import utcnow
from app.services.work import create_work
from app.workers.jobs import process_one_job
from tests.factories import (
    as_opened,
    make_past_paper,
    make_user,
    publish_assignment,
    register_parent,
)
from tests.redo_world import _colleague_headers, _headers_for, _mock_hand_in
from tests.test_list_query_counts import _queries_for
from tests.test_mocks import mock_paper  # noqa: F401 — fixture
from tests.test_past_papers import (  # noqa: F401 — fixtures
    _attention,
    _log_attempt,
    _marking_double,
    past_paper,
    unreadable_paper,
)
from tests.test_retry_marking import ai_fails, failed_past_paper_attempt  # noqa: F401 — fixtures

API = "/api/v1"
KINDS = [WorkKind.past_paper, WorkKind.mock]
FAILED = SubmissionStatus.ai_failed


async def _add_mock(session, *, organization_id, subject_id, tutor_id, title="Mock", **kwargs):
    work = await create_work(
        session,
        kind=WorkKind.mock,
        organization_id=organization_id,
        subject_id=subject_id,
        title=title,
    )
    mock = Mock(
        work_id=work.id,
        organization_id=organization_id,
        subject_id=subject_id,
        tutor_id=tutor_id,
        title=title,
        paper_path="x",
        paper_name="x.pdf",
        paper_mime="application/pdf",
        **kwargs,
    )
    session.add(mock)
    await session.flush()
    return mock


async def _add_work(session, kind, **kwargs) -> PastPaper | Mock:
    add = make_past_paper if kind is WorkKind.past_paper else _add_mock
    return await add(session, **kwargs)


async def _hand_in(session, work_id, student_id, status=FAILED) -> int:
    submission = Submission(work_id=work_id, student_id=student_id, status=status)
    session.add(submission)
    await session.flush()
    return submission.id


def _ids(rows: list[dict]) -> list[int]:
    return sorted(row["submission_id"] for row in rows if row["submission_id"] is not None)


@pytest.fixture
async def home(tutor, subject, student) -> dict:
    """The fixture tutor's organization, as `_add_work` keyword arguments."""
    async with async_session() as session:
        user = await session.get(User, tutor["user"]["id"])
        return {
            "organization_id": user.organization_id,
            "subject_id": subject["id"],
            "tutor_id": user.id,
        }


async def _failed_work(home, student, kind, status=FAILED, **kwargs) -> int:
    async with async_session() as session:
        parent = await _add_work(session, kind, **{**home, **kwargs})
        sid = await _hand_in(session, parent.work_id, student["user"]["id"], status)
        await session.commit()
        return sid


# --- The row itself, through the real pipeline -------------------------------


async def test_a_failed_past_paper_is_listed(
    client,
    tutor,
    past_paper,  # noqa: F811
    failed_past_paper_attempt,  # noqa: F811
):
    async with async_session() as session:
        title = (await session.get(PastPaper, past_paper["id"])).title
    assert await _attention(client, tutor["headers"]) == [
        {
            "assignment_id": None,
            "past_paper_id": past_paper["id"],
            "mock_id": None,
            "assignment_title": title,
            "reason": "ai_failed",
            "detail": None,
            "submission_id": failed_past_paper_attempt,
            "student_name": "Sara",
        }
    ]


async def test_a_failed_mock_is_listed(client, tutor, student, mock_paper, ai_fails):  # noqa: F811
    assert (await _mock_hand_in(client, student, mock_paper["id"])()).status_code == 201
    assert await process_one_job() is True
    async with async_session() as session:
        submission = (await session.scalars(select(Submission))).one()
        assert submission.status is FAILED
        assert submission.ai_error

    assert await _attention(client, tutor["headers"]) == [
        {
            "assignment_id": None,
            "past_paper_id": None,
            "mock_id": mock_paper["id"],
            "assignment_title": "Mock Paper 1",
            "reason": "ai_failed",
            "detail": None,
            "submission_id": submission.id,
            "student_name": "Sara",
        }
    ]


async def test_the_row_goes_once_the_work_is_sent_back_to_the_ai(
    client,
    tutor,
    failed_past_paper_attempt,  # noqa: F811
):
    assert _ids(await _attention(client, tutor["headers"])) == [failed_past_paper_attempt]
    retried = await client.post(
        f"{API}/submissions/{failed_past_paper_attempt}/retry-marking", headers=tutor["headers"]
    )
    assert retried.status_code == 200
    assert await _attention(client, tutor["headers"]) == []


@pytest.fixture(params=["past_paper", "mock_paper"])
def ready_work(request) -> tuple[WorkKind, dict]:
    """A past paper, then a mock, whose questions have been read."""
    kind = WorkKind.mock if request.param == "mock_paper" else WorkKind.past_paper
    return kind, request.getfixturevalue(request.param)


async def test_work_is_listed_from_review_until_it_is_returned(
    client, tutor, student, ready_work, monkeypatch, fake_ai
):
    """Waiting for review, it is on this list and in the queue under the same
    id, so a screen showing both can show it once. With every mark saved it
    leaves the queue and stays here until the tutor returns it."""
    kind, parent = ready_work
    monkeypatch.setattr(
        "app.services.marking.structured_complete", _marking_double(fake_ai, confidence="low")
    )
    hand_in = (
        _mock_hand_in(client, student, parent["id"])()
        if kind is WorkKind.mock
        else _log_attempt(client, student, parent["id"])
    )
    assert (await hand_in).status_code == 201
    assert await process_one_job() is True

    [row] = await _attention(client, tutor["headers"])
    assert row["reason"] == "needs_review"
    assert row[f"{kind.value}_id"] == parent["id"]
    sid = row["submission_id"]
    queue = await client.get(f"{API}/submissions/review-queue", headers=tutor["headers"])
    assert _ids(queue.json()) == [sid]
    today = await client.get(f"{API}/today", headers=tutor["headers"])
    assert today.json()["review_count"] == 1

    url = f"{API}/submissions/{sid}"
    marks = (await client.get(url, headers=tutor["headers"])).json()["marks"]
    saved = await client.put(
        f"{url}/marks",
        params=await as_opened(client, tutor["headers"], sid),
        json=[{"question_id": m["question_id"], "final_marks": 1} for m in marks],
        headers=tutor["headers"],
    )
    assert saved.json()["status"] == "ai_marked"
    [row] = await _attention(client, tutor["headers"])
    assert (row["submission_id"], row["reason"]) == (sid, "ai_marked")
    queue = await client.get(f"{API}/submissions/review-queue", headers=tutor["headers"])
    assert queue.json() == []

    done = await client.post(
        f"{url}/finalize",
        params=await as_opened(client, tutor["headers"], sid),
        headers=tutor["headers"],
    )
    assert done.status_code == 200, done.text
    assert await _attention(client, tutor["headers"]) == []


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize(
    "status",
    [
        SubmissionStatus.submitted,
        SubmissionStatus.marking,
        SubmissionStatus.auto_finalized,
        SubmissionStatus.finalized,
    ],
)
async def test_work_waiting_on_nobody_is_not_listed(client, tutor, student, home, kind, status):
    await _failed_work(home, student, kind, status)
    assert await _attention(client, tutor["headers"]) == []


# --- Who sees it (QA-12, SEC-7) ----------------------------------------------


@pytest.fixture
async def two_organizations(client, tutor, student, home) -> dict:
    """Failed work of both kinds in two organizations, all in one subject, so
    nothing but the organization can tell the rows apart. `ids` names each
    submission; the keys beside it are headers."""
    colleague = await _colleague_headers()
    async with async_session() as session:
        rival_org = Organization(name="Rival")
        session.add(rival_org)
        await session.flush()
        rival_org_id = rival_org.id
        await session.commit()
    rival = await _headers_for(UserRole.tutor, "rival@example.com", rival_org_id)
    sara = student["user"]["id"]
    async with async_session() as session:

        async def user_id(email: str) -> int:
            return (await session.scalars(select(User.id).where(User.email == email))).one()

        away = {
            "organization_id": rival_org_id,
            "subject_id": home["subject_id"],
            "tutor_id": await user_id("rival@example.com"),
        }
        theirs = {**home, "tutor_id": await user_id("colleague@example.com")}
        ravi = await make_user(
            session,
            organization_id=rival_org_id,
            role=UserRole.student,
            name="Ravi",
            email="ravi@example.com",
        )
        ids = {}
        for name, kind, scope, student_id in (
            ("home paper", WorkKind.past_paper, home, sara),
            ("home mock", WorkKind.mock, home, sara),
            ("colleague mock", WorkKind.mock, theirs, sara),
            ("away paper", WorkKind.past_paper, away, ravi.id),
            ("away mock", WorkKind.mock, away, ravi.id),
            # Sara belongs to the home organization and answered the rival's
            # paper: it is the rival's work, whoever handed it in.
            ("visitor paper", WorkKind.past_paper, away, sara),
        ):
            parent = await _add_work(session, kind, title=name, **scope)
            ids[name] = await _hand_in(session, parent.work_id, student_id)
        await session.commit()
    return {
        "ids": ids,
        "tutor": tutor["headers"],
        "colleague": colleague,
        "admin": await _headers_for(UserRole.admin, "boss@example.com", home["organization_id"]),
        "rival": rival,
        "rival admin": await _headers_for(UserRole.admin, "rival-boss@example.com", rival_org_id),
    }


@pytest.mark.parametrize(
    ("who", "seen"),
    [
        ("tutor", ["home paper", "home mock"]),
        ("colleague", ["home paper", "colleague mock"]),
        ("admin", ["home paper", "home mock", "colleague mock"]),
        ("rival", ["away paper", "away mock", "visitor paper"]),
        ("rival admin", ["away paper", "away mock", "visitor paper"]),
    ],
)
async def test_each_tutor_sees_exactly_the_work_they_may_open(client, two_organizations, who, seen):
    rows = await _attention(client, two_organizations[who])
    assert {row["assignment_title"]: row["submission_id"] for row in rows} == {
        name: two_organizations["ids"][name] for name in seen
    }
    assert len(rows) == len(seen)
    for row in rows:
        opened = await client.get(
            f"{API}/submissions/{row['submission_id']}", headers=two_organizations[who]
        )
        assert opened.status_code == 200, row


@pytest.mark.parametrize("kind", KINDS)
async def test_a_row_whose_two_organizations_disagree_is_shown_to_neither(
    client, tutor, student, home, kind
):
    """The parent row and the paper or mock each carry the organization. If the
    two ever differed, the title would come from one and the permission from
    the other."""
    sid = await _failed_work(home, student, kind)
    async with async_session() as session:
        rival_org = Organization(name="Rival")
        session.add(rival_org)
        await session.flush()
        work_id = select(Submission.work_id).where(Submission.id == sid).scalar_subquery()
        await session.execute(
            update(AssessableWork)
            .where(AssessableWork.id == work_id)
            .values(organization_id=rival_org.id)
        )
        rival_org_id = rival_org.id
        await session.commit()

    assert await _attention(client, tutor["headers"]) == []
    home_admin = await _headers_for(UserRole.admin, "boss@example.com", home["organization_id"])
    assert await _attention(client, home_admin) == []
    rival_admin = await _headers_for(UserRole.admin, "rival@example.com", rival_org_id)
    assert await _attention(client, rival_admin) == []


@pytest.mark.parametrize(
    ("kind", "child"),
    [
        (WorkKind.past_paper, None),
        (WorkKind.past_paper, WorkKind.mock),
        (WorkKind.mock, None),
        (WorkKind.mock, WorkKind.past_paper),
    ],
)
async def test_work_without_the_paper_it_names_is_left_out(
    client, tutor, student, home, kind, child
):
    """No paper or mock behind the work, or one of the wrong kind: dropped, not
    an error for the whole list."""
    async with async_session() as session:
        if child is None:
            work = await create_work(
                session,
                kind=kind,
                organization_id=home["organization_id"],
                subject_id=home["subject_id"],
                title="Lost",
            )
        else:
            parent = await _add_work(session, child, **home)
            work = await session.get(AssessableWork, parent.work_id)
            work.kind = kind
        await _hand_in(session, work.id, student["user"]["id"])
        await session.commit()

    assert await _attention(client, tutor["headers"]) == []


async def test_a_student_and_a_parent_are_refused(client, tutor, student):
    parent = await register_parent(client, tutor, student)
    for who in (student, parent):
        resp = await client.get(f"{API}/assignments/attention", headers=who["headers"])
        assert resp.status_code == 403


# --- A child whose data is being erased --------------------------------------


@pytest.mark.parametrize("column", ["erasure_requested_at", "deleted_at"])
async def test_a_child_awaiting_erasure_is_in_no_row(client, tutor, student, group, home, column):
    """Every kind, homework included. Cancelling the request clears the same
    column, and the work is waiting again."""
    async with async_session() as session:
        homework = await publish_assignment(
            session,
            group_id=group["id"],
            subject_id=home["subject_id"],
            organization_id=home["organization_id"],
        )
        sids = [await _hand_in(session, homework.work_id, student["user"]["id"])]
        await session.commit()
    sids += [await _failed_work(home, student, kind) for kind in KINDS]

    async def _set(value) -> None:
        async with async_session() as session:
            setattr(await session.get(User, student["user"]["id"]), column, value)
            await session.commit()

    assert _ids(await _attention(client, tutor["headers"])) == sorted(sids)
    await _set(utcnow())
    assert await _attention(client, tutor["headers"]) == []
    await _set(None)
    assert _ids(await _attention(client, tutor["headers"])) == sorted(sids)


# --- Order, unreadable papers, cost ------------------------------------------


async def test_failures_come_before_work_that_is_only_waiting(client, tutor, student, group, home):
    """The tutor's home shows the first few rows, so waiting homework must not
    push a failed paper off it."""
    async with async_session() as session:
        for status in [SubmissionStatus.needs_review] * 6 + [FAILED]:
            homework = await publish_assignment(
                session,
                group_id=group["id"],
                subject_id=home["subject_id"],
                organization_id=home["organization_id"],
            )
            await _hand_in(session, homework.work_id, student["user"]["id"], status)
        await session.commit()
    await _failed_work(home, student, WorkKind.mock, SubmissionStatus.ai_marked)
    await _failed_work(home, student, WorkKind.past_paper)
    await _failed_work(home, student, WorkKind.mock)
    async with async_session() as session:
        await make_past_paper(session, **home, extraction_error="No questions were found")
        await session.commit()

    reasons = [row["reason"] for row in await _attention(client, tutor["headers"])]
    assert sorted(reasons[:4]) == ["ai_failed", "ai_failed", "ai_failed", "extraction_failed"]
    assert sorted(reasons[4:]) == ["ai_marked"] + ["needs_review"] * 6


async def test_an_unreadable_paper_is_one_row_not_one_per_student(client, tutor, student, home):
    """The paper's own row is the fix; an attempt opens a page with nothing to
    mark. Work on it that is not failed still waits, and so does a failed
    attempt for a tutor whose list does not hold the paper."""
    waiting = await _failed_work(
        home,
        student,
        WorkKind.past_paper,
        SubmissionStatus.needs_review,
        extraction_error="No questions were found",
    )
    async with async_session() as session:
        paper = (await session.scalars(select(PastPaper))).one()
        failed = []
        for name in ("Ann", "Ben"):
            child = await make_user(
                session,
                organization_id=home["organization_id"],
                role=UserRole.student,
                name=name,
                email=f"{name}@example.com",
            )
            failed.append(await _hand_in(session, paper.work_id, child.id))
        await session.commit()
        paper_id = paper.id
    readable = await _failed_work(home, student, WorkKind.past_paper)

    rows = await _attention(client, tutor["headers"])
    assert _ids(rows) == sorted([waiting, readable])
    unread = [row for row in rows if row["reason"] == "extraction_failed"]
    assert [row["past_paper_id"] for row in unread] == [paper_id]

    everything = sorted([waiting, readable, *failed])
    assert _ids(await _attention(client, await _colleague_headers())) == everything


async def test_removing_an_unread_paper_leaves_no_row_nobody_can_clear(
    client, tutor, student, home
):
    """With no questions the attempt cannot be marked, retried or returned. A
    removed paper that was read still can, so its failed attempt stays."""
    unread = await _failed_work(home, student, WorkKind.past_paper, extraction_error="Unreadable")
    read = await _failed_work(home, student, WorkKind.past_paper)
    mock = await _failed_work(home, student, WorkKind.mock)
    async with async_session() as session:
        papers = {
            sid: (
                await session.scalars(
                    select(PastPaper)
                    .join(Submission, Submission.work_id == PastPaper.work_id)
                    .where(Submission.id == sid)
                )
            ).one()
            for sid in (unread, read)
        }
        session.add(
            PastPaperQuestion(
                past_paper_id=papers[read].id,
                position=1,
                number="1",
                text_summary="Name the bond",
                max_marks=2,
                has_mark_scheme=False,
            )
        )
        await session.commit()
        ids = [paper.id for paper in papers.values()]
    colleague = await _colleague_headers()
    assert _ids(await _attention(client, colleague)) == sorted([unread, read])

    for paper_id in ids:
        gone = await client.delete(f"{API}/past-papers/{paper_id}", headers=tutor["headers"])
        assert gone.status_code == 204, gone.text
    assert _ids(await _attention(client, tutor["headers"])) == sorted([read, mock])
    assert _ids(await _attention(client, colleague)) == [read]


async def test_the_list_costs_the_same_however_long_it_is(client, tutor, student, home):
    url = f"{API}/assignments/attention"
    for kind in KINDS:
        await _failed_work(home, student, kind)
    before, rows = await _queries_for(client, url, tutor["headers"])
    assert len(rows) == 2
    for kind in KINDS * 5:
        await _failed_work(home, student, kind)
    after, rows = await _queries_for(client, url, tutor["headers"])
    assert len(set(_ids(rows))) == len(rows) == 12
    assert after == before


# --- Returning work nobody could read ----------------------------------------


async def test_work_with_no_questions_cannot_be_returned(
    client,
    tutor,
    student,
    unreadable_paper,  # noqa: F811
):
    """There is no mark to return, and returning it would tell the student it is
    marked and stop them handing it in again."""
    assert (await _log_attempt(client, student, unreadable_paper["id"])).status_code == 201
    assert await process_one_job() is True
    async with async_session() as session:
        sid = (await session.scalars(select(Submission.id))).one()

    resp = await client.post(
        f"{API}/submissions/{sid}/finalize",
        params=await as_opened(client, tutor["headers"], sid),
        headers=tutor["headers"],
    )

    assert resp.status_code == 422
    assert resp.json()["detail"] == (
        "This work has no questions to mark yet, so there is nothing to return"
    )
    async with async_session() as session:
        submission = await session.get(Submission, sid)
        assert submission.status is FAILED
        assert submission.finalized_at is None
