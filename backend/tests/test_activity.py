"""The activity hub: what's waiting, derived from live rows rather than a
read/unread table."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select, update

from app.db import async_session
from app.models import (
    ErasureRequest,
    Group,
    GroupMember,
    Organization,
    SubmissionStatus,
    User,
    UserRole,
)
from app.security import create_access_token
from app.workers.jobs import process_one_job
from tests.conftest import PNG_BYTES
from tests.factories import (
    link_parent,
    make_user,
    org_id,
    publish_assignment,
    register_parent,
    submit_work,
)
from tests.test_data_export import _admin
from tests.test_erasure import _ask, _make_due, _sweep, _url

# Reuse the homework fixtures rather than rebuilding a tutor/group/student.


def marked_by_ai(fake_ai, monkeypatch):
    """Run the real marking path against a fabricated AI response, patching the
    normalized boundary rather than the marking function itself."""
    from app.services.marking import MarkingResult, QuestionMarkDraft

    result = MarkingResult(
        questions=[
            QuestionMarkDraft(
                number="1",
                transcription="An isotope has the same protons, different neutrons.",
                proposed_marks=1,
                feedback="Half right.",
                confidence="high",
            ),
            QuestionMarkDraft(
                number="2",
                transcription="Ionic bonding is electrostatic attraction.",
                proposed_marks=2,
                feedback="Say more about the ions.",
                confidence="high",
            ),
        ]
    )
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(result))


async def test_activity_is_empty_before_anything_happens(client, tutor):
    resp = await client.get("/api/v1/me/activity", headers=tutor["headers"])
    assert resp.status_code == 200
    assert resp.json() == {"count": 0, "items": []}


async def test_tutor_sees_work_awaiting_review(
    client, tutor, student, published_assignment, monkeypatch, fake_ai
):
    marked_by_ai(fake_ai, monkeypatch)
    await client.post(
        f"/api/v1/assignments/{published_assignment['id']}/submissions",
        files=[("files", ("page1.png", PNG_BYTES, "image/png"))],
        headers=student["headers"],
    )
    assert await process_one_job() is True

    body = (await client.get("/api/v1/me/activity", headers=tutor["headers"])).json()
    assert body["count"] == 1
    item = body["items"][0]
    assert item["kind"] == "submission_awaiting_review"
    assert "Sara" in item["label"]
    # The link must reach the submission the tutor has to act on.
    assert item["link"].startswith("/tutor/submissions/")


async def test_a_student_sees_their_marked_work_not_the_tutor_queue(
    client, tutor, student, published_assignment, monkeypatch, fake_ai
):
    marked_by_ai(fake_ai, monkeypatch)
    await client.post(
        f"/api/v1/assignments/{published_assignment['id']}/submissions",
        files=[("files", ("page1.png", PNG_BYTES, "image/png"))],
        headers=student["headers"],
    )
    assert await process_one_job() is True

    # Still needs_review, so nothing is final for the student yet.
    body = (await client.get("/api/v1/me/activity", headers=student["headers"])).json()
    assert body["items"] == []

    subs = await client.get(
        f"/api/v1/assignments/{published_assignment['id']}/submissions",
        headers=tutor["headers"],
    )
    sid = subs.json()[0]["id"]
    detail = await client.get(f"/api/v1/submissions/{sid}", headers=tutor["headers"])
    marks = [
        {"question_id": m["question_id"], "final_marks": 1, "final_feedback": "ok"}
        for m in detail.json()["marks"]
    ]
    await client.put(f"/api/v1/submissions/{sid}/marks", json=marks, headers=tutor["headers"])
    await client.post(f"/api/v1/submissions/{sid}/finalize", headers=tutor["headers"])

    body = (await client.get("/api/v1/me/activity", headers=student["headers"])).json()
    assert body["count"] == 1
    assert body["items"][0]["kind"] == "homework_marked"

    # And the tutor's queue has emptied now the work is signed off.
    tutor_body = (await client.get("/api/v1/me/activity", headers=tutor["headers"])).json()
    assert tutor_body["count"] == 0


async def test_a_tutor_never_sees_another_tutors_work(
    client, tutor, student, published_assignment, monkeypatch, fake_ai
):
    """There has to be work to leak before an empty result proves anything."""
    marked_by_ai(fake_ai, monkeypatch)
    await client.post(
        f"/api/v1/assignments/{published_assignment['id']}/submissions",
        files=[("files", ("page1.png", PNG_BYTES, "image/png"))],
        headers=student["headers"],
    )
    assert await process_one_job() is True
    # The first tutor can see it...
    assert (await client.get("/api/v1/me/activity", headers=tutor["headers"])).json()["count"] == 1

    other = await client.post(
        "/api/v1/auth/register/tutor",
        json={"name": "Other", "email": "other@example.com", "password": "password123"},
    )
    headers = {"Authorization": f"Bearer {other.json()['tokens']['access_token']}"}
    # ...and a tutor in another organization sees nothing of it.
    body = (await client.get("/api/v1/me/activity", headers=headers)).json()
    assert body == {"count": 0, "items": []}


async def test_a_parent_sees_a_ready_report_for_their_child(client, tutor, student):
    """Parents get reports, not the tutor's queue."""
    from app.db import async_session
    from app.models import Report, ReportAudience, ReportStatus

    # Link the parent through the real invite flow so the account is built the
    # way the app builds it (organization, roles and all).
    code = await client.post(
        f"/api/v1/students/{student['user']['id']}/parent-code", headers=tutor["headers"]
    )
    registered = await client.post(
        "/api/v1/auth/register/parent",
        json={
            "link_code": code.json()["code"],
            "name": "Parent",
            "email": "parent@example.com",
            "password": "password123",
        },
    )
    assert registered.status_code == 201, registered.text
    headers = {"Authorization": f"Bearer {registered.json()['tokens']['access_token']}"}

    # Nothing to show until a report is actually ready.
    assert (await client.get("/api/v1/me/activity", headers=headers)).json()["count"] == 0

    async with async_session() as session:
        session.add(
            Report(
                student_id=student["user"]["id"],
                generated_by_id=tutor["user"]["id"],
                title="Progress report",
                audience=ReportAudience.parent,
                status=ReportStatus.ready,
                content="All going well.",
            )
        )
        await session.commit()

    body = (await client.get("/api/v1/me/activity", headers=headers)).json()
    assert body["count"] == 1
    assert body["items"][0]["kind"] == "report_ready"
    assert "Sara" in body["items"][0]["label"]


