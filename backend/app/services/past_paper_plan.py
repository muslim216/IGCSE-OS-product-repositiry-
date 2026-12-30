"""A class's past paper plan: read it, preview it, save it, move one date (T-143).

The preview and the save run the same code (`_work_out`), so what the tutor was
shown is what is stored. Every write takes the class's plan rows first
(`lock_group_plans`), the same lock accepting a teaching plan takes: the exams,
breaks and start date these dates come from live there.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Group, GroupMember, PastPaperPlan, PlannedPastPaper, TeachingPlan
from app.schemas.past_paper_plan import (
    PastPaperExamOut,
    PastPaperPlanChangeOut,
    PastPaperPlanIn,
    PastPaperPlanOut,
    PastPaperPlanPreviewOut,
    PastPaperSettingsOut,
    PastPaperStartOptionOut,
    PlannedPastPaperOut,
    UndoneMoveOut,
)
from app.services import past_paper_phase
from app.services.past_paper_rows import (
    as_planned,
    exam_papers,
    named_breaks,
    organization_today,
    stored_plan,
    write_rows,
)
from app.services.past_paper_schedule import (
    ExamPaper,
    Layout,
    MoveRefused,
    NamedBreak,
    Pattern,
    PlannedPaper,
    check_move,
    day_text,
    due_date,
    lay_out,
    pattern_dates,
    start_options,
)
from app.services.readiness_factors import ClassPastPaperPlan, past_paper_phase_started
from app.services.readiness_v2_ai import enqueue_readiness_v2_debounced
from app.services.teaching_plan import (
    PlanInputError,
    PlanStateError,
    accepted_plan_for_group,
    draft_plan_for_group,
    lock_group_plans,
    plan_papers,
)

TOO_MANY = "That is too many past papers for one plan. Pick fewer days or a later start."


class PlannedPaperNotFound(LookupError):
    """No such date in this class's plan. The router turns it into a 404 (`API-7`)."""


@dataclass(frozen=True)
class _Class:
    """What a class's past papers are worked out from."""

    teaching: TeachingPlan
    draft: TeachingPlan | None
    plan: PastPaperPlan | None
    calendar: tuple[ExamPaper, ...]
    breaks: tuple[NamedBreak, ...]
    today: date

    @property
    def latest_start(self) -> date:
        """The first exam. The start date is written on a waiting draft too, and
        neither row can hold a start after its own first exam."""
        rows = [self.teaching] if self.draft is None else [self.teaching, self.draft]
        return min(row.exam_date for row in rows)


async def _load(session: AsyncSession, group: Group) -> _Class | None:
    """None when the class has no accepted teaching plan."""
    teaching = await accepted_plan_for_group(session, group.id)
    if teaching is None:
        return None
    plan = await stored_plan(session, group.id)
    return _Class(
        teaching=teaching,
        draft=await draft_plan_for_group(session, group.id),
        plan=plan,
        calendar=exam_papers(
            ((p.name, p.exam_date) for p in plan_papers(teaching)),
            plan.exam_papers if plan is not None else (),
        ),
        breaks=named_breaks(teaching.breaks),
        today=await organization_today(session, group.organization_id),
    )


async def _load_or_refuse(session: AsyncSession, group: Group) -> _Class:
    found = await _load(session, group)
    if found is None:
        raise PlanStateError("Add your exam papers first.")
    return found


def _items(
    rows: Iterable[PlannedPaper],
    calendar: Iterable[ExamPaper],
    ids: dict[date, int],
) -> list[PlannedPastPaperOut]:
    exams = {p.name: p.exam_date for p in calendar}
    return [
        PlannedPastPaperOut(
            id=ids.get(row.pattern_date),
            pattern_date=row.pattern_date,
            scheduled_date=row.scheduled_date,
            moved=row.moved,
            exam_paper=row.exam_paper,
            exam_date=exams.get(row.exam_paper),
            due_date=due_date(row.scheduled_date, exams.get(row.exam_paper)),
        )
        for row in sorted(rows, key=lambda r: (r.scheduled_date, r.pattern_date))
    ]


def _ids(plan: PastPaperPlan | None) -> dict[date, int]:
    return {i.pattern_date: i.id for i in plan.items} if plan is not None else {}


async def view(session: AsyncSession, group: Group) -> PastPaperPlanOut:
    found = await _load(session, group)
    if found is None:
        return PastPaperPlanOut(
            has_teaching_plan=False,
            today=await organization_today(session, group.organization_id),
            exam_papers=[],
            start_date=None,
            latest_start_date=None,
            start_options=[],
            settings=None,
            items=[],
            last_change=None,
        )
    plan = found.plan
    options = start_options(
        found.breaks, found.teaching.revision_start_date, found.latest_start, found.today
    )
    return PastPaperPlanOut(
        has_teaching_plan=True,
        today=found.today,
        exam_papers=[PastPaperExamOut(name=p.name, exam_date=p.exam_date) for p in found.calendar],
        start_date=found.teaching.past_paper_start_date,
        latest_start_date=found.latest_start,
        start_options=[
            PastPaperStartOptionOut(kind=o.kind, start_date=o.start_date, break_label=o.break_label)
            for o in options
        ],
        settings=PastPaperSettingsOut(
            weekdays=plan.weekdays, every_weeks=plan.every_weeks, exam_papers=plan.exam_papers
        )
        if plan is not None
        else None,
        items=_items(as_planned(plan.items), found.calendar, _ids(plan))
        if plan is not None
        else [],
        last_change=PastPaperPlanChangeOut.model_validate(plan.last_change)
        if plan is not None and plan.last_change
        else None,
    )


