"""What the Students list says about each student (T-136): their last homework,
their average, their last five marks and whether a parent is linked. Each is the
tutor's own class's, only from work that has been returned, and absent rather
than nought when there is nothing to say."""

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select, update

from app.db import async_session
from app.models import (
    AssessableWork,
    Assignment,
    AssignmentQuestion,
    AssignmentStatus,
    AttemptRedo,
    Group,
    GroupMember,
    Invite,
    InviteKind,
    Mock,
    MockQuestion,
    PastPaperQuestion,
    QuestionMark,
    Subject,
    Submission,
    SubmissionStatus,
    UserRole,
    WorkKind,
)
from app.services.averaging import fetch_marked_rows_for, subject_averaging
from app.services.invites import build_invite, is_expired, not_expired
from app.services.work import create_work
from tests.factories import (
    link_parent,
    make_past_paper,
    make_user,
    publish_assignment,
    register_other_tutor,
    subject_defaults,
    submit_work,
)
from tests.test_list_query_counts import _queries_for
from tests.test_tutor_lists import STUDENTS, _at, _enrol, _group, _join, _org_id

NOW = datetime.now(timezone.utc)
SETTLED = SubmissionStatus.finalized
_UNSET = object()


@pytest.fixture
async def ann(client, tutor, subject):
    """One class, one student who joined long before any of the work."""
    org = await _org_id(tutor)
    group = await _group(client, tutor, subject, "Chem A")
    sid = await _enrol(group["id"], org, "Ann", "ann@example.com")
    await _joined(group["id"], sid, _at(1) - timedelta(days=100))
    return {"id": sid, "group_id": group["id"], "subject_id": subject["id"], "org": org}


async def _joined(group_id: int, student_id: int, at: datetime) -> None:
    async with async_session() as s:
        await s.execute(
            update(GroupMember)
            .where(GroupMember.group_id == group_id, GroupMember.student_id == student_id)
            .values(created_at=at)
        )
        await s.commit()


async def _set_homework(who, *, day=1, due_at=None, status=AssignmentStatus.published) -> int:
    async with async_session() as s:
        a = await publish_assignment(
            s,
            group_id=who["group_id"],
            subject_id=who["subject_id"],
            organization_id=who["org"],
            title="Secret title",
            created_at=_at(day),
            due_at=due_at,
        )
        a.status = status
        await s.commit()
        return a.id


async def _hand_in(
    assignment_id: int,
    student_id: int,
    status=SETTLED,
    marks=(),
    *,
    submitted_at=None,
    finalized_at=None,
) -> int:
    """`marks` is one (final mark or None, out of) pair per question."""
    async with async_session() as s:
        a = await s.get(Assignment, assignment_id)
        sub = await submit_work(
            s,
            assignment=a,
            student_id=student_id,
            status=status,
            submitted_at=submitted_at or _at(20),
            finalized_at=finalized_at,
        )
        for i, (got, out_of) in enumerate(marks):
            q = AssignmentQuestion(
                assignment_id=a.id, position=i, number=str(i), text_summary="q", max_marks=out_of
            )
            s.add(q)
            await s.flush()
            s.add(QuestionMark(submission_id=sub.id, question_id=q.id, final_marks=got))
        await s.commit()
        return sub.id


async def _returned(who, marks, *, day=1, status=SETTLED, **when) -> int:
    return await _hand_in(await _set_homework(who, day=day), who["id"], status, marks, **when)


async def _paper(who, got, out_of) -> None:
    async with async_session() as s:
        paper = await make_past_paper(s, organization_id=who["org"], subject_id=who["subject_id"])
        sub = Submission(work_id=paper.work_id, student_id=who["id"], status=SETTLED)
        q = PastPaperQuestion(
            past_paper_id=paper.id, position=0, number="1", text_summary="q", max_marks=out_of
        )
        s.add_all([sub, q])
        await s.flush()
        s.add(QuestionMark(submission_id=sub.id, past_paper_question_id=q.id, final_marks=got))
        await s.commit()