async def test_count_is_the_true_total_not_the_page_size(
    client, tutor, student, published_assignment, monkeypatch, fake_ai
):
    """`count` drives the badge, so it must report everything outstanding even
    when `items` is capped — otherwise a busy feed silently plateaus."""
    marked_by_ai(fake_ai, monkeypatch)
    await client.post(
        f"/api/v1/assignments/{published_assignment['id']}/submissions",
        files=[("files", ("page1.png", PNG_BYTES, "image/png"))],
        headers=student["headers"],
    )
    assert await process_one_job() is True

    # A second piece of work, so there is more than one thing waiting.
    second = await client.post(
        "/api/v1/assignments",
        json={"group_id": published_assignment["group_id"], "title": "HW2"},
        headers=tutor["headers"],
    )
    aid = second.json()["id"]
    await client.put(
        f"/api/v1/assignments/{aid}/questions",
        json=[
            {
                "number": "1",
                "text_summary": "Define an isotope",
                "max_marks": 2,
                # No mark scheme, so the AI's mark is discarded and this lands
                # in the tutor's queue rather than auto-finalizing.
                "has_mark_scheme": False,
                "topic_ids": [],
            }
        ],
        headers=tutor["headers"],
    )
    await client.post(f"/api/v1/assignments/{aid}/publish", headers=tutor["headers"])
    await client.post(
        f"/api/v1/assignments/{aid}/submissions",
        files=[("files", ("page1.png", PNG_BYTES, "image/png"))],
        headers=student["headers"],
    )
    assert await process_one_job() is True

    monkeypatch.setattr("app.services.activity.ACTIVITY_LIMIT", 1)
    body = (await client.get("/api/v1/me/activity", headers=tutor["headers"])).json()
    assert len(body["items"]) == 1
    assert body["count"] == 2


# ------------------------------------------- a parent asks to delete their child


async def _bell(client, headers) -> dict:
    resp = await client.get("/api/v1/me/activity", headers=headers)
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _member_of(group_id: int, name: str) -> int:
    async with async_session() as session:
        user = await make_user(
            session,
            organization_id=await org_id(session),
            role=UserRole.student,
            name=name,
            email=f"{name.lower()}@example.com",
        )
        session.add(GroupMember(group_id=group_id, student_id=user.id))
        await session.commit()
        return user.id


async def _teaching(home: int, subject, student_id: int, **klass) -> dict:
    """The headers of a new tutor of organization `home` with a class the child is
    in; `klass` changes the class."""
    async with async_session() as session:
        taken = await session.scalar(select(func.count()).select_from(User))
        tutor = await make_user(
            session,
            organization_id=home,
            role=UserRole.tutor,
            name="Colleague",
            email=f"colleague{taken}@example.com",
        )
        row = Group(
            **{
                "organization_id": home,
                "tutor_id": tutor.id,
                "subject_id": subject["id"],
                "name": "Another class",
                **klass,
            }
        )
        session.add(row)
        await session.flush()
        session.add(GroupMember(group_id=row.id, student_id=student_id))
        await session.commit()
        return {"Authorization": f"Bearer {create_access_token(tutor.id, tutor.token_version)}"}


