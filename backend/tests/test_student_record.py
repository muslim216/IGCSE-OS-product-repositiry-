"""The homework list on a student's record (`/students/{id}/crm`): what order it
is in, and work a tutor asked for again."""

from datetime import datetime, timedelta, timezone

import pytest

from app.db import async_session
from tests.factories import org_id, publish_assignment
from tests.redo_world import (  # noqa: F401  (fixtures and helpers)
    API,
    _no_real_ai,
    _redo,
    assignment_all_scheme,
    homework_attempt,
)

pytestmark = pytest.mark.usefixtures("marks_count_at_once")

NOW = datetime.now(timezone.utc)


async def _record(a) -> list[dict]:
    resp = await a.client.get(
        f"{API}/students/{a.student['user']['id']}/crm", headers=a.tutor["headers"]
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["homework"]


async def _set(a, title: str, due_at: datetime | None) -> None:
    async with async_session() as session:
        await publish_assignment(
            session,
            group_id=a.group["id"],
            subject_id=a.subject["id"],
            organization_id=await org_id(session),
            title=title,
            due_at=due_at,
        )
        await session.commit()


async def test_work_asked_for_again_says_so_until_it_comes_in(homework_attempt):  # noqa: F811
    a = homework_attempt
    (before,) = await _record(a)
    assert (before["submission_status"], before["redo_asked"]) == ("auto_finalized", False)

    assert (await _redo(a)).status_code == 201
    (asked,) = await _record(a)
    assert (asked["submission_status"], asked["redo_asked"]) == (None, True)
    assert asked["total_final"] is None

    assert (await a.hand_in()).status_code in (200, 201)
    (again,) = await _record(a)
    assert again["submission_status"] is not None
    assert again["redo_asked"] is False


async def test_the_latest_due_comes_first_and_no_due_date_comes_last(homework_attempt):  # noqa: F811
    a = homework_attempt
    await _set(a, "No date", None)
    await _set(a, "Last week", NOW - timedelta(days=7))
    await _set(a, "Next week", NOW + timedelta(days=7))
    titles = [h["title"] for h in await _record(a)]
    dated = [t for t in titles if t in ("Next week", "Last week")]
    assert dated == ["Next week", "Last week"]
    assert titles.index("No date") > titles.index("Last week")