async def _mock(who, tutor, got, out_of) -> None:
    async with async_session() as s:
        work = await create_work(
            s,
            kind=WorkKind.mock,
            organization_id=who["org"],
            subject_id=who["subject_id"],
            title="Mock",
        )
        mock = Mock(
            organization_id=who["org"],
            tutor_id=tutor["user"]["id"],
            subject_id=who["subject_id"],
            title="Mock",
            paper_path="p",
            paper_name="p",
            paper_mime="application/pdf",
            work_id=work.id,
        )
        sub = Submission(work_id=work.id, student_id=who["id"], status=SETTLED)
        s.add_all([mock, sub])
        await s.flush()
        q = MockQuestion(
            mock_id=mock.id, position=0, number="1", text_summary="q", max_marks=out_of
        )
        s.add(q)
        await s.flush()
        s.add(QuestionMark(submission_id=sub.id, mock_question_id=q.id, final_marks=got))
        await s.commit()


async def _rows(client, tutor) -> dict[int, dict]:
    resp = await client.get(STUDENTS, headers=tutor["headers"])
    assert resp.status_code == 200, resp.text
    return {r["id"]: r for r in resp.json()["items"]}


async def _class(client, tutor, student_id, group_id=None) -> dict:
    classes = (await _rows(client, tutor))[student_id]["classes"]
    return next(c for c in classes if group_id in (None, c["group_id"]))


async def _last(client, tutor, who) -> dict | None:
    return (await _class(client, tutor, who["id"]))["last_homework"]


# --- Last homework -----------------------------------------------------------


async def test_nothing_set_is_absent_never_nought(client, tutor, ann):
    row = await _class(client, tutor, ann["id"])
    assert row["subject_id"] == ann["subject_id"]
    assert (row["last_homework"], row["average"], row["recent"]) == (None, None, [])


@pytest.mark.parametrize(
    ("status", "state"),
    [
        (SubmissionStatus.submitted, "marking"),
        (SubmissionStatus.marking, "marking"),
        (SubmissionStatus.ai_marked, "to_check"),
        (SubmissionStatus.ai_failed, "to_check"),
        (SubmissionStatus.needs_review, "to_check"),
        (SubmissionStatus.auto_finalized, "returned"),
        (SubmissionStatus.finalized, "returned"),
    ],
)
async def test_marks_show_only_once_the_work_is_returned(client, tutor, ann, status, state):
    """Every status there is. A draft holds marks too, so the marks prove nothing."""
    await _returned(ann, [(31, 36), (5, 5)], status=status)
    row = await _class(client, tutor, ann["id"])
    returned = state == "returned"
    assert row["last_homework"] == {
        "state": state,
        "due_at": None,
        "awarded": 36 if returned else None,
        "available": 41 if returned else None,
    }
    assert row["average"] == (87.8 if returned else None)
    assert row["recent"] == ([87.8] if returned else [])


def test_the_status_test_above_covers_every_status():
    mark = test_marks_show_only_once_the_work_is_returned.pytestmark[0]
    assert {status for status, _ in mark.args[1]} == set(SubmissionStatus)


async def test_returned_with_no_question_marked_has_no_figures(client, tutor, ann):
    await _returned(ann, [(None, 10)])
    row = await _class(client, tutor, ann["id"])
    assert row["last_homework"]["state"] == "returned"
    assert (row["last_homework"]["awarded"], row["last_homework"]["available"]) == (None, None)
    assert (row["average"], row["recent"]) == (None, [])


async def test_a_mark_with_no_question_behind_it_is_left_out(client, tutor, ann):
    """One such row must not break the list, or lift the average of the piece it is in."""
    good = await _returned(ann, [(5, 10)], day=1)
    alone = await _returned(ann, [], day=2)
    async with async_session() as s:
        s.add_all([QuestionMark(submission_id=i, final_marks=9) for i in (good, alone)])
        await s.commit()
    row = await _class(client, tutor, ann["id"])
    assert (row["average"], row["recent"]) == (50.0, [50.0])
    assert row["last_homework"]["awarded"] is None


