"""'Where is this class up to?' has one answer (T-084).

Four screens answer it: the teaching plan, the class report, the Syllabus tab's
"Where is this class up to?" and the lesson record. They must read what is taught
from one place (`taught_before.class_coverage`: recorded lessons plus the tutor's
taught-before ticks, `PROD-14`), so these tests compare the screens with each other
rather than each with a fixed number."""

from datetime import datetime, timezone

import pytest
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.db import async_session
from app.models import Chapter, Group, Lesson, LessonTopic, PlanSlot, TeachingPlan, Topic, User
from app.security import create_access_token
from app.services.class_report import build_class_report
from app.services.plan_drafting import _covered_topic_ids
from app.services.plan_reflow import reflow_plan_slots
from seed import demo
from tests.plan_world import make_chapters
from tests.test_today_overview import NOW


def _url(group_id: int) -> str:
    return f"/api/v1/groups/{group_id}/taught-before"


async def _report_taught(s, group: Group, now=NOW) -> set[int]:
    report = await build_class_report(s, group, now=now)
    return {t.topic_id for c in report.chapters for t in c.topics if t.taught}


async def _syllabus_tab_taught(client, headers, group_id: int) -> set[int]:
    resp = await client.get(_url(group_id), headers=headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    return set(body["topic_ids"]) | set(body["taught_in_lessons"])


async def test_report_syllabus_tab_and_drafter_agree_on_what_is_taught(
    client, tutor, group, subject
):
    ch = await make_chapters(subject, topics_in_c1=3)
    lesson_topic, ticked_topic, untaught = ch["t1"]
    async with async_session() as s:
        lesson = Lesson(
            organization_id=(await s.get(Group, group["id"])).organization_id,
            group_id=group["id"],
            date=NOW.date(),
            duration_min=60,
        )
        s.add(lesson)
        await s.flush()
        s.add(LessonTopic(lesson_id=lesson.id, topic_id=lesson_topic))
        await s.commit()
    resp = await client.put(
        _url(group["id"]), json={"topic_ids": [ticked_topic]}, headers=tutor["headers"]
    )
    assert resp.status_code == 200, resp.text

    tab = await _syllabus_tab_taught(client, tutor["headers"], group["id"])
    async with async_session() as s:
        g = await s.get(Group, group["id"])
        report = await _report_taught(s, g)
        drafter = await _covered_topic_ids(s, g)
    assert tab == report == drafter == {lesson_topic, ticked_topic}
    assert untaught not in tab
    # The two sources stay apart on the tab: a recorded lesson is not a tick the
    # tutor can untick, and a tick is not a lesson.
    body = (await client.get(_url(group["id"]), headers=tutor["headers"])).json()
    assert body["taught_in_lessons"] == [lesson_topic]
    assert body["topic_ids"] == [ticked_topic]


async def test_another_classs_lessons_do_not_count(client, tutor, group, subject):
    """`taught_in_lessons` is this class's record only (`SEC-7`)."""
    ch = await make_chapters(subject, topics_in_c1=1)
    async with async_session() as s:
        other = Group(
            organization_id=(await s.get(Group, group["id"])).organization_id,
            tutor_id=tutor["user"]["id"],
            subject_id=subject["id"],
            name="Other class",
        )
        s.add(other)
        await s.flush()
        lesson = Lesson(
            organization_id=other.organization_id,
            group_id=other.id,
            date=NOW.date(),
            duration_min=60,
        )
        s.add(lesson)
        await s.flush()
        s.add(LessonTopic(lesson_id=lesson.id, topic_id=ch["t1"][0]))
        await s.commit()
    body = (await client.get(_url(group["id"]), headers=tutor["headers"])).json()
    assert body["taught_in_lessons"] == []


@pytest.mark.usefixtures("no_ai_key")
async def test_the_demo_class_tells_one_story(client):
    """The fault as reproduced on the demo data: the plan restarted at chapter 1
    while recorded lessons had already taught chapters 1 and 2, and the Syllabus
    tab said nothing about those lessons."""
    await demo.main()
    async with async_session() as s:
        tutor = await s.scalar(select(User).where(User.email == "demo-tutor@example.com"))
        group = await s.scalar(select(Group).where(Group.tutor_id == tutor.id).order_by(Group.id))
        headers = {"Authorization": f"Bearer {create_access_token(tutor.id, tutor.token_version)}"}
        group_id = group.id
        report = await _report_taught(s, group, now=datetime.now(timezone.utc))
        recorded = set(
            await s.scalars(
                select(LessonTopic.topic_id)
                .join(Lesson, Lesson.id == LessonTopic.lesson_id)
                .where(Lesson.group_id == group.id)
            )
        )
        chapters = list(
            await s.scalars(
                select(Chapter)
                .where(Chapter.subject_id == group.subject_id)
                .options(selectinload(Chapter.topics))
            )
        )

    # The lesson record and the report agree, and the demo has taught something.
    assert recorded
    assert recorded <= report
    # The Syllabus tab shows the same topics as taught.
    assert await _syllabus_tab_taught(client, headers, group_id) == report

    fully_taught = {c.id for c in chapters if c.topics and {t.id for t in c.topics} <= report}
    assert fully_taught, "the demo is meant to have whole chapters already taught"

    async def plan_chapters() -> set[int]:
        async with async_session() as s:
            plan = await s.scalar(select(TeachingPlan).where(TeachingPlan.group_id == group_id))
            return set(
                await s.scalars(select(PlanSlot.chapter_id).where(PlanSlot.plan_id == plan.id))
            )

    # The plan does not re-teach a chapter the record says is taught...
    planned = await plan_chapters()
    assert planned
    assert not planned & fully_taught
    # ...and a syllabus edit's reflow does not put it back.
    async with async_session() as s:
        plan = await s.scalar(select(TeachingPlan).where(TeachingPlan.group_id == group_id))
        outcome = await reflow_plan_slots(s, plan.id)
        await s.commit()
    assert outcome is not None
    assert outcome["status"] == "reflowed"
    assert not (await plan_chapters()) & fully_taught


@pytest.mark.usefixtures("no_ai_key")
async def test_a_reflow_with_every_chapter_taught_changes_nothing(client):
    """Every topic taught: the reflow records `all_taught` and leaves the slots be,
    as a draft does, rather than replanning chapters the class has finished."""
    await demo.main()
    async with async_session() as s:
        tutor = await s.scalar(select(User).where(User.email == "demo-tutor@example.com"))
        group = await s.scalar(select(Group).where(Group.tutor_id == tutor.id).order_by(Group.id))
        headers = {"Authorization": f"Bearer {create_access_token(tutor.id, tutor.token_version)}"}
        group_id = group.id
        all_topics = list(
            await s.scalars(select(Topic.id).where(Topic.subject_id == group.subject_id))
        )
        plan = await s.scalar(select(TeachingPlan).where(TeachingPlan.group_id == group_id))
        plan_id = plan.id

    async def slot_rows() -> list[tuple]:
        async with async_session() as s:
            return list(
                (
                    await s.execute(
                        select(PlanSlot.id, PlanSlot.chapter_id, PlanSlot.scheduled_date)
                        .where(PlanSlot.plan_id == plan_id)
                        .order_by(PlanSlot.id)
                    )
                ).all()
            )

    before = await slot_rows()
    resp = await client.put(_url(group_id), json={"topic_ids": all_topics}, headers=headers)
    assert resp.status_code == 200, resp.text
    async with async_session() as s:
        outcome = await reflow_plan_slots(s, plan_id)
        await s.commit()
    assert outcome is not None
    assert outcome["status"] == "failed"
    assert outcome["failure"]["code"] == "all_taught"
    assert await slot_rows() == before
