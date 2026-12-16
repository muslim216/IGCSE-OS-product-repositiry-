"""PR 17 — the tutor home's one aggregate endpoint.

The assertion that matters most is the query-count one: the surface this replaces
fanned out one analytics call per class, each of which looped per learner, so the
cost grew with the roster. If that regresses, nothing else here will notice.
"""

import pytest
from sqlalchemy import event, select

from app.db import async_session, engine
from app.models import Group, Subject, Topic
from app.services.grade_boundaries import set_org_boundaries
from tests.factories import make_past_paper, subject_defaults, write_v2_snapshot


@pytest.fixture
async def subject_id(tutor):  # depends on `tutor` so the organization exists first:
    # without it pytest may build the subject before any account, and
    # `subject_defaults` would fall back to creating a second organization
    # the tutor is not in — every `owned_subject` lookup then 404s.
    async with async_session() as session:
        subject = Subject(
            **await subject_defaults(session),
            exam_board="Edexcel IGCSE",
            code="4CH1",
            name="Chemistry",
            grade_scale="9-1",
        )
        session.add(subject)
        await session.flush()
        session.add(Topic(subject_id=subject.id, code="1.3", title="Atoms", weight=1.0))
        # Org-scoped rows since task 2.4 (AV-11); same bands this fixture always
        # used. The "Bare" subject below deliberately gets none.
        await set_org_boundaries(
            session,
            subject.organization_id,
            subject.id,
            [
                {"grade": "9", "min": 90},
                {"grade": "8", "min": 80},
                {"grade": "7", "min": 70},
                {"grade": "6", "min": 60},
                {"grade": "5", "min": 50},
                {"grade": "U", "min": 0},
            ],
        )
        await session.commit()
        return subject.id


async def _make_class(client, tutor, subject_id, name="Chem"):
    return (
        await client.post(
            "/api/v1/groups",
            json={"name": name, "subject_id": subject_id},
            headers=tutor["headers"],
        )
    ).json()


async def _add_student(client, tutor, group_id, name, username):
    return (
        await client.post(
            f"/api/v1/groups/{group_id}/students",
            json={"name": name, "username": username, "password": "password123"},
            headers=tutor["headers"],
        )
    ).json()


async def _give_readiness(student_id, score, predicted_grade="6"):
    """A ready v2 snapshot — what the strip's score and grade now read
    (services/class_readiness.py). `predicted_grade` is unused by the strip's
    own grade, which is always recomputed from the class's mean score and the
    org's boundaries rather than read off any one snapshot, but every real run
    carries one."""
    async with async_session() as session:
        subject_id = await session.scalar(select(Topic.subject_id))
        await write_v2_snapshot(
            session,
            student_id=student_id,
            subject_id=subject_id,
            score=score,
            predicted_grade=predicted_grade,
        )
        await session.commit()


async def test_a_student_cannot_reach_the_tutor_home(client, tutor, subject_id):
    group = await _make_class(client, tutor, subject_id)
    await _add_student(client, tutor, group["id"], "Aya", "aya01")
    login = await client.post(
        "/api/v1/auth/login", json={"identifier": "aya01", "password": "password123"}
    )
    headers = {"Authorization": f"Bearer {login.json()['tokens']['access_token']}"}
    resp = await client.get("/api/v1/today", headers=headers)
    assert resp.status_code == 403
    assert resp.json()["detail"] == "Tutor account required"


async def test_no_token_is_refused(client):
    assert (await client.get("/api/v1/today")).status_code == 401


async def test_a_class_with_no_evidence_reports_absence_not_zero(client, tutor, subject_id):
    """PROD-2: a missing measurement is null, never 0 or an empty bar."""
    await _make_class(client, tutor, subject_id)
    body = (await client.get("/api/v1/today", headers=tutor["headers"])).json()
    row = body["classes"][0]
    assert row["score"] is None
    assert row["predicted_grade"] is None
    assert row["status"] is None
    assert body["classes_with_evidence"] == 0


async def test_class_carries_grade_band_and_coverage(client, tutor, subject_id):
    group = await _make_class(client, tutor, subject_id)
    a = await _add_student(client, tutor, group["id"], "Aya", "aya01")
    await _add_student(client, tutor, group["id"], "Omar", "omar01")
    await _give_readiness(a["id"], 85.0)

    body = (await client.get("/api/v1/today", headers=tutor["headers"])).json()
    row = body["classes"][0]
    assert row["score"] == 85.0
    assert row["predicted_grade"] == "8"
    assert row["status"] == "on_track"  # index 1 of the boundary list
    # Coverage travels as a pair: one of two learners has confident evidence, so
    # the surface can say 1/2 rather than implying the score speaks for both.
    assert row["students_with_evidence"] == 1
    assert row["member_count"] == 2