@pytest.mark.parametrize("due_at", [None, NOW + timedelta(days=3), NOW - timedelta(days=3)])
async def test_not_handed_in_carries_its_due_date(client, tutor, ann, due_at):
    await _set_homework(ann, due_at=due_at)
    last = await _last(client, tutor, ann)
    assert last["state"] == "not_handed_in"
    said = last["due_at"] and datetime.fromisoformat(last["due_at"]).replace(tzinfo=timezone.utc)
    assert said == due_at


async def test_last_is_the_newest_made_and_closed_counts_but_a_draft_does_not(client, tutor, ann):
    old = await _set_homework(ann, day=1, due_at=NOW + timedelta(days=30))
    await _hand_in(old, ann["id"], SubmissionStatus.submitted)
    assert (await _last(client, tutor, ann))["state"] == "marking"
    # Made at the same moment: the later row is the newer one.
    await _set_homework(ann, day=2)
    closed = await _set_homework(ann, day=2, status=AssignmentStatus.closed)
    await _hand_in(closed, ann["id"], marks=[(1, 2)])
    for draft in (
        AssignmentStatus.extracting,
        AssignmentStatus.extraction_failed,
        AssignmentStatus.review,
    ):
        await _set_homework(ann, day=5, status=draft)
    assert (await _last(client, tutor, ann))["state"] == "returned"


async def test_homework_due_before_the_student_joined_is_not_theirs(client, tutor, ann):
    """The rule `missing_handins` counts by. A classmate who was there still owes it."""
    ben = await _enrol(ann["group_id"], ann["org"], "Ben", "ben@example.com")
    await _joined(ann["group_id"], ben, _at(10))
    await _set_homework(ann, day=1, due_at=_at(10))
    newer = await _set_homework(ann, day=2, due_at=_at(9))
    rows = await _rows(client, tutor)
    due = {i: rows[i]["classes"][0]["last_homework"]["due_at"][:10] for i in (ann["id"], ben)}
    # Due the moment Ben joined is still his; due the day before is not.
    assert due == {ann["id"]: "2026-09-09", ben: "2026-09-10"}
    # Handed in anyway, so it is his after all.
    await _hand_in(newer, ben, SubmissionStatus.submitted)
    assert (await _last(client, tutor, {"id": ben}))["state"] == "marking"

    late = await _enrol(ann["group_id"], ann["org"], "Cy", "cy@example.com")
    assert await _last(client, tutor, {"id": late}) is None


async def test_a_redo_is_asked_for_again_until_the_new_work_arrives(client, tutor, ann):
    hw = await _set_homework(ann, due_at=NOW - timedelta(days=5))
    async with async_session() as s:
        s.add(
            AttemptRedo(
                organization_id=ann["org"],
                work_id=(await s.get(Assignment, hw)).work_id,
                student_id=ann["id"],
                allowed_by_id=tutor["user"]["id"],
                previous_submission_id=999,
                record={},
            )
        )
        await s.commit()
    ben = await _enrol(ann["group_id"], ann["org"], "Ben", "ben@example.com")
    await _joined(ann["group_id"], ben, _at(1))
    assert (await _last(client, tutor, ann))["state"] == "redo"
    # One student's redo says nothing about the next.
    assert (await _last(client, tutor, {"id": ben}))["state"] == "not_handed_in"
    await _hand_in(hw, ann["id"], SubmissionStatus.submitted)
    assert (await _last(client, tutor, ann))["state"] == "marking"


# --- Average and last five ---------------------------------------------------


