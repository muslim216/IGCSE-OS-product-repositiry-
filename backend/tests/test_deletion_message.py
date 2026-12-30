"""T-131: a parent asks to delete their child's data, and the child's tutors are told.

Who is told and who is not, the words, the second check at sending, and that the
wipe takes the messages with it. The line in the bell is in `test_activity_deletion.py`.
"""

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import delete, select, update

from app.db import async_session
from app.models import (
    ErasureRequest,
    ErasureRequesterRole,
    ErasureRequestStatus,
    Group,
    GroupMember,
    Job,
    JobStatus,
    Notification,
    NotificationChannel,
    NotificationKind,
    NotificationPreference,
    NotificationStatus,
    Organization,
    ParentLink,
    User,
    UserRole,
)
from app.services import erasure
from app.services.notifications import triggers
from app.services.notifications.templates import TEMPLATES, render_email
from app.workers.handlers import register_all
from app.workers.jobs import process_one_job
from tests.factories import (
    add_contact,
    link_parent,
    make_user,
    org_id,
    patch_channels,
    register_parent,
)
from tests.test_data_export import _admin
from tests.test_erasure import _ask, _make_due, _sweep, _url

EMAIL = NotificationChannel.email


async def _messages() -> list[Notification]:
    async with async_session() as s:
        return list(
            await s.scalars(
                select(Notification)
                .where(Notification.kind == NotificationKind.deletion_requested)
                .order_by(Notification.id)
            )
        )


async def _told() -> list[int]:
    return [note.recipient_user_id for note in await _messages()]


async def _staff(name: str, *, organization_id: int, role=UserRole.tutor) -> int:
    async with async_session() as s:
        user = await make_user(
            s,
            organization_id=organization_id,
            role=role,
            name=name,
            email=f"{name.lower().replace(' ', '-')}@example.com",
        )
        await s.commit()
        return user.id


async def _class(tutor_id: int, subject, organization_id: int, *members: int, deleted=False) -> int:
    async with async_session() as s:
        klass = Group(
            organization_id=organization_id,
            tutor_id=tutor_id,
            subject_id=subject["id"],
            name="Another class",
            deleted_at=datetime.now(timezone.utc) if deleted else None,
        )
        s.add(klass)
        await s.flush()
        s.add_all([GroupMember(group_id=klass.id, student_id=sid) for sid in members])
        await s.commit()
        return klass.id


@pytest.fixture
async def org(tutor) -> int:
    async with async_session() as s:
        return await org_id(s)


@pytest.fixture
async def parent(client, tutor, student) -> dict:
    return await register_parent(client, tutor, student)


@pytest.fixture
async def asks(client, parent, student):
    """The parent asks, or undoes it, through the route they use."""

    async def ask(*, undo: bool = False):
        sid = student["user"]["id"]
        if undo:
            resp = await client.delete(_url(sid, parent=True), headers=parent["headers"])
            assert resp.status_code == 204, resp.text
            return None
        resp = await _ask(client, parent["headers"], sid, parent=True)
        assert resp.status_code == 202, resp.text
        return resp.json()["id"]

    return ask


@pytest.fixture
async def inbox(monkeypatch, tutor):
    """The tutor's confirmed email address, and what arrives at it."""
    fakes = patch_channels(monkeypatch)
    register_all()
    async with async_session() as s:
        await add_contact(s, tutor["user"]["id"], channel=EMAIL, address="tutor@example.com")
        await s.commit()
    return fakes[EMAIL].sent


async def _drain() -> None:
    while await process_one_job():
        pass


# ---------------------------------------------------------------- who is told


async def test_every_tutor_who_teaches_the_child_is_told_once(tutor, subject, student, org, asks):
    sid, mine = student["user"]["id"], tutor["user"]["id"]
    colleague = await _staff("Colleague", organization_id=org)
    await _class(colleague, subject, org, sid)
    # A second class with the same tutor is still one message to them.
    await _class(mine, subject, org, sid)
    request_id = await asks()

    notes = await _messages()
    assert [n.recipient_user_id for n in notes] == sorted([mine, colleague])
    assert {n.idempotency_key for n in notes} == {
        f"deletion_requested:{request_id}:{mine}",
        f"deletion_requested:{request_id}:{colleague}",
    }
    async with async_session() as s:
        due = triggers.day_phrase((await s.get(ErasureRequest, request_id)).scheduled_for, None)
    for note in notes:
        # The parent is not named: people choose their own names.
        assert note.params == {"student_name": "Sara", "delete_date": due}
        assert note.link_path == f"/tutor/students/{sid}?tab=about#delete-data"