def _check_settings(found: _Class, body: PastPaperPlanIn) -> None:
    if not body.weekdays:
        raise PlanInputError("Pick at least one day.")
    if not body.exam_papers:
        raise PlanInputError("Tick at least one exam paper.")
    names = {p.name for p in found.calendar}
    for name in body.exam_papers:
        if name not in names:
            raise PlanInputError(f"{name} is not in your academic calendar.")
    latest = found.latest_start
    if body.start_date > latest:
        live = latest == found.teaching.exam_date
        exam = "Your first exam is on" if live else "Your new plan has its first exam on"
        raise PlanInputError(f"{exam} {day_text(latest)}. Pick a start on or before that day.")


def _work_out(found: _Class, body: PastPaperPlanIn) -> tuple[Layout, Pattern]:
    """The plan this body asks for. The one place it is worked out: the preview
    shows the result and the save stores it."""
    _check_settings(found, body)
    pattern = Pattern(body.start_date, tuple(sorted(set(body.weekdays))), body.every_weeks)
    plan, start = found.plan, found.teaching.past_paper_start_date
    saved = (
        Pattern(start, tuple(plan.weekdays), plan.every_weeks)
        if plan is not None and start is not None
        else None
    )
    ticked = set(body.exam_papers)
    try:
        layout = lay_out(
            as_planned(plan.items) if plan is not None else [],
            pattern,
            [ExamPaper(p.name, p.exam_date, p.name in ticked) for p in found.calendar],
            found.breaks,
            {m.pattern_date: m.scheduled_date for m in body.moves},
            found.today,
            saved_pattern=saved,
        )
    except MoveRefused as exc:
        raise PlanInputError(str(exc)) from exc
    if layout.over_limit:
        raise PlanInputError(TOO_MANY)
    if not layout.rows:
        # Saved, it would look set up while practising nothing.
        raise PlanInputError(
            "No past papers fit before the exams. Pick an earlier start, more days or "
            "another paper."
        )
    return layout, pattern


async def preview(
    session: AsyncSession, group: Group, body: PastPaperPlanIn
) -> PastPaperPlanPreviewOut:
    found = await _load_or_refuse(session, group)
    layout, _ = _work_out(found, body)
    return PastPaperPlanPreviewOut(
        items=_items(layout.rows, found.calendar, _ids(found.plan)),
        moves_dropped=layout.moves_dropped,
        undone_moves=[
            UndoneMoveOut(exam_paper=u.exam_paper, moved_date=u.moved_date, new_date=u.new_date)
            for u in layout.undone_moves
        ],
    )


async def save(session: AsyncSession, group: Group, body: PastPaperPlanIn) -> None:
    await lock_group_plans(session, group.id)
    found = await _load_or_refuse(session, group)
    layout, pattern = _work_out(found, body)
    plan = found.plan
    if plan is None:
        plan = PastPaperPlan(organization_id=group.organization_id, group_id=group.id, items=[])
        session.add(plan)
    plan.weekdays = list(pattern.weekdays)
    plan.every_weeks = pattern.every_weeks
    ticked = set(body.exam_papers)
    plan.exam_papers = [p.name for p in found.calendar if p.name in ticked]
    # The tutor has just seen and saved the dates, so there is nothing left to tell.
    plan.last_change = None
    write_rows(plan, layout.rows)
    before = found.teaching.past_paper_start_date
    # On the draft as well, or accepting it would bring the old start back. Not
    # `mark_draft_stale`: the lessons in it do not depend on this date.
    for row in (found.teaching, found.draft):
        if row is not None:
            row.past_paper_start_date = pattern.start
    await _recompute_if_gate_moved(session, group, before, pattern.start)
    await session.commit()


async def _recompute_if_gate_moved(
    session: AsyncSession, group: Group, before: date | None, after: date
) -> None:
    """Queue readiness only when this start opens or closes the past-paper gate
    today (AV-31). A start still ahead is `sweep_past_paper_phase`'s to catch."""
    # The gate's own day, not the class's: the run queued here reads the same one.
    today = past_paper_phase.utc_today()
    was, now = (
        past_paper_phase_started([ClassPastPaperPlan(start)], today) for start in (before, after)
    )
    if was == now:
        return
    student_ids = await session.scalars(
        select(GroupMember.student_id).where(GroupMember.group_id == group.id)
    )
    for student_id in student_ids.all():
        await enqueue_readiness_v2_debounced(session, student_id, group.subject_id)


async def move(session: AsyncSession, group: Group, item_id: int, target: date) -> None:
    """Put one paper on another day. No other row changes, so nothing is laid out."""
    await lock_group_plans(session, group.id)
    item = await session.scalar(
        select(PlannedPastPaper)
        .join(PastPaperPlan, PastPaperPlan.id == PlannedPastPaper.plan_id)
        .where(PlannedPastPaper.id == item_id, PastPaperPlan.group_id == group.id)
    )
    if item is None:
        raise PlannedPaperNotFound(item_id)
    if target == item.scheduled_date:
        return
    found = await _load_or_refuse(session, group)
    plan, start = found.plan, found.teaching.past_paper_start_date
    if plan is None or start is None:
        raise PlanStateError("Choose when past papers start first.")
    exam_date = next((p.exam_date for p in found.calendar if p.name == item.exam_paper), None)
    own_day = item.pattern_date
    (row,) = as_planned([item])
    in_pattern = own_day in pattern_dates(
        start,
        own_day + timedelta(days=1),
        tuple(plan.weekdays),
        plan.every_weeks,
        found.breaks,
        not_before=own_day,
    )
    try:
        check_move(row, target, exam_date, start, found.today, in_pattern=in_pattern)
    except MoveRefused as exc:
        raise PlanInputError(str(exc)) from exc
    item.scheduled_date = target
    await session.commit()