async def test_the_average_is_the_student_pages_own_over_all_three_kinds(client, tutor, ann):
    await _returned(ann, [(8, 10), (None, 10)])  # 80, the blank left out
    await _paper(ann, 1, 3)  # 33.3
    await _mock(ann, tutor, 9, 10)  # 90
    async with async_session() as s:
        page = await subject_averaging(s, ann["id"], ann["subject_id"])
    row = await _class(client, tutor, ann["id"])
    assert row["average"] == page.score == 67.8
    assert page.marked_piece_count == 3
    assert sorted(row["recent"]) == [33.3, 80.0, 90.0]


async def test_last_five_are_the_latest_returned_oldest_first(client, tutor, ann):
    # Returned in another order than they were made, one with no return date of
    # its own, and two at the same moment.
    for score, when in [
        (1, {"finalized_at": _at(28)}),
        (2, {"finalized_at": _at(21)}),
        (3, {"finalized_at": _at(25), "submitted_at": _at(2)}),
        (4, {"submitted_at": _at(26)}),
        (5, {"finalized_at": _at(27)}),
        (6, {"finalized_at": _at(27)}),
    ]:
        await _returned(ann, [(score, 10)], **when)
    row = await _class(client, tutor, ann["id"])
    assert row["recent"] == [30.0, 40.0, 50.0, 60.0, 10.0]
    assert row["average"] == 35.0  # all six


async def test_a_real_nought_is_a_mark(client, tutor, ann):
    await _returned(ann, [(0, 10)])
    row = await _class(client, tutor, ann["id"])
    assert (row["average"], row["recent"]) == (0.0, [0.0])


# --- Whose marks -------------------------------------------------------------


async def _physics(org: int) -> int:
    async with async_session() as s:
        subject = Subject(
            **{**await subject_defaults(s), "organization_id": org},
            exam_board="Edexcel IGCSE",
            code="4PH1",
            name="Physics",
            grade_scale="9-1",
        )
        s.add(subject)
        await s.commit()
        return subject.id


async def _colleagues_class(org: int, subject_id: int, student_ids) -> int:
    async with async_session() as s:
        col = await make_user(
            s, organization_id=org, role=UserRole.tutor, name="Col", email="col@example.com"
        )
        group = Group(
            organization_id=org, tutor_id=col.id, subject_id=subject_id, name="Col's class"
        )
        s.add(group)
        await s.flush()
        s.add_all(GroupMember(group_id=group.id, student_id=i) for i in student_ids)
        await s.commit()
        return group.id


async def test_two_classes_each_show_their_own_subjects_marks(client, tutor, ann):
    physics = await _physics(ann["org"])
    second = await _group(client, tutor, {"id": physics}, "Physics A")
    await _join(second["id"], ann["id"])
    there = {**ann, "group_id": second["id"], "subject_id": physics}
    await _returned(ann, [(9, 10)])
    await _returned(there, [(2, 10)])
    chem = await _class(client, tutor, ann["id"], ann["group_id"])
    phys = await _class(client, tutor, ann["id"], second["id"])
    assert (chem["average"], chem["recent"], chem["last_homework"]["awarded"]) == (90, [90], 9)
    assert (phys["average"], phys["recent"], phys["last_homework"]["awarded"]) == (20, [20], 2)


async def test_marks_are_read_for_the_exact_students_and_subjects_asked_for(client, tutor, ann):
    """Two subjects crossed between two tutors: each student's other subject is
    the other tutor's, and is not read at all."""
    physics = await _physics(ann["org"])
    second = await _group(client, tutor, {"id": physics}, "Physics A")
    ben = await _enrol(second["id"], ann["org"], "Ben", "ben@example.com")
    col = await _colleagues_class(ann["org"], physics, [ann["id"]])
    await _returned(ann, [(9, 10)])
    await _returned({**ann, "group_id": col, "subject_id": physics}, [(1, 10)])
    await _returned({**ann, "id": ben, "group_id": second["id"], "subject_id": physics}, [(5, 10)])

    wanted = {(ann["id"], ann["subject_id"]), (ben, physics)}
    async with async_session() as s:
        found = await fetch_marked_rows_for(s, wanted)
        assert await fetch_marked_rows_for(s, set()) == {}
    assert set(found) == wanted
    rows = await _rows(client, tutor)
    assert [c["average"] for c in rows[ann["id"]]["classes"]] == [90.0]
    assert [c["average"] for c in rows[ben]["classes"]] == [50.0]