async def test_a_subject_without_boundaries_is_flagged_not_defaulted(client, tutor):
    """No boundaries means no grade and no colour — plus the flag that lets the
    surface offer "Set them →" instead of silently showing nothing."""
    async with async_session() as session:
        subject = Subject(
            **await subject_defaults(session),
            exam_board="CIE",
            code="0620",
            name="Bare",
            grade_scale="9-1",
        )
        session.add(subject)
        await session.flush()
        session.add(Topic(subject_id=subject.id, code="1", title="T", weight=1.0))
        await session.commit()
        bare_id = subject.id

    group = await _make_class(client, tutor, bare_id, name="Bare class")
    student = await _add_student(client, tutor, group["id"], "Zed", "zed01")
    await _give_readiness(student["id"], 85.0)

    body = (await client.get("/api/v1/today", headers=tutor["headers"])).json()
    row = next(r for r in body["classes"] if r["name"] == "Bare class")
    assert row["boundaries_missing"] is True
    assert row["predicted_grade"] is None
    assert row["status"] is None
    assert row["score"] == 85.0  # the score itself is still honest


async def test_exceptions_sort_before_healthy_classes(client, tutor, subject_id):
    healthy = await _make_class(client, tutor, subject_id, name="Healthy")
    struggling = await _make_class(client, tutor, subject_id, name="Struggling")
    good = await _add_student(client, tutor, healthy["id"], "Good", "good01")
    weak = await _add_student(client, tutor, struggling["id"], "Weak", "weak01")
    await _give_readiness(good["id"], 92.0)  # grade 9 -> on_track
    await _give_readiness(weak["id"], 20.0)  # grade U -> at_risk

    body = (await client.get("/api/v1/today", headers=tutor["headers"])).json()
    assert body["classes"][0]["name"] == "Struggling"
    assert body["classes"][0]["status"] == "at_risk"
    assert body["classes"][-1]["status"] == "on_track"


async def test_another_tutors_class_is_not_in_the_response(client, tutor, subject_id):
    """SEC-7: scoped by the authenticated user, never by a parameter."""
    await _make_class(client, tutor, subject_id, name="Mine")
    other = (
        await client.post(
            "/api/v1/auth/register/tutor",
            json={"name": "T2", "email": "t2@example.com", "password": "password123"},
        )
    ).json()
    other_headers = {"Authorization": f"Bearer {other['tokens']['access_token']}"}
    await _make_class(client, {"headers": other_headers}, subject_id, name="Theirs")

    body = (await client.get("/api/v1/today", headers=tutor["headers"])).json()
    names = [c["name"] for c in body["classes"]]
    assert names == ["Mine"]


async def test_query_count_does_not_grow_with_group_count(client, tutor, subject_id):
    """The assertion that keeps the fix from regressing.

    The old home issued one analytics request per class, and each of those ran a
    db.get(User) plus a readiness select per learner. Here the whole home is one
    request whose query count is flat in the number of classes.

    `baseline` is also pinned to an absolute number (fix round 1), not just
    flatness: `latest_learner_snapshots()` feeds both `class_health()` (the
    strip's score) and `groups.summaries()` (the coverage count), and it is
    a window query over the whole roster — a caller that fetches it twice for
    the same group_ids would still pass the flatness half of this assertion
    (both runs would grow by the same doubled amount), so only the absolute
    count catches that regression.
    """

    def count_queries():
        queries: list[str] = []

        def before(conn, cursor, statement, params, context, executemany):
            queries.append(statement)

        event.listen(engine.sync_engine, "before_cursor_execute", before)
        return queries, lambda: event.remove(engine.sync_engine, "before_cursor_execute", before)

    # One class, three learners.
    small = await _make_class(client, tutor, subject_id, name="Small")
    for i in range(3):
        s = await _add_student(client, tutor, small["id"], f"S{i}", f"small{i}")
        await _give_readiness(s["id"], 70.0 + i)

    queries, stop = count_queries()
    await client.get("/api/v1/today", headers=tutor["headers"])
    stop()
    baseline = len(queries)
    # today_lessons (2: org fetch, schedule join) + tutor_groups (1) +
    # latest_learner_snapshots (1, shared) + groups.summaries (5: members,
    # published, awaiting, schedule slots, class zones (T-083) — covered folds
    # into the shared snapshots read) + org_boundaries (1) + pending_review_count (1) + chapter_prompts (1, task 6.7) + behind_classes (1, task 6.6:
    # one aggregate query over every class) = 13,
    # plus request-scoped auth/session bookkeeping. Pinned by measurement so a
    # reviewer changing this number has to explain why, not just relax it.
    assert baseline == 15, (
        f"baseline query count is {baseline}, expected 15 — if this grew, check "
        "whether latest_learner_snapshots() is now running twice for one request, or chapter_prompts() has started querying per class"
    )

    # Five more classes, each with learners and evidence.
    for c in range(5):
        g = await _make_class(client, tutor, subject_id, name=f"Class{c}")
        for i in range(3):
            s = await _add_student(client, tutor, g["id"], f"C{c}S{i}", f"c{c}s{i}")
            await _give_readiness(s["id"], 60.0 + i)

    queries, stop = count_queries()
    await client.get("/api/v1/today", headers=tutor["headers"])
    stop()
    grown = len(queries)

    assert grown == baseline, (
        f"query count grew from {baseline} to {grown} when classes went 1 -> 6; "
        "the aggregate must not fan out per class"
    )