async def test_a_request_from_a_tutor_or_an_admin_sends_nothing(client, tutor, student, org):
    sid = student["user"]["id"]
    for headers in (tutor["headers"], (await _admin(org))["headers"]):
        assert (await _ask(client, headers, sid)).status_code == 202
        assert await _messages() == []
        assert (await client.delete(_url(sid), headers=headers)).status_code == 204


async def test_nobody_else_is_told(tutor, subject, student, org, asks):
    """QA-12: every way of being near the child without teaching them."""
    sid = student["user"]["id"]
    async with async_session() as s:
        elsewhere = Organization(name="Elsewhere")
        s.add(elsewhere)
        await s.commit()
        other_org = elsewhere.id
    classmate = await _staff("Omar", organization_id=org, role=UserRole.student)
    await _class(await _staff("Another class", organization_id=org), subject, org, classmate)
    await _class(
        await _staff("Deleted class", organization_id=org), subject, org, sid, deleted=True
    )
    left = await _class(await _staff("Left class", organization_id=org), subject, org, sid)
    async with async_session() as s:
        await s.execute(delete(GroupMember).where(GroupMember.group_id == left))
        await s.commit()
    foreign = await _staff("Foreign tutor", organization_id=other_org)
    await _class(foreign, subject, other_org, sid)
    await _class(foreign, subject, org, sid)
    await _class(await _staff("Foreign class", organization_id=org), subject, other_org, sid)
    # An admin can own a class; the bell shows it to them instead.
    boss = await _staff("Admin", organization_id=org, role=UserRole.admin)
    await _class(boss, subject, org, sid)

    await asks()
    assert await _told() == [tutor["user"]["id"]]


async def test_a_child_in_no_live_class_has_nobody_to_tell(group, asks):
    async with async_session() as s:
        await s.execute(
            update(Group)
            .where(Group.id == group["id"])
            .values(deleted_at=datetime.now(timezone.utc))
        )
        await s.commit()
    await asks()
    assert await _messages() == []


# ------------------------------------------------------------------- how often


async def test_asking_again_after_an_undo_is_a_second_message(asks):
    first = await asks()
    assert await asks() == first  # still waiting: the same request, no new message
    assert len(await _messages()) == 1
    await asks(undo=True)
    second = await asks()
    assert [n.idempotency_key.split(":")[1] for n in await _messages()] == [str(first), str(second)]


async def test_the_fourth_message_in_a_day_is_not_sent_and_the_bell_still_shows_it(
    client, tutor, student, asks, inbox
):
    # The tutor's own requests do not use up what a parent may send.
    for _ in range(triggers.DELETION_REQUESTS_A_DAY):
        assert (await _ask(client, tutor["headers"], student["user"]["id"])).status_code == 202
        await asks(undo=True)
    for _ in range(3):
        await asks()
        await _drain()
        await asks(undo=True)
    assert len(inbox) == 3
    await asks()
    await _drain()
    assert len(inbox) == 3
    bell = (await client.get("/api/v1/me/activity", headers=tutor["headers"])).json()
    assert [item["kind"] for item in bell["items"]] == ["deletion_requested"]

    # A day later the next one is told again.
    await asks(undo=True)
    async with async_session() as s:
        await s.execute(
            update(ErasureRequest).values(
                created_at=datetime.now(timezone.utc) - timedelta(hours=25)
            )
        )
        await s.commit()
    await asks()
    await _drain()
    assert len(inbox) == 4


async def test_asking_over_and_over_stops_spending_the_shared_allowance(client, asks, inbox, tutor):
    for _ in range(triggers.DELETION_REQUESTS_A_DAY):
        await asks()
        await asks(undo=True)
    before = len(await _messages())
    await asks()
    assert len(await _messages()) == before == triggers.DELETION_REQUESTS_A_DAY
    bell = (await client.get("/api/v1/me/activity", headers=tutor["headers"])).json()
    assert [item["kind"] for item in bell["items"]] == ["deletion_requested"]