async def test_a_colleagues_work_in_the_subject_counts_as_a_figure_alone(client, tutor, ann):
    """As on the student's own page. Nothing says whose or which piece it was."""
    col = await _colleagues_class(ann["org"], ann["subject_id"], [ann["id"]])
    await _returned({**ann, "group_id": col}, [(5, 10)])
    row = await _class(client, tutor, ann["id"])
    assert (row["average"], row["recent"], row["last_homework"]) == (50.0, [50.0], None)
    text = (await client.get(STUDENTS, headers=tutor["headers"])).text
    assert "Secret title" not in text
    assert "Col" not in text


async def test_work_belonging_to_another_organization_never_counts(client, tutor, ann):
    """The same answer on the list and on the student's own page."""
    other = await register_other_tutor(client)
    hw = await _set_homework(ann)
    await _hand_in(hw, ann["id"], marks=[(1, 10)])
    async with async_session() as s:
        await s.execute(
            update(AssessableWork)
            .where(AssessableWork.id == (await s.get(Assignment, hw)).work_id)
            .values(organization_id=await _org_id(other))
        )
        await s.commit()
        assert (await subject_averaging(s, ann["id"], ann["subject_id"])).score is None
    row = await _class(client, tutor, ann["id"])
    assert (row["average"], row["recent"], row["last_homework"]) == (None, [], None)


async def test_someone_who_left_and_a_deleted_class_are_not_there(client, tutor, subject, ann):
    await _returned(ann, [(9, 10)])
    gone = await _group(client, tutor, subject, "Gone")
    await _join(gone["id"], ann["id"])
    ben = await _enrol(gone["id"], ann["org"], "Ben", "ben@example.com")
    resp = await client.delete(f"/api/v1/groups/{gone['id']}", headers=tutor["headers"])
    assert resp.status_code == 204, resp.text
    rows = await _rows(client, tutor)
    assert ben not in rows
    assert [c["group_id"] for c in rows[ann["id"]]["classes"]] == [ann["group_id"]]
    async with async_session() as s:
        await s.delete(
            await s.scalar(select(GroupMember).where(GroupMember.group_id == ann["group_id"]))
        )
        await s.commit()
    assert await _rows(client, tutor) == {}


async def test_another_tutor_sees_none_of_it(client, tutor, ann):
    await _returned(ann, [(9, 10)])
    other = await register_other_tutor(client)
    assert await _rows(client, other) == {}


# --- Parent ------------------------------------------------------------------


async def _code(who, creator_id: int, kind=InviteKind.parent_link, *, expires=_UNSET, used=None):
    async with async_session() as s:
        invite = build_invite(kind, created_by_id=creator_id, student_id=who["id"])
        if expires is not _UNSET:
            invite.expires_at = expires
        invite.used_at = used
        s.add(invite)
        await s.commit()
        return invite.code


async def _parent(client, tutor, who) -> str | None:
    return (await _rows(client, tutor))[who["id"]]["parent"]


async def _add_parent(who, organization_id: int, email="mum@example.com") -> None:
    async with async_session() as s:
        mum = await make_user(
            s, organization_id=organization_id, role=UserRole.parent, name="Mum", email=email
        )
        await link_parent(s, mum.id, who["id"])
        await s.commit()


async def test_parent_goes_from_not_invited_to_invited_to_linked(client, tutor, ann):
    assert await _parent(client, tutor, ann) == "none"
    code = await _code(ann, tutor["user"]["id"])
    assert await _parent(client, tutor, ann) == "invited"
    await _add_parent(ann, ann["org"])
    assert await _parent(client, tutor, ann) == "linked"
    text = (await client.get(STUDENTS, headers=tutor["headers"])).text
    assert not [secret for secret in (code, "Mum", "mum@example.com") if secret in text]