async def test_lessons_use_the_org_timezone(client, tutor, subject_id):
    """The aggregate answers with the organization's today, not the server's —
    the same rule /me/today-lessons follows, reusing its handler so the two
    cannot drift apart."""
    from app.services.timezones import today_weekday

    group = await _make_class(client, tutor, subject_id)
    await client.put(
        "/api/v1/me/organization/timezone",
        json={"timezone": "Africa/Cairo"},
        headers=tutor["headers"],
    )
    weekday = today_weekday("Africa/Cairo")
    await client.post(
        f"/api/v1/groups/{group['id']}/lessons",
        json={"weekday": weekday, "start_time": "16:00:00", "duration_min": 60, "title": None},
        headers=tutor["headers"],
    )

    body = (await client.get("/api/v1/today", headers=tutor["headers"])).json()
    assert len(body["lessons"]) == 1
    assert body["lessons"][0]["weekday"] == weekday


async def _past_paper_awaiting_review(client, tutor, subject_id) -> None:
    """One past-paper submission sitting in this tutor's review queue.

    A past paper has no class, so it is the arm that neither the count nor the
    queue can reach through `Group` — which is why both the counting test and
    the cross-organization one build exactly this.
    """
    from app.models import Submission, SubmissionStatus

    group = await _make_class(client, tutor, subject_id)
    student = await _add_student(client, tutor, group["id"], "Aya", "aya01")
    async with async_session() as session:
        org_id = await session.scalar(select(Group.organization_id).where(Group.id == group["id"]))
        paper = await make_past_paper(
            session,
            organization_id=org_id,
            subject_id=subject_id,
            session_label="June 2025",
            paper_number="1",
        )
        session.add(
            Submission(
                student_id=student["id"],
                status=SubmissionStatus.needs_review,
                work_id=paper.work_id,
            )
        )
        await session.commit()


async def test_past_paper_review_counts_toward_the_workload(client, tutor, subject_id):
    """The count drives the Mark link and NEEDS YOU. Submission is polymorphic,
    so counting only through Assignment silently drops every past paper and the
    home can report a clear day while past-paper work waits (API-20)."""
    await _past_paper_awaiting_review(client, tutor, subject_id)
    body = (await client.get("/api/v1/today", headers=tutor["headers"])).json()
    assert body["review_count"] == 1, "a past paper awaiting review must count as work"


async def test_another_organizations_past_paper_is_neither_counted_nor_listed(
    client, tutor, subject_id
):
    """The negative case for D4 (`QA-12`).

    Both the count and the queue used to decide whose work this is by ORing
    three organization columns — the assignment's class, the past paper, the
    mock. Since D4 they read the one column on the parent row instead, so this
    proves the new scoping still keeps a tutor out of another organization's
    work, on the arm that has no class to be scoped by.
    """
    await _past_paper_awaiting_review(client, tutor, subject_id)
    # There is work to leak before an empty result proves anything.
    assert (await client.get("/api/v1/today", headers=tutor["headers"])).json()["review_count"] == 1

    other = await client.post(
        "/api/v1/auth/register/tutor",
        json={"name": "Other", "email": "other-org@example.com", "password": "password123"},
    )
    headers = {"Authorization": f"Bearer {other.json()['tokens']['access_token']}"}
    assert (await client.get("/api/v1/today", headers=headers)).json()["review_count"] == 0
    assert (await client.get("/api/v1/submissions/review-queue", headers=headers)).json() == []


