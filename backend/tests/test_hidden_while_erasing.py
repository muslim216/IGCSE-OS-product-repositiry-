"""T-125: a child waiting to be erased is in no list, count or class figure.

The rule is one function, `services/erasing.not_erasing`. One workspace is seeded
with a classmate, and every GET route a tutor or an admin can reach is read four
times: before the child joins, after, while their deletion is pending, and after
an undo. Pending must read as before they joined, and the undo must give back
every figure. A query that forgets the rule fails here without anyone having to
think of it: that is the point, since each one written by hand had to remember.

It sees only what is seeded: a kind of row `_join` never creates passes unseen,
so a new table about a child needs a row there.
"""

import dataclasses
import json
from datetime import timedelta

import pytest
from sqlalchemy import select, update

from app.api.deps import get_current_user
from app.db import async_session
from app.main import app
from app.models import (
    Assessment,
    AssessmentScore,
    Assignment,
    AssignmentQuestion,
    AttendanceSource,
    AttendanceState,
    FactorConfidence,
    GroupMember,
    GroupRemoval,
    Lesson,
    LessonAttendance,
    LessonObservation,
    MeetingParticipant,
    Mistake,
    MistakeSource,
    Mock,
    Narrative,
    NarrativeAudience,
    Notification,
    NotificationChannel,
    NotificationKind,
    NotificationStatus,
    PastPaper,
    QuestionMark,
    RemarkRequest,
    Report,
    ScheduleSlot,
    Submission,
    SubmissionStatus,
    User,
    UserRole,
    WeeklySend,
)
from app.models.base import utcnow
from app.models.integrations import MeetingProvider
from app.services.weekly_send_facts import build_tutor_facts
from tests.factories import (
    make_user,
    publish_assignment,
    register_other_tutor,
    server_today,
    submit_work,
    write_v2_snapshot,
)
from tests.test_authorization import _dependency_calls, _iter_api_routes
from tests.test_tenancy_sweep import PREFIX, _build, _callers, _ids_for, _seed_org, _time

NAME = "Zephyrine Quillfeather"

_ONE_CHILD = "one child's own page: the way to the undo, the export and what is about to go"
_BY_LINK = "one piece of work, opened by its own link"

# Reads that keep the child on purpose, so nobody "fixes" them:
#   groups.tutor_teaches_student, groups.live_classes_taught_by,
#   students._tutor_student, erasure._linked_child: who may undo or export.
#   assignments.replace_questions, mocks.assign_mock_group: questions stay locked
#     once handed in, or an undo brings back marks on questions that are gone.
#   meeting_integrations._apply: matched, or the whole class's absences are
#     withheld; nothing is recorded for them.
#   attendance._enrolled_ids: decides whose mark may be saved.
#   today.auto_marked_count and the agreement rate in analytics.group_analytics:
#     they measure the AI, not the class.
#   averaging, student_crm, data_export, erasure: one child, not a class.
#   activity._deletion_requests: the bell says a parent asked for the deletion and
#     leads to the undo. `/me/activity` is not in STILL_SHOWN, because the child's
#     work must leave it: `test_activity.py` seeds a request and proves both.

#: Routes that still show the child while the deletion is pending, each with why.
#: Exact: a route that stops showing them must leave this list.
STILL_SHOWN: dict[str, str] = {
    "/students": "the only list with a way to the undo; it says when they will be deleted",
    "/students/{student_id}/contacts": _ONE_CHILD,
    "/students/{student_id}/crm": _ONE_CHILD,
    "/students/{student_id}/mistakes": _ONE_CHILD,
    "/readiness/students/{student_id}": _ONE_CHILD,
    "/readiness/v2/students/{student_id}": _ONE_CHILD,
    "/reports": "one child's reports: `student_id` is required",
    "/reports/{report_id}": _BY_LINK,
    "/submissions/{submission_id}": _BY_LINK,
    # Stored paragraphs, not a list or a count. T-129 and T-130 deal with them.
    "/groups/{group_id}/narrative": "the class paragraph already written",
    "/weekly-sends/latest": "the copy of that paragraph in the tutor's stored week",
    "/weekly-sends/{send_id}": "the same copy, opened by its link",
}