async def test_a_message_that_failed_does_not_use_up_the_day(asks, inbox):
    for _ in range(3):
        await asks()
        async with async_session() as s:
            await s.execute(update(Notification).values(status=NotificationStatus.failed))
            await s.commit()
        await asks(undo=True)
    await asks()
    await _drain()
    assert len(inbox) == 1


async def test_requests_undone_before_they_were_sent_do_not_use_up_the_day(asks, inbox):
    for _ in range(3):
        await asks()
        await asks(undo=True)
    await asks()
    await _drain()
    assert len(inbox) == 1


async def test_one_child_using_up_the_day_leaves_another_child_told(
    client, tutor, subject, group, org, asks, inbox
):
    for _ in range(3):
        await asks()
        await _drain()
        await asks(undo=True)
    await asks()
    await _drain()
    assert len(inbox) == 3
    async with async_session() as s:
        omar = await make_user(
            s, organization_id=org, role=UserRole.student, name="Omar", email="omar@example.com"
        )
        s.add(GroupMember(group_id=group["id"], student_id=omar.id))
        theirs = await make_user(
            s, organization_id=org, role=UserRole.parent, name="Dina", email="dina@example.com"
        )
        s.add(ParentLink(parent_id=theirs.id, student_id=omar.id))
        await s.flush()
        await erasure.request_erasure(s, omar, theirs, "Omar")
    await _drain()
    assert len(inbox) == 4
    assert inbox[-1]["params"]["student_name"] == "Omar"


async def test_two_requests_at_once_are_one_request_and_one_message(
    student, parent, asks, monkeypatch, caplog
):
    first = await asks()
    real = erasure.pending_request
    calls = []

    async def blind_once(session, student_id):
        calls.append(student_id)
        return None if len(calls) == 1 else await real(session, student_id)

    monkeypatch.setattr(erasure, "pending_request", blind_once)
    async with async_session() as s:
        child = await s.get(User, student["user"]["id"])
        asker = await s.get(User, parent["user"]["id"])
        assert (await erasure.request_erasure(s, child, asker, "Sara")).id == first
    assert len(calls) == 2
    assert len(await _messages()) == 1
    # Settled where it always was, not by an announcement that failed.
    assert not [r for r in caplog.records if r.name == "notifications" and r.levelname == "ERROR"]


# ------------------------------------------------------------------- the words


async def test_the_email_says_exactly_this(student, parent, org, tutor):
    async with async_session() as s:
        organization = await s.get(Organization, org)
        organization.timezone = "Africa/Cairo"
        request = ErasureRequest(
            organization_id=org,
            student_id=student["user"]["id"],
            requested_by_id=parent["user"]["id"],
            requested_role=ErasureRequesterRole.parent,
            # Already the 12th in Cairo.
            scheduled_for=datetime(2027, 1, 11, 22, 30, tzinfo=timezone.utc),
        )
        s.add(request)
        await s.flush()
        await triggers.announce_deletion_requested(s, request)
        await s.commit()
    [note] = await _messages()
    subject, body = render_email(
        TEMPLATES[NotificationKind.deletion_requested], note.params, "https://app/x"
    )
    assert subject == "A parent asked to delete Sara's data"
    assert body == (
        "Sara's parent asked Avora to delete everything about them. "
        "It will be deleted on Tue 12 Jan. You can undo it from their page until then."
        "\n\nOpen Avora: https://app/x\n"
    )


# ----------------------------------------------------------- checked at sending


async def test_it_is_sent_although_the_child_is_waiting_to_be_deleted(student, asks, inbox):
    """The one message about a waiting child that must go out: anything that
    silences the others (T-129) has to leave this kind alone."""
    await asks()
    await _drain()
    [sent] = inbox
    assert sent["params"]["student_name"] == "Sara"
    assert sent["link_url"].endswith(
        f"/tutor/students/{student['user']['id']}?tab=about#delete-data"
    )
    assert [n.status for n in await _messages()] == [NotificationStatus.sent]


async def test_a_request_undone_before_the_message_goes_sends_nothing(asks, inbox):
    await asks()
    await asks(undo=True)
    await _drain()
    assert inbox == []
    # Gone, not "suppressed": the tutor's undelivered list would call it an opt-out.
    assert await _messages() == []


