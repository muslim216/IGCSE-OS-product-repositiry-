"""GET /classifieds says which of the tutor's classes set homework from each one
(T-138), so the Library can show where a classified is used."""

from sqlalchemy import event

from app.db import async_session, engine
from app.models import Assignment, AssignmentStatus, Classified, Group, User, UserRole
from app.models.base import utcnow
from app.security import create_access_token
from tests.factories import make_user, publish_assignment, register_other_tutor

URL = "/api/v1/classifieds"


async def _org_id(user_id: int) -> int:
    async with async_session() as s:
        return (await s.get(User, user_id)).organization_id


async def _group(org_id: int, tutor_id: int, subject_id: int, name: str) -> int:
    async with async_session() as s:
        g = Group(organization_id=org_id, tutor_id=tutor_id, subject_id=subject_id, name=name)
        s.add(g)
        await s.commit()
        return g.id


async def _set_homework(
    classified, subject, org_id, group_id, *, status=AssignmentStatus.published
) -> None:
    async with async_session() as s:
        a: Assignment = await publish_assignment(
            s, group_id=group_id, subject_id=subject["id"], organization_id=org_id
        )
        a.classified_id = classified["id"]
        a.status = status
        await s.commit()


async def _uses(client, headers) -> list[dict]:
    resp = await client.get(URL, headers=headers)
    assert resp.status_code == 200, resp.text
    return resp.json()[0]["used_in"]


async def test_the_classes_it_is_set_in_with_how_many_times(client, tutor, subject, classified):
    tid = tutor["user"]["id"]
    org = await _org_id(tid)
    b = await _group(org, tid, subject["id"], "Year 12")
    a = await _group(org, tid, subject["id"], "Year 10")
    await _set_homework(classified, subject, org, b)
    await _set_homework(classified, subject, org, a)
    await _set_homework(classified, subject, org, a, status=AssignmentStatus.closed)

    assert await _uses(client, tutor["headers"]) == [
        {"group_id": a, "group_name": "Year 10", "homework_count": 2},
        {"group_id": b, "group_name": "Year 12", "homework_count": 1},
    ]


async def test_none_when_nothing_was_set_from_it(client, tutor, classified):
    assert await _uses(client, tutor["headers"]) == []


async def test_homework_not_set_yet_and_a_deleted_class_are_left_out(
    client, tutor, subject, classified
):
    tid = tutor["user"]["id"]
    org = await _org_id(tid)
    draft = await _group(org, tid, subject["id"], "Draft")
    gone = await _group(org, tid, subject["id"], "Gone")
    await _set_homework(classified, subject, org, draft, status=AssignmentStatus.review)
    await _set_homework(classified, subject, org, gone)
    async with async_session() as s:
        deleted = await s.get(Group, gone)
        deleted.deleted_at = utcnow()
        await s.commit()
    assert await _uses(client, tutor["headers"]) == []


async def test_a_class_in_another_organization_or_of_a_colleague_is_never_named(
    client, tutor, subject, classified
):
    tid = tutor["user"]["id"]
    org = await _org_id(tid)
    other = await register_other_tutor(client)
    other_id = other["user"]["id"]
    other_org = await _org_id(other_id)
    # Same tutor id but another organization's class: the organization binds too.
    moved = await _group(other_org, tid, subject["id"], "Moved away")
    foreign = await _group(other_org, other_id, subject["id"], "Foreign")
    async with async_session() as s:
        colleague = await make_user(
            s, organization_id=org, role=UserRole.tutor, name="C", email="c@example.com"
        )
        await s.commit()
        colleague_id = colleague.id
        c_headers = {
            "Authorization": f"Bearer {create_access_token(colleague.id, colleague.token_version)}"
        }
    theirs = await _group(org, colleague_id, subject["id"], "Colleague")
    for group_id in (moved, foreign, theirs):
        await _set_homework(classified, subject, org, group_id)

    assert await _uses(client, tutor["headers"]) == []
    # And neither of them is shown the classified itself.
    for headers in (other["headers"], c_headers):
        assert (await client.get(URL, headers=headers)).json() == []


async def test_the_list_asks_the_same_number_of_questions_however_long_it_is(
    client, tutor, subject, classified
):
    tid = tutor["user"]["id"]
    org = await _org_id(tid)

    async def count() -> int:
        seen: list[str] = []

        def before(conn, cursor, statement, params, context, executemany):
            seen.append(statement)

        event.listen(engine.sync_engine, "before_cursor_execute", before)
        try:
            assert (await client.get(URL, headers=tutor["headers"])).status_code == 200
        finally:
            event.remove(engine.sync_engine, "before_cursor_execute", before)
        return len(seen)

    baseline = await count()
    for i in range(4):
        async with async_session() as s:
            row = Classified(
                organization_id=org,
                tutor_id=tid,
                subject_id=subject["id"],
                title=f"C{i}",
                file_path="x.pdf",
                file_name="x.pdf",
                file_mime="application/pdf",
            )
            s.add(row)
            await s.commit()
            more = {"id": row.id}
        group_id = await _group(org, tid, subject["id"], f"G{i}")
        await _set_homework(more, subject, org, group_id)
    assert await count() == baseline