#: Figures that measure the AI, not the class, so its marking of this child's
#: work still counts. `generated_at` is the moment of the request.
NOT_ABOUT_THE_CLASS = {
    "agreement",
    "auto_marked_questions",
    "auto_marked_estimate_minutes",
    "generated_at",
}

#: What must change when the child joins, or "reads as before they joined" would
#: be true of a figure the seed never touched.
MUST_MOVE = {
    "/analytics/groups/{group_id}",
    "/assessments",
    "/assignments",
    "/assignments/attention",
    "/assignments/group/{group_id}",
    "/assignments/{assignment_id}/submissions",
    "/groups",
    "/groups/{group_id}",
    "/groups/{group_id}/removals",
    "/groups/{group_id}/report",
    "/lessons/{lesson_id}/attendance",
    "/lessons/{lesson_id}/meeting",
    "/lessons/{lesson_id}/observations",
    "/me/activity",
    "/me/today-lessons",
    "/mocks/{mock_id}/results",
    "/notifications/undelivered",
    "/submissions/review-queue",
    "/today",
    "/today/classes/{group_id}",
    "/today/overview",
    "the classmate's own homework",
    "the week a tutor is sent",
}


#: Routes that may answer something else on this seed, each with why.
_NO_SUCH_PROVIDER = "takes a provider's name, and the generated one is not a provider"
_THE_TUTORS_OWN = "for the tutor who teaches the class, never an admin"
_THE_CLASSMATES = "the seeded export and page are the classmate's, a 404 under the child's id"
NOT_200: dict[tuple[str, str], str] = {
    ("admin", "/mocks/{mock_id}/results"): _THE_TUTORS_OWN,
    ("admin", "/students/{student_id}/observations"): _THE_TUTORS_OWN,
    **{
        (who, path): why
        for who in ("tutor", "admin")
        for path, why in {
            "/integrations/{provider}/authorize-url": _NO_SUCH_PROVIDER,
            "/integrations/{provider}/callback": _NO_SUCH_PROVIDER,
            "/subjects/{subject_id}/teaching-guidance/file": "none is uploaded",
            "/students/{student_id}/export/{export_id}": _THE_CLASSMATES,
            "/students/{student_id}/export/{export_id}/file": _THE_CLASSMATES,
            "/submissions/{submission_id}/files/{file_id}": _THE_CLASSMATES,
        }.items()
    },
}


def _about(node, student_id: int) -> bool:
    """The child's name anywhere, or a row that is about them by id alone."""
    if isinstance(node, dict):
        return node.get("student_id") == student_id or any(
            _about(v, student_id) for v in node.values()
        )
    if isinstance(node, list):
        return any(_about(v, student_id) for v in node)
    return isinstance(node, str) and NAME in node


def _figures(node):
    """Lists sorted: a query with no ORDER BY may hand its rows back in another
    order on Postgres once a row has been written to."""
    if isinstance(node, dict):
        return {k: _figures(v) for k, v in node.items() if k not in NOT_ABOUT_THE_CLASS}
    if isinstance(node, list | tuple):
        return sorted(map(_figures, node), key=lambda v: json.dumps(v, default=str, sort_keys=True))
    return node


async def _read(client, ws, ids, **override) -> dict[tuple[str, str], object]:
    """Every JSON answer a tutor and an admin get, by (role, path)."""
    spec = app.openapi()
    out: dict[tuple[str, str], object] = {}
    for route in _iter_api_routes(app):
        if "GET" not in route.methods or get_current_user not in _dependency_calls(route):
            continue
        for who in set(_callers(route)) & {"tutor", "admin"}:
            mine = {**_ids_for({"ids": ids}, who, route.path, "GET"), **override}
            req, missing = _build(spec, route, "GET", mine)
            assert req is not None, f"{route.path}: no seeded row for {missing}"
            resp = await client.get(
                PREFIX + req["path"], params=req["query"], headers=ws[who]["headers"]
            )
            # A route that fails shows nobody, and would pass every check below.
            if (who, route.path) not in NOT_200:
                assert resp.status_code == 200, f"{who} {route.path}: {resp.text[:200]}"
            if resp.headers.get("content-type", "").startswith("application/json"):
                out[who, route.path] = resp.json()
    return out