async def test_the_queue_never_shows_a_title_from_a_different_piece_of_work(
    client, tutor, subject_id
):
    """The row's title and the organization that let the tutor see it have to
    come from the same work.

    Before D6, nothing at the database level stopped a submission's
    `past_paper_id` pointing at one paper while its `work_id` pointed at
    another's parent. When the queue joined the three kinds on their own keys,
    such a row was authorized as one organization's work and rendered with the
    other's title. `past_paper_id` is gone now, so `work_id` is the only paper
    a submission can name — this pins the queue to reading only that one.
    """
    from app.models import Submission, SubmissionStatus

    group = await _make_class(client, tutor, subject_id)
    student = await _add_student(client, tutor, group["id"], "Aya", "aya01")
    async with async_session() as session:
        org_id = await session.scalar(select(Group.organization_id).where(Group.id == group["id"]))
        mine = await make_past_paper(
            session,
            organization_id=org_id,
            subject_id=subject_id,
            session_label="June 2025",
            paper_number="1",
        )
        theirs = await make_past_paper(
            session,
            organization_id=org_id,
            subject_id=subject_id,
            session_label="June 2024",
            paper_number="2",
        )
        theirs.title = "Somebody else's paper"
        session.add(
            # `theirs` exists only so a title it carries could leak into the
            # queue if the join went via the wrong key. It cannot any more:
            # `work_id` is the only key, and it names `mine`.
            Submission(
                work_id=mine.work_id,
                student_id=student["id"],
                status=SubmissionStatus.needs_review,
            )
        )
        await session.commit()

    queue = (await client.get("/api/v1/submissions/review-queue", headers=tutor["headers"])).json()
    assert len(queue) == 1
    assert "Somebody else's paper" not in str(queue[0])


async def test_review_count_equals_what_the_review_queue_lists(client, tutor, subject_id):
    """The home's headline links straight to /submissions/review-queue, so the
    number and the page must describe the same work.

    They did not. The count used AWAITING_REVIEW scoped by `Group.tutor_id`,
    while the queue lists only `needs_review` scoped by organization — so the
    home counted AI drafts the queue never shows, and dropped a colleague's
    homework the queue does show. Asserting equality rather than either number
    alone is what keeps them together.
    """
    from app.models import Assignment, AssignmentStatus, Submission, SubmissionStatus, WorkKind
    from app.services.work import create_work

    group = await _make_class(client, tutor, subject_id)
    waiting = await _add_student(client, tutor, group["id"], "Aya", "aya01")
    drafted = await _add_student(client, tutor, group["id"], "Omar", "omar01")

    async with async_session() as session:
        org_id = await session.scalar(select(Group.organization_id).where(Group.id == group["id"]))
        work = await create_work(
            session,
            kind=WorkKind.homework,
            organization_id=org_id,
            subject_id=subject_id,
            title="Forces",
        )
        assignment = Assignment(
            work_id=work.id,
            group_id=group["id"],
            title="Forces",
            status=AssignmentStatus.published,
        )
        session.add(assignment)
        await session.flush()
        # Waiting on the tutor, and listed by the queue.
        session.add(
            Submission(
                student_id=waiting["id"],
                status=SubmissionStatus.needs_review,
                work_id=assignment.work_id,
            )
        )
        # An AI draft is *not* in the queue — confidently marked work never is.
        session.add(
            Submission(
                student_id=drafted["id"],
                status=SubmissionStatus.ai_marked,
                work_id=assignment.work_id,
            )
        )
        await session.commit()

    body = (await client.get("/api/v1/today", headers=tutor["headers"])).json()
    queue = (await client.get("/api/v1/submissions/review-queue", headers=tutor["headers"])).json()
    assert body["review_count"] == len(queue)
    assert body["review_count"] == 1, "the ai_marked draft must not inflate the headline"


async def test_an_admin_cannot_read_another_organizations_class(client, tutor, subject_id):
    """SEC-7: the organization comes from the authenticated user. An admin is a
    tutor with wider reach inside their own organization, not across them."""
    from app.models import User, UserRole

    group = await _make_class(client, tutor, subject_id)
    other = (
        await client.post(
            "/api/v1/auth/register/tutor",
            json={"name": "Admin", "email": "admin@example.com", "password": "password123"},
        )
    ).json()
    async with async_session() as session:
        admin = await session.get(User, other["user"]["id"])
        admin.role = UserRole.admin
        await session.commit()
    login = await client.post(
        "/api/v1/auth/login", json={"identifier": "admin@example.com", "password": "password123"}
    )
    headers = {"Authorization": f"Bearer {login.json()['tokens']['access_token']}"}

    resp = await client.get(f"/api/v1/today/classes/{group['id']}", headers=headers)
    assert resp.status_code == 404