async def test_a_parents_request_comes_first_and_the_childs_own_work_stays_hidden(
    client, tutor, group, student, subject, monkeypatch
):
    sid = student["user"]["id"]
    omar = await _member_of(group["id"], "Omar")
    async with async_session() as session:
        organization_id = await org_id(session)
        assignment = await publish_assignment(
            session,
            group_id=group["id"],
            subject_id=subject["id"],
            organization_id=organization_id,
        )
        for student_id in (sid, omar):
            await submit_work(
                session,
                assignment=assignment,
                student_id=student_id,
                status=SubmissionStatus.needs_review,
                submitted_at=datetime.now(timezone.utc) + timedelta(hours=1),
            )
        # A second class with the same tutor: still one line, counted once.
        second = Group(
            organization_id=organization_id,
            tutor_id=tutor["user"]["id"],
            subject_id=subject["id"],
            name="Second class",
        )
        session.add(second)
        await session.flush()
        session.add(GroupMember(group_id=second.id, student_id=sid))
        organization = await session.get(Organization, organization_id)
        organization.timezone = "Africa/Cairo"
        await session.commit()
    before = await _bell(client, tutor["headers"])
    assert before["count"] == 2

    parent = await register_parent(client, tutor, student)
    asked = (await _ask(client, parent["headers"], sid, parent=True)).json()
    async with async_session() as session:
        await session.execute(
            update(ErasureRequest).values(
                scheduled_for=datetime(2027, 1, 11, 22, 30, tzinfo=timezone.utc)
            )
        )
        await session.commit()
        created = (await session.get(ErasureRequest, asked["id"])).created_at

    body = await _bell(client, tutor["headers"])
    assert body["count"] == 2
    first, work = body["items"]
    assert first["kind"] == "deletion_requested"
    assert first["label"] == "Parent asked to delete Sara's data"
    # Already the 12th in Cairo.
    assert first["sublabel"] == "Will be deleted on Tue 12 Jan"
    assert first["link"] == f"/tutor/students/{sid}?tab=about#delete-data"
    assert datetime.fromisoformat(first["occurred_at"]).replace(tzinfo=None) == created.replace(
        tzinfo=None
    )
    assert work["label"].startswith("Omar submitted")

    # The list is still capped, with the request kept, and the count is not.
    monkeypatch.setattr("app.services.activity.ACTIVITY_LIMIT", 1)
    capped = await _bell(client, tutor["headers"])
    assert (capped["count"], capped["items"]) == (2, [first])
    monkeypatch.undo()

    # The parent's account is gone; the request is not.
    async with async_session() as session:
        await session.execute(update(ErasureRequest).values(requested_by_id=None))
        await session.commit()
    body = await _bell(client, tutor["headers"])
    assert body["items"][0]["label"] == "A parent asked to delete Sara's data"

    # Undone: the line goes and the child's work is back.
    assert (await client.delete(_url(sid), headers=tutor["headers"])).status_code == 204
    assert await _bell(client, tutor["headers"]) == before


async def test_only_the_childs_own_tutors_and_admin_see_the_request(
    client, tutor, group, student, subject
):
    """QA-12: a colleague who does not teach them, and three ways in from
    another organization."""
    sid = student["user"]["id"]
    async with async_session() as session:
        mine = await org_id(session)
        elsewhere = Organization(name="Elsewhere")
        session.add(elsewhere)
        await session.commit()
        other = elsewhere.id
    omar = await _member_of(group["id"], "Omar")
    parent = await register_parent(client, tutor, student)
    async with async_session() as session:
        await link_parent(session, parent["user"]["id"], omar)
        await session.commit()
    teaches = await _teaching(mine, subject, sid)
    outside = [
        await _teaching(mine, subject, omar),
        await _teaching(mine, subject, sid, deleted_at=datetime.now(timezone.utc)),
        await _teaching(other, subject, sid),
        await _teaching(other, subject, sid, organization_id=mine),
        await _teaching(mine, subject, sid, organization_id=other),
        (await _admin(other))["headers"],
    ]
    asked = (await _ask(client, parent["headers"], sid, parent=True)).json()

    admin = (await _admin(mine))["headers"]
    for headers in (tutor["headers"], teaches, admin):
        body = await _bell(client, headers)
        assert (body["count"], [i["kind"] for i in body["items"]]) == (1, ["deletion_requested"])
    for headers in outside:
        assert await _bell(client, headers) == {"count": 0, "items": []}

    await _make_due(asked["id"])
    assert await _sweep() == 1
    assert await _bell(client, admin) == {"count": 0, "items": []}

    # A tutor's own request is not news to anybody.
    assert (await _ask(client, tutor["headers"], omar, "Omar")).status_code == 202
    for headers in (tutor["headers"], admin):
        assert await _bell(client, headers) == {"count": 0, "items": []}