async def _read_figures(client, ws) -> dict[tuple[str, str], object]:
    """`_read` as the classmate's workspace, plus the two places a class figure
    leaves the tutor's screens: the weekly send, and a classmate's own page."""
    out = {
        key: _figures(body)
        for key, body in (await _read(client, ws, ws["ids"])).items()
        if key[1] not in STILL_SHOWN
    }
    mine = await client.get(f"{PREFIX}/me/assignments", headers=ws["student"]["headers"])
    out["student", "the classmate's own homework"] = _figures(mine.json())
    now = ws["now"]
    async with async_session() as s:
        facts = await build_tutor_facts(
            s, await s.get(User, ws["tutor"]["user"]["id"]), (now - timedelta(days=7), now)
        )
    out["tutor", "the week a tutor is sent"] = _figures(dataclasses.asdict(facts))
    return out


async def _settled(s, assignment, student_id, *, marks, category_id, now) -> None:
    """Handed in on time, signed off, with one mistake on it."""
    submission = await submit_work(
        s,
        assignment=assignment,
        student_id=student_id,
        status=SubmissionStatus.finalized,
        submitted_at=now - timedelta(days=2),
        finalized_at=now - timedelta(hours=2),
        mistakes_analysed_at=now,
    )
    question_id = await s.scalar(
        select(AssignmentQuestion.id).where(AssignmentQuestion.assignment_id == assignment.id)
    )
    mark = QuestionMark(
        submission_id=submission.id, question_id=question_id, ai_marks=marks, final_marks=marks
    )
    s.add(mark)
    await s.flush()
    s.add(
        Mistake(
            student_id=student_id,
            question_mark_id=mark.id,
            category_id=category_id,
            source=MistakeSource.ai,
        )
    )


@pytest.fixture
async def ws(client, tutor):
    """The tenancy sweep's workspace, whose one student is the classmate here,
    with what it leaves out: a lesson today, more lessons, settled homework and
    homework nobody but the classmate has handed in."""
    ws = await _seed_org(client, tutor, code="4AAA", tag="a")
    ids, now = ws["ids"], utcnow()
    ws["now"] = now
    async with async_session() as s:
        gid, sid, topic_id = ids["group_id"], ids["student_id"], ids["topic_id"]
        await s.execute(update(GroupMember).values(created_at=now - timedelta(days=60)))
        common = {
            "group_id": gid,
            "subject_id": ids["subject_id"],
            "organization_id": ids["organization_id"],
            "due_at": now - timedelta(days=1),
            "created_at": now - timedelta(days=3),
            "topic_ids": (topic_id,),
        }
        settled = await publish_assignment(s, title="Settled", **common)
        missing = await publish_assignment(s, title="Missing", **common)
        ws["settled_id"] = settled.id
        await _settled(s, settled, sid, marks=2, category_id=ids["category_id"], now=now)
        await submit_work(
            s,
            assignment=missing,
            student_id=sid,
            status=SubmissionStatus.submitted,
            submitted_at=now - timedelta(days=2),
        )
        lessons = [
            Lesson(
                organization_id=ids["organization_id"],
                group_id=gid,
                date=server_today() - timedelta(days=days),
            )
            for days in (1, 2)
        ]
        s.add_all(lessons)
        # Today's, so the lesson list has the class on it with its size.
        s.add(ScheduleSlot(group_id=gid, weekday=server_today().weekday(), start_time=_time()))
        for days, score in ((10, 60.0), (0, 70.0)):
            await write_v2_snapshot(
                s,
                student_id=sid,
                subject_id=ids["subject_id"],
                score=score,
                predicted_grade="5",
                topics={topic_id: (score, FactorConfidence.high)},
                homework=(3, 3),
                created_at=now - timedelta(days=days, hours=1),
            )
        await s.commit()
        ws["lesson_only_the_child_was_marked_at"] = lessons[0].id
    return ws