async def test_a_new_request_does_not_revive_the_message_of_the_undone_one(
    client, tutor, student, asks, inbox
):
    await asks()
    await asks(undo=True)
    second = await asks()
    await _drain()
    assert len(inbox) == 1
    [note] = await _messages()
    assert note.idempotency_key.split(":")[1] == str(second)
    # Nor does one the tutor makes themselves.
    await asks(undo=True)
    await asks()
    await asks(undo=True)
    assert (await _ask(client, tutor["headers"], student["user"]["id"])).status_code == 202
    await _drain()
    assert len(inbox) == 1


@pytest.mark.parametrize("change", ["left", "deleted", "role"])
async def test_a_tutor_who_stopped_teaching_the_child_is_not_told(
    tutor, group, asks, inbox, change
):
    await asks()
    async with async_session() as s:
        if change == "left":
            await s.execute(delete(GroupMember).where(GroupMember.group_id == group["id"]))
        elif change == "deleted":
            taught = await s.get(Group, group["id"])
            taught.deleted_at = datetime.now(timezone.utc)
        else:
            teacher = await s.get(User, tutor["user"]["id"])
            teacher.role = UserRole.admin
        await s.commit()
    await _drain()
    assert inbox == []
    assert await _messages() == []


# ------------------------------------------------- it never stops the deletion


async def test_a_message_that_cannot_be_queued_leaves_the_request_and_no_name_in_the_log(
    student, asks, monkeypatch, caplog
):
    async def boom(*args, **kwargs):
        raise RuntimeError("could not store Sara")

    monkeypatch.setattr(triggers, "notify", boom)
    request_id = await asks()
    async with async_session() as s:
        assert (await s.get(ErasureRequest, request_id)).status == ErasureRequestStatus.pending
        assert (await s.get(User, student["user"]["id"])).erasure_requested_at is not None
    [record] = [r for r in caplog.records if r.name == "notifications"]
    assert f"deletion request {request_id}" in record.getMessage()
    assert "RuntimeError" in record.getMessage()
    assert "Sara" not in caplog.text


async def test_switched_off_there_is_no_message_and_the_bell_still_says_so(
    client, tutor, asks, inbox
):
    async with async_session() as s:
        s.add(
            NotificationPreference(
                user_id=tutor["user"]["id"],
                kind=NotificationKind.deletion_requested,
                channel=EMAIL,
                enabled=False,
            )
        )
        await s.commit()
    await asks()
    await _drain()
    assert inbox == []
    bell = (await client.get("/api/v1/me/activity", headers=tutor["headers"])).json()
    assert [item["kind"] for item in bell["items"]] == ["deletion_requested"]


# ------------------------------------------------------------------- the wipe


async def test_the_wipe_takes_every_message_about_the_child_and_nobody_elses(
    client, tutor, subject, group, student, parent, org, asks, inbox
):
    sid = student["user"]["id"]
    colleague = await _staff("Colleague", organization_id=org)
    await _class(colleague, subject, org, sid)
    async with async_session() as s:
        # Another child with the very same name, whose parent asks too.
        namesake = await make_user(
            s, organization_id=org, role=UserRole.student, name="Sara", email="s2@example.com"
        )
        s.add(GroupMember(group_id=group["id"], student_id=namesake.id))
        await link_parent(s, parent["user"]["id"], namesake.id)
        await s.commit()
        other_sid = namesake.id
    await asks()
    await asks(undo=True)
    request_id = await asks()
    theirs = await _ask(client, parent["headers"], other_sid, parent=True)
    assert theirs.status_code == 202, theirs.text
    assert len(await _messages()) == 5  # two requests to two tutors, and the namesake's one

    async with async_session() as s:
        # No parent left, and one of the sends is running: neither may matter.
        await s.execute(delete(ParentLink).where(ParentLink.student_id == sid))
        job = await s.scalar(select(Job).where(Job.type == "send_notification").limit(1))
        job.status = JobStatus.running
        await s.commit()
        running = job.id
    await _make_due(request_id)
    assert await _sweep() == 1

    [left] = await _messages()
    assert left.idempotency_key.split(":")[1] == str(theirs.json()["id"])
    async with async_session() as s:
        jobs = (await s.scalars(select(Job))).all()
        assert not [j for j in jobs if "Sara" in str(j.payload)]
        job = await s.get(Job, running)
        job.status = JobStatus.pending
        await s.commit()
    # The sends left behind find nothing to send.
    await _drain()
    assert len(inbox) == 1
