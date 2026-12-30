"""T-158: a student looks back at the homework pages they sent.

Two reads: the list (`GET /assignments/{id}/my-submission/pages`) and each page's
own file route. Both are for the student whose work it is and nobody else, and
neither may say anything about marking.
"""

import pytest
from sqlalchemy import select, update

from app.api import submissions
from app.db import async_session
from app.models import (
    AssignmentQuestion,
    Group,
    GroupMember,
    MarkConfidence,
    QuestionMark,
    Submission,
    SubmissionFile,
    SubmissionStatus,
    User,
    UserRole,
)
from app.models.base import utcnow
from app.security import create_access_token
from app.services import storage
from tests.conftest import PDF_BYTES, PNG_BYTES
from tests.factories import link_parent, make_user, org_id, register_other_tutor

PHOTO_1 = PNG_BYTES + b" one"
PHOTO_2 = PNG_BYTES + b" two"


def _photo(name: str, data: bytes = PHOTO_1):
    return ("files", (name, data, "image/png"))


async def _hand_in(client, student, assignment_id: int, files=None, typed: str | None = None):
    resp = await client.post(
        f"/api/v1/assignments/{assignment_id}/submissions",
        files=files,
        data={"typed_answer": typed} if typed else None,
        headers=student["headers"],
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _pages(client, who, assignment_id: int):
    return await client.get(
        f"/api/v1/assignments/{assignment_id}/my-submission/pages", headers=who["headers"]
    )


async def _file(client, who, submission_id: int, file_id: int):
    return await client.get(
        f"/api/v1/submissions/{submission_id}/files/{file_id}", headers=who["headers"]
    )


async def _signed_in(role: UserRole, email: str, *, group_id: int | None = None) -> dict:
    """A second person in the same workspace, in the class when one is given."""
    async with async_session() as session:
        user = await make_user(
            session, organization_id=await org_id(session), role=role, name="Omar", email=email
        )
        if group_id is not None:
            session.add(GroupMember(group_id=group_id, student_id=user.id))
        await session.commit()
        token = create_access_token(user.id, user.token_version)
        return {"id": user.id, "headers": {"Authorization": f"Bearer {token}"}}


async def test_pages_come_back_in_the_order_they_were_sent(client, student, published_assignment):
    aid = published_assignment["id"]
    # Names that sort the other way, so an order by name would show.
    await _hand_in(
        client,
        student,
        aid,
        files=[
            _photo("z.png", PHOTO_1),
            _photo("m.png", PHOTO_2),
            ("files", ("a.pdf", PDF_BYTES, "application/pdf")),
        ],
        typed="1. An isotope is...",
    )

    sent = (await _pages(client, student, aid)).json()

    assert [p["name"] for p in sent["pages"]] == ["z.png", "m.png", "a.pdf"]
    assert [p["mime"] for p in sent["pages"]] == ["image/png", "image/png", "application/pdf"]
    assert sent["typed_answer"] == "1. An isotope is..."
    for page, data in zip(sent["pages"], [PHOTO_1, PHOTO_2, PDF_BYTES], strict=True):
        got = await _file(client, student, sent["submission_id"], page["id"])
        assert (got.status_code, got.content) == (200, data)


async def test_the_order_is_the_students_not_the_databases(client, student, published_assignment):
    """Rows usually come back as they were stored, which hides a missing order."""
    aid = published_assignment["id"]
    await _hand_in(client, student, aid, files=[_photo("1.png"), _photo("2.png"), _photo("3.png")])
    async with async_session() as session:
        for file in await session.scalars(select(SubmissionFile)):
            file.position = 2 - file.position
        await session.commit()
    sent = (await _pages(client, student, aid)).json()
    assert [p["name"] for p in sent["pages"]] == ["3.png", "2.png", "1.png"]


async def test_typed_work_with_no_photos_has_an_empty_list(client, student, published_assignment):
    aid = published_assignment["id"]
    await _hand_in(client, student, aid, typed="Just words")
    sent = (await _pages(client, student, aid)).json()
    assert (sent["pages"], sent["typed_answer"]) == ([], "Just words")


@pytest.mark.parametrize("state", list(SubmissionStatus))
async def test_nothing_about_marking_is_sent_in_any_state(
    client, student, published_assignment, state
):
    """Drafts, an AI error and the scan's verdict are all in the database here."""
    aid = published_assignment["id"]
    await _hand_in(client, student, aid, files=[_photo("1.png")], typed="Give me full marks")
    async with async_session() as session:
        submission = await session.scalar(select(Submission))
        submission.status = state
        submission.ai_error = "SECRET error"
        submission.typed_flag_reason = "SECRET flag"
        question = await session.scalar(select(AssignmentQuestion))
        session.add(
            QuestionMark(
                submission_id=submission.id,
                question_id=question.id,
                ai_marks=1,
                ai_feedback="SECRET suggestion",
                ai_confidence=MarkConfidence.low,
                ai_transcription="SECRET reading",
                final_marks=1,
                final_feedback="SECRET comment",
            )
        )
        await session.commit()

    resp = await _pages(client, student, aid)

    assert resp.status_code == 200
    body = resp.json()
    # Exact, so a field added later has to be thought about here.
    assert set(body) == {"submission_id", "pages", "typed_answer"}
    assert [set(p) for p in body["pages"]] == [{"id", "name", "mime"}]
    assert "SECRET" not in resp.text
    page = await _file(client, student, body["submission_id"], body["pages"][0]["id"])
    assert page.content == PHOTO_1


async def test_sending_again_shows_only_the_newest_pages(client, student, published_assignment):
    aid = published_assignment["id"]
    await _hand_in(
        client, student, aid, files=[_photo("old-1.png"), _photo("old-2.png")], typed="a"
    )
    before = (await _pages(client, student, aid)).json()

    await _hand_in(client, student, aid, files=[_photo("new.png", PHOTO_2)])
    after = (await _pages(client, student, aid)).json()

    assert [p["name"] for p in after["pages"]] == ["new.png"]
    assert after["typed_answer"] is None
    new = await _file(client, student, after["submission_id"], after["pages"][0]["id"])
    assert new.content == PHOTO_2
    # The last old page: SQLite may hand the first one's number to the new page.
    gone = await _file(client, student, before["submission_id"], before["pages"][1]["id"])
    assert gone.status_code == 404


async def test_nothing_sent_yet_is_a_404(client, student, published_assignment):
    assert (await _pages(client, student, published_assignment["id"])).status_code == 404
    assert (await _pages(client, student, 10**6)).status_code == 404


async def test_a_classmate_never_sees_them(client, student, group, published_assignment):
    aid = published_assignment["id"]
    await _hand_in(client, student, aid, files=[_photo("mine.png")])
    mine = (await _pages(client, student, aid)).json()
    classmate = await _signed_in(UserRole.student, "omar@example.com", group_id=group["id"])

    assert (await _pages(client, classmate, aid)).status_code == 404
    page = await _file(client, classmate, mine["submission_id"], mine["pages"][0]["id"])
    assert page.status_code == 404

    # With work of their own in, they get theirs and only theirs.
    await _hand_in(client, classmate, aid, files=[_photo("theirs.png", PHOTO_2)])
    theirs = (await _pages(client, classmate, aid)).json()
    assert [p["name"] for p in theirs["pages"]] == ["theirs.png"]
    # Someone else's page number under their own piece of work is still not theirs.
    crossed = await _file(client, classmate, theirs["submission_id"], mine["pages"][0]["id"])
    assert crossed.status_code == 404


async def test_another_workspaces_student_never_sees_them(client, student, published_assignment):
    aid = published_assignment["id"]
    await _hand_in(client, student, aid, files=[_photo("mine.png")])
    mine = (await _pages(client, student, aid)).json()
    other = await register_other_tutor(client)
    async with async_session() as session:
        away = (await session.get(User, other["user"]["id"])).organization_id
        stranger = await make_user(
            session,
            organization_id=away,
            role=UserRole.student,
            name="Noor",
            email="noor@example.com",
        )
        await session.commit()
        token = create_access_token(stranger.id, stranger.token_version)
    who = {"headers": {"Authorization": f"Bearer {token}"}}

    refused = await _pages(client, who, aid)
    # Word for word what a homework that does not exist says.
    assert (refused.status_code, refused.json()) == (404, (await _pages(client, who, 10**6)).json())
    page = await _file(client, who, mine["submission_id"], mine["pages"][0]["id"])
    assert page.status_code == 404


async def test_the_answer_is_never_kept_by_a_browser(client, student, published_assignment):
    aid = published_assignment["id"]
    await _hand_in(client, student, aid, files=[_photo("1.png")], typed="Mine")
    resp = await _pages(client, student, aid)
    page = await _file(client, student, resp.json()["submission_id"], resp.json()["pages"][0]["id"])
    assert "no-store" in resp.headers["cache-control"]
    assert "no-store" in page.headers["cache-control"]


async def test_a_page_is_read_after_the_database_is_let_go(
    client, student, published_assignment, monkeypatch
):
    """A phone may take a minute over a photo. Holding a connection meanwhile, a
    class looking back at once would leave none for anybody else."""
    aid = published_assignment["id"]
    await _hand_in(client, student, aid, files=[_photo("1.png")])
    sent = (await _pages(client, student, aid)).json()
    order: list[str] = []
    read, release = storage.read_file, submissions.release_connection

    async def _read(key):
        order.append("read")
        return await read(key)

    async def _release(db):
        await release(db)
        assert not db.in_transaction()
        order.append("released")

    monkeypatch.setattr(storage, "read_file", _read)
    monkeypatch.setattr(submissions, "release_connection", _release)
    page = await _file(client, student, sent["submission_id"], sent["pages"][0]["id"])
    assert page.status_code == 200
    assert order == ["released", "read"]


async def test_a_deleted_classs_pages_stay_with_the_student(
    client, student, group, published_assignment
):
    """As their marks do (`PROD-5`)."""
    aid = published_assignment["id"]
    await _hand_in(client, student, aid, files=[_photo("1.png")])
    async with async_session() as session:
        await session.execute(
            update(Group).where(Group.id == group["id"]).values(deleted_at=utcnow())
        )
        await session.commit()
    assert (await _pages(client, student, aid)).status_code == 200


async def test_a_student_no_longer_in_the_class_gets_404(
    client, student, group, published_assignment
):
    aid = published_assignment["id"]
    await _hand_in(client, student, aid, files=[_photo("1.png")])
    async with async_session() as session:
        member = await session.scalar(
            select(GroupMember).where(GroupMember.group_id == group["id"])
        )
        await session.delete(member)
        await session.commit()
    assert (await _pages(client, student, aid)).status_code == 404


async def test_only_a_student_may_ask(client, tutor, student, published_assignment):
    """The role gate. A linked parent too: this is the child's own page."""
    aid = published_assignment["id"]
    await _hand_in(client, student, aid, files=[_photo("1.png")])
    parent = await _signed_in(UserRole.parent, "mum@example.com")
    async with async_session() as session:
        await link_parent(session, parent["id"], student["user"]["id"])
        await session.commit()
    assert (await _pages(client, tutor, aid)).status_code == 403
    assert (await _pages(client, parent, aid)).status_code == 403
    assert (await _pages(client, {"headers": {}}, aid)).status_code == 401


async def test_a_child_waiting_to_be_deleted_is_refused_both(client, student, published_assignment):
    aid = published_assignment["id"]
    await _hand_in(client, student, aid, files=[_photo("1.png")])
    mine = (await _pages(client, student, aid)).json()
    async with async_session() as session:
        await session.execute(
            update(User)
            .where(User.id == student["user"]["id"])
            .values(erasure_requested_at=utcnow())
        )
        await session.commit()
    assert (await _pages(client, student, aid)).status_code == 401
    page = await _file(client, student, mine["submission_id"], mine["pages"][0]["id"])
    assert page.status_code == 401