async def _join(ws) -> int:
    """The child joins and does one of everything a class figure is made of."""
    ids, now = ws["ids"], ws["now"]
    org, subject_id = ids["organization_id"], ids["subject_id"]
    async with async_session() as s:
        child = await make_user(
            s, organization_id=org, role=UserRole.student, name=NAME, email="z@example.com"
        )
        sid = child.id
        s.add(
            GroupMember(
                group_id=ids["group_id"], student_id=sid, created_at=now - timedelta(days=60)
            )
        )
        homework = await s.get(Assignment, ids["assignment_id"])
        waiting = await submit_work(
            s,
            assignment=homework,
            student_id=sid,
            status=SubmissionStatus.needs_review,
            submitted_at=now - timedelta(hours=1),
        )
        mark = QuestionMark(
            submission_id=waiting.id, question_id=ids["question_id"], ai_marks=1, needs_review=True
        )
        s.add(mark)
        await s.flush()
        s.add(RemarkRequest(question_mark_id=mark.id, requested_by_id=sid, reason="look again"))
        for work in (
            await s.get(PastPaper, ids["past_paper_id"]),
            await s.get(Mock, ids["mock_id"]),
        ):
            s.add(
                Submission(
                    work_id=work.work_id,
                    student_id=sid,
                    status=SubmissionStatus.needs_review,
                    submitted_at=now - timedelta(hours=1),
                )
            )
        settled = await s.get(Assignment, ws["settled_id"])
        await _settled(s, settled, sid, marks=1, category_id=ids["category_id"], now=now)
        for lesson_id in (ids["lesson_id"], ws["lesson_only_the_child_was_marked_at"]):
            s.add(
                LessonAttendance(
                    organization_id=org,
                    lesson_id=lesson_id,
                    student_id=sid,
                    state=AttendanceState.absent,
                    source=AttendanceSource.tutor,
                    recorded_at=now,
                )
            )
        for days, score in ((10, 80.0), (0, 20.0)):
            await write_v2_snapshot(
                s,
                student_id=sid,
                subject_id=subject_id,
                score=score,
                predicted_grade="1",
                topics={ids["topic_id"]: (score, FactorConfidence.high)},
                homework=(3, 1),
                created_at=now - timedelta(days=days, hours=1),
            )
        assessment_id = await s.scalar(
            select(Assessment.id).where(Assessment.subject_id == subject_id)
        )
        s.add_all(
            [
                AssessmentScore(assessment_id=assessment_id, student_id=sid, marks=1, max_marks=10),
                LessonObservation(lesson_id=ids["lesson_id"], student_id=sid, body="Slow start"),
                # Removed once and let back in by hand: the row a class keeps.
                GroupRemoval(
                    organization_id=org, group_id=ids["group_id"], user_id=sid, removed_at=now
                ),
                Notification(
                    organization_id=org,
                    recipient_user_id=sid,
                    kind=NotificationKind.homework_set,
                    channel=NotificationChannel.email,
                    template="homework_set",
                    params={},
                    idempotency_key="the-child",
                    status=NotificationStatus.failed,
                    error="boom",
                ),
                Narrative(
                    organization_id=org,
                    audience=NarrativeAudience.tutor_class,
                    group_id=ids["group_id"],
                    text=f"{NAME} is behind.",
                    prompt_version="test",
                    model="test",
                ),
            ]
        )
        # Proved to be them. Someone who only typed their address stays in the list
        # under the name they typed (test_meeting_integrations.py).
        s.add(
            MeetingParticipant(
                organization_id=org,
                lesson_id=ids["lesson_id"],
                provider=MeetingProvider.zoom,
                display_name=NAME,
                matched_student_id=sid,
            )
        )
        send = await s.get(WeeklySend, ids["send_id"])
        send.paragraphs = [{"about": "Class", "text": f"{NAME} is behind.", "narrative_id": 1}]
        await s.commit()
        ws["child_ids"] = {"student_id": sid, "submission_id": waiting.id}
    return sid


async def _set(student_id: int, **columns) -> None:
    async with async_session() as s:
        await s.execute(update(User).where(User.id == student_id).values(**columns))
        await s.commit()


def _differences(was, now, where="") -> list[str]:
    """Where two readings part, one line per figure: the failure names the count."""
    if isinstance(was, dict) and isinstance(now, dict) and was.keys() == now.keys():
        return [
            line
            for key in was
            for line in _differences(
                was[key], now[key], " ".join(key) if isinstance(key, tuple) else f"{where}.{key}"
            )
        ]
    if isinstance(was, list) and isinstance(now, list) and len(was) == len(now):
        return [
            line
            for i, pair in enumerate(zip(was, now, strict=True))
            for line in _differences(*pair, f"{where}[{i}]")
        ]
    if isinstance(was, list) and isinstance(now, list):
        return [f"{where}: {len(was)} rows, now {len(now)}"]
    return [] if was == now else [f"{where}: {was!r}, now {now!r}"]


