"""The tutor home's "coming up in your plan" prompt (task 6.7, AV-20, AV-22).

A class whose accepted plan has reached a chapter that has no classified yet is
the moment a tutor needs to upload one. This is information with a link, never
a gate: nothing here blocks a lesson, a plan or homework.

Choosing a chapter while setting homework is optional, so a classified without
one is matched to its chapter by what is known: the topics of its questions, or
the lesson it was set at.
"""

from collections import defaultdict
from datetime import date, datetime, timedelta, timezone, tzinfo

from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Assignment,
    AssignmentQuestion,
    AssignmentStatus,
    Chapter,
    Classified,
    Group,
    PlanSlot,
    QuestionTopic,
    Subject,
    TeachingPlan,
    TeachingPlanStatus,
    Topic,
    User,
)
from app.schemas.today import ChapterPrompt

#: How far ahead a chapter that has not started yet is surfaced. A week is long
#: enough to find, scan and upload a classified before the first lesson, and
#: short enough that the home is not a to-do list of the whole term; a
#: chapter four weeks out is not yet something the tutor can act on.
CHAPTER_LOOKAHEAD_DAYS = 7


#: Homework the class has, or will have as soon as its paper is read.
SET = (AssignmentStatus.extracting, AssignmentStatus.published, AssignmentStatus.closed)


async def chapter_prompts(
    db: AsyncSession, user: User, today: date, zone: tzinfo | None = None
) -> list[ChapterPrompt]:
    """One prompt per (class, chapter) that has begun or begins within the
    lookahead, whose last planned lesson is not past, and that has no classified
    in the tutor's organization and no homework set for the class. Soonest first.

    The organization and tutor come from the authenticated user, never from the
    request (PROD-4, SEC-7). Slots are aggregated per (plan, chapter) in SQL and
    the classified check is a correlated EXISTS, and the homework check adds three
    queries whatever the number of classes (PERF-1). `today` is the caller's, in
    the tutor's `zone` and shared with the lesson list, so one response cannot
    straddle two days.
    """
    horizon = today + timedelta(days=CHAPTER_LOOKAHEAD_DAYS)

    first = func.min(PlanSlot.scheduled_date)
    last = func.max(PlanSlot.scheduled_date)
    rows = (
        await db.execute(
            select(
                Group.id,
                Group.name,
                Subject.name,
                Chapter.id,
                Chapter.code,
                Chapter.title,
                first,
                last,
            )
            .select_from(PlanSlot)
            .join(TeachingPlan, TeachingPlan.id == PlanSlot.plan_id)
            .join(Group, Group.id == TeachingPlan.group_id)
            .join(Subject, Subject.id == Group.subject_id)
            .join(Chapter, Chapter.id == PlanSlot.chapter_id)
            .where(
                TeachingPlan.organization_id == user.organization_id,
                Group.tutor_id == user.id,
                Group.deleted_at.is_(None),
                # Nothing reads a draft plan (task 6.4): only the accepted plan
                # is what the tutor has committed to. 6.2's shared helper is the
                # eventual home of this rule.
                TeachingPlan.status == TeachingPlanStatus.accepted,
                # Classifieds are tutor material scoped by organization, never
                # by subject alone (SEC-8): another tenant's upload for the
                # same chapter must not silence this prompt.
                ~exists().where(
                    Classified.organization_id == user.organization_id,
                    Classified.chapter_id == Chapter.id,
                ),
            )
            .group_by(Group.id, Group.name, Subject.name, Chapter.id, Chapter.code, Chapter.title)
            .having(first <= horizon, last >= today)
        )
    ).all()

    prompts = [
        ChapterPrompt(
            group_id=group_id,
            group_name=group_name,
            subject_name=subject_name,
            chapter_id=chapter_id,
            chapter_code=code,
            chapter_title=title,
            starts_on=starts_on,
            ends_on=ends_on,
            # Entered means the first planned lesson is today or earlier.
            started=starts_on <= today,
        )
        for group_id, group_name, subject_name, chapter_id, code, title, starts_on, ends_on in rows
    ]
    covered = await _chapters_with_homework(db, {p.group_id for p in prompts}, today, zone)
    prompts = [p for p in prompts if (p.group_id, p.chapter_id) not in covered]
    prompts.sort(key=_order)
    return prompts


async def _chapters_with_homework(
    db: AsyncSession, group_ids: set[int], today: date, zone: tzinfo | None
) -> set[tuple[int, int]]:
    """(class, chapter) pairs these classes already have homework for. The ids
    are the caller's own classes, already scoped to the tutor (SEC-7)."""
    if not group_ids:
        return set()
    by_topic = await db.execute(
        select(Assignment.group_id, Topic.chapter_id)
        .join(AssignmentQuestion, AssignmentQuestion.assignment_id == Assignment.id)
        .join(QuestionTopic, QuestionTopic.question_id == AssignmentQuestion.id)
        .join(Topic, Topic.id == QuestionTopic.topic_id)
        .where(
            Assignment.group_id.in_(group_ids),
            Assignment.status.in_(SET),
            Topic.chapter_id.is_not(None),
        )
        .distinct()
    )
    covered = {(group_id, chapter_id) for group_id, chapter_id in by_topic}

    # The Homework tab's own rule (`groupByChapter` in the frontend, strict):
    # homework belongs to the last lesson that has happened before its due day.
    # The two must agree, or Today asks for homework the tab shows as set.
    lessons = defaultdict(list)
    for group_id, chapter_id, day in await db.execute(
        select(TeachingPlan.group_id, PlanSlot.chapter_id, PlanSlot.scheduled_date)
        .join(PlanSlot, PlanSlot.plan_id == TeachingPlan.id)
        .where(
            TeachingPlan.group_id.in_(group_ids),
            TeachingPlan.status == TeachingPlanStatus.accepted,
            PlanSlot.cancelled_at.is_(None),
            PlanSlot.scheduled_date <= today,
        )
        .order_by(PlanSlot.scheduled_date.desc(), PlanSlot.sequence.desc())
    ):
        lessons[group_id].append((day, chapter_id))
    for group_id, due_at in await db.execute(
        select(Assignment.group_id, Assignment.due_at).where(
            Assignment.group_id.in_(group_ids),
            Assignment.status.in_(SET),
            Assignment.due_at.is_not(None),
        )
    ):
        due = _day_of(due_at, zone)
        set_at = next((chapter for day, chapter in lessons[group_id] if day < due), None)
        if set_at is not None:
            covered.add((group_id, set_at))
    return covered


def _day_of(instant: datetime, zone: tzinfo | None) -> date:
    # SQLite hands back a stored UTC instant without its zone.
    aware = instant if instant.tzinfo else instant.replace(tzinfo=timezone.utc)
    return aware.astimezone(zone or timezone.utc).date()


def _order(p: ChapterPrompt) -> tuple[date, str, int]:
    return (p.starts_on, p.group_name, p.chapter_id)
