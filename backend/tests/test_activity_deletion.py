"""The bell when a parent asks to delete their child's data (T-131): who sees the
line, what it says, and that it goes. The message is in `test_deletion_message.py`."""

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