# --------------------------------------------------------------------- the guard


async def test_no_route_a_tutor_can_read_still_names_a_child_who_is_being_erased(client, ws):
    sid = await _join(ws)
    theirs = ws["child_ids"]
    async with async_session() as s:
        report = await s.get(Report, ws["ids"]["report_id"])
        report.student_id = sid
        await s.commit()

    async def showing() -> set[str]:
        read = await _read(client, ws, ws["ids"], **theirs)
        return {path for (_who, path), body in read.items() if _about(body, sid)}

    before = await showing()
    await _set(sid, erasure_requested_at=utcnow())
    after = await showing()
    # The child was on every one of these, or "no longer named" would say nothing.
    named = MUST_MOVE - {
        "/assessments",  # these are counts alone
        "/assignments",
        "/assignments/group/{group_id}",
        "/groups",
        "/me/today-lessons",
        "/today",
        "the classmate's own homework",
        "the week a tutor is sent",
    }
    assert not named - before, "the seed does not reach these"
    assert after == set(STILL_SHOWN), (
        f"still named and not on the list: {sorted(after - set(STILL_SHOWN))}; "
        f"on the list and no longer named: {sorted(set(STILL_SHOWN) - after)}"
    )


@pytest.mark.parametrize("column", ["erasure_requested_at", "deleted_at"])
async def test_every_figure_reads_as_if_the_child_were_not_there_and_an_undo_restores_it(
    client, ws, column
):
    other = await _seed_org(client, await register_other_tutor(client), code="4BBB", tag="b")
    other["now"] = ws["now"]
    elsewhere = await _read_figures(client, other)
    without = await _read_figures(client, ws)
    sid = await _join(ws)
    with_child = await _read_figures(client, ws)
    moved = {path for (_who, path) in without if with_child[_who, path] != without[_who, path]}
    assert moved == MUST_MOVE, (
        f"moved but not listed: {sorted(moved - MUST_MOVE)} (add it to MUST_MOVE); listed but did "
        f"not move: {sorted(MUST_MOVE - moved)} (give `_join` the row it is made of, or drop it "
        "from MUST_MOVE if the route is gone)"
    )

    await _set(sid, **{column: utcnow()})
    pending = await _read_figures(client, ws)
    wrong = _differences(without, pending)
    assert not wrong, "still counts the child:\n" + "\n".join(sorted(wrong))
    assert not _differences(elsewhere, await _read_figures(client, other))

    await _set(sid, **{column: None})
    assert not _differences(with_child, await _read_figures(client, ws))


# ----------------------------------------------------------- said in plain numbers


async def test_a_class_of_two_lists_one_and_counts_one(client, tutor, ws):
    sid = await _join(ws)
    gid = ws["ids"]["group_id"]
    hw = ws["ids"]["assignment_id"]

    async def get(path):
        resp = await client.get(f"{PREFIX}{path}", headers=tutor["headers"])
        assert resp.status_code == 200, resp.text
        return resp.json()

    async def lists_and_counts() -> list[tuple[int, int]]:
        detail, today = await get(f"/groups/{gid}"), await get("/today")
        activity, homework = await get("/me/activity"), (await get("/assignments"))["items"]
        row = next(h for h in homework if h["id"] == hw)
        in_group = next(h for h in await get(f"/assignments/group/{gid}") if h["id"] == hw)
        handed_in = len(await get(f"/assignments/{hw}/submissions"))
        return [
            (len(detail["members"]), detail["member_count"]),
            (len(await get("/submissions/review-queue")), today["review_count"]),
            (len(activity["items"]), activity["count"]),
            (handed_in, row["submitted_count"]),
            (handed_in, in_group["submission_count"]),
            (
                len(await get(f"/lessons/{ws['ids']['lesson_id']}/attendance")),
                row["enrolled_count"],
            ),
        ]

    # The child's three pieces and the classmate's one wait to be marked.
    assert await lists_and_counts() == [(2, 2), (4, 4), (4, 4), (2, 2), (2, 2), (2, 2)]
    await _set(sid, erasure_requested_at=utcnow())
    assert await lists_and_counts() == [(1, 1)] * 6