async def test_a_code_with_no_expiry_is_still_live(client, tutor, ann):
    await _code(ann, tutor["user"]["id"], expires=None)
    assert await _parent(client, tutor, ann) == "invited"


@pytest.mark.parametrize(
    "code",
    [
        {"used": NOW},
        {"expires": NOW - timedelta(minutes=1)},
        {"kind": InviteKind.student_join},
    ],
    ids=["used", "expired", "a class join link"],
)
async def test_a_code_no_parent_could_use_is_not_an_invite(client, tutor, ann, code):
    await _code(ann, tutor["user"]["id"], **code)
    assert await _parent(client, tutor, ann) == "none"


async def test_another_organizations_code_and_parent_are_not_this_ones(client, tutor, ann):
    other = await register_other_tutor(client)
    await _code(ann, other["user"]["id"])
    await _add_parent(ann, await _org_id(other))
    assert await _parent(client, tutor, ann) == "none"


async def test_a_student_of_another_organization_says_nothing_about_a_parent(client, tutor, ann):
    """The student's own page refuses this tutor the parents, so the list does."""
    other_org = await _org_id(await register_other_tutor(client))
    guest = await _enrol(ann["group_id"], other_org, "Guest", "guest@example.com")
    await _code({"id": guest}, tutor["user"]["id"])
    await _add_parent({"id": guest}, ann["org"])
    assert await _parent(client, tutor, {"id": guest}) is None
    assert await _parent(client, tutor, ann) == "none"


async def test_live_means_the_same_in_a_query_as_in_is_expired(client, tutor, ann):
    for expires in (None, NOW - timedelta(days=1), NOW + timedelta(days=1)):
        await _code(ann, tutor["user"]["id"], expires=expires)
    async with async_session() as s:
        every = (await s.scalars(select(Invite))).all()
        live = (await s.scalars(select(Invite.id).where(not_expired()))).all()
    assert len(live) == 2
    assert set(live) == {i.id for i in every if not is_expired(i)}


# --- A child waiting to be deleted -------------------------------------------


async def test_a_child_waiting_to_be_deleted_is_blank_until_an_undo(client, tutor, ann):
    await _returned(ann, [(9, 10)])
    await _add_parent(ann, ann["org"])
    before = (await _rows(client, tutor))[ann["id"]]
    assert before["parent"] == "linked"
    assert before["classes"][0]["average"] == 90.0

    url = f"{STUDENTS}/{ann['id']}/erasure"
    asked = await client.post(url, json={"confirm_name": "Ann"}, headers=tutor["headers"])
    assert asked.status_code == 202, asked.text
    row = (await _rows(client, tutor))[ann["id"]]
    assert row["erasure_scheduled_for"] is not None
    assert row["parent"] is None
    assert row["classes"] == [
        {**before["classes"][0], "last_homework": None, "average": None, "recent": []}
    ]

    assert (await client.delete(url, headers=tutor["headers"])).status_code == 204
    assert (await _rows(client, tutor))[ann["id"]] == before


# --- Cost --------------------------------------------------------------------


async def test_queries_do_not_grow_with_students_classes_or_work(client, tutor, subject, ann):
    await _returned(ann, [(9, 10)])
    before, _ = await _queries_for(client, STUDENTS, tutor["headers"])
    second = await _group(client, tutor, subject, "Chem B")
    for i in range(6):
        sid = await _enrol(second["id"], ann["org"], f"S{i}", f"s{i}@example.com")
        await _join(ann["group_id"], sid)
        await _returned({**ann, "id": sid, "group_id": second["id"]}, [(i, 10)], day=i + 1)
    after, body = await _queries_for(client, STUDENTS, tutor["headers"])
    assert len(body["items"]) == 7
    assert after == before
    sign_in, _ = await _queries_for(client, "/api/v1/auth/me", tutor["headers"])
    assert after - sign_in <= 9