async def test_a_class_whose_only_child_is_being_erased_reads_as_no_data_never_nought(
    client, tutor, ws
):
    """`PROD-2`: nobody to measure is nothing to report. The lesson is still on."""
    gid = ws["ids"]["group_id"]
    await _set(ws["ids"]["student_id"], erasure_requested_at=utcnow())
    read = await _read_figures(client, ws)

    [lesson] = read["tutor", "/me/today-lessons"]
    assert lesson["group_name"].endswith("(0 students)")
    assert read["tutor", "/today"]["lessons"] == [lesson]
    [strip] = read["tutor", "/today"]["classes"]
    [card] = read["tutor", "/today/overview"]["classes"]
    page = read["tutor", "/today/classes/{group_id}"]
    report = read["tutor", "/groups/{group_id}/report"]
    [sent] = read["tutor", "the week a tutor is sent"]["classes"]
    assert strip["group_id"] == gid
    for figures in (strip, page, report["readiness"]):
        assert (figures["score"], figures["predicted_grade"], figures["status"]) == (
            None,
            None,
            None,
        )
    assert (page["learners"], page["weak_topics"], report["weak_topics"]) == ([], [], [])
    assert card["last_lesson"] is None
    assert card["readiness_direction"] is None
    assert read["tutor", "/today/overview"]["week"]["attendance_rate"] is None
    assert (report["attendance"]["rate"], report["attendance"]["learners"]) == (None, [])
    assert report["mistakes"]["total_mistakes"] is None
    assert (sent["attendance"], sent["punctuality"], sent["readiness_direction"]) == (
        None,
        None,
        None,
    )
    assert sent["verdicts"] == []
    assert read["tutor", "the week a tutor is sent"]["marked"] is None


async def test_questions_stay_locked_when_the_only_hand_in_is_a_hidden_childs(client, tutor, ws):
    """Not filtered, on purpose: an undo would bring back marks on questions that
    are no longer there."""
    ids = ws["ids"]
    sid = await _join(ws)
    async with async_session() as s:  # leave the hidden child's hand-ins alone
        hw = await s.get(Assignment, ids["assignment_id"])
        mock = await s.get(Mock, ids["mock_id"])
        await s.execute(
            update(Submission)
            .where(Submission.student_id != sid, Submission.work_id == hw.work_id)
            .values(work_id=(await s.get(Assignment, ids["_assignment_review_id"])).work_id)
        )
        await s.commit()
        for work_id in (hw.work_id, mock.work_id):
            assert (
                await s.scalars(select(Submission.student_id).where(Submission.work_id == work_id))
            ).all() == [sid]
    await _set(sid, erasure_requested_at=utcnow())
    questions = await client.put(
        f"{PREFIX}/assignments/{ids['assignment_id']}/questions",
        json=[{"number": "1", "text_summary": "New", "max_marks": 3, "has_mark_scheme": False}],
        headers=tutor["headers"],
    )
    moved = await client.patch(
        f"{PREFIX}/mocks/{ids['mock_id']}",
        json={"group_id": ids["group_id"]},
        headers=tutor["headers"],
    )
    assert (questions.status_code, moved.status_code) == (409, 409)
    assert "already submitted" in questions.json()["detail"]


# ------------------------------------------------------------- the way to the undo


async def test_the_students_list_keeps_the_child_and_says_when_they_will_be_deleted(
    client, tutor, ws
):
    sid = await _join(ws)

    async def dates() -> dict[int, str | None]:
        resp = await client.get(f"{PREFIX}/students", headers=tutor["headers"])
        return {row["id"]: row["erasure_scheduled_for"] for row in resp.json()["items"]}

    nobody = {ws["ids"]["student_id"]: None, sid: None}
    assert await dates() == nobody
    url = f"{PREFIX}/students/{sid}/erasure"
    asked = await client.post(url, json={"confirm_name": NAME}, headers=tutor["headers"])
    assert asked.status_code == 202, asked.text
    waiting = (await client.get(url, headers=tutor["headers"])).json()
    assert await dates() == {**nobody, sid: waiting["scheduled_for"]}
    undone = await client.delete(url, headers=tutor["headers"])
    assert undone.status_code == 204, undone.text
    # The cancelled request is still stored; it is not a date any more.
    assert await dates() == nobody
