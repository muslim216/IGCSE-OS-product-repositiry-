"""The stored side of a class's past paper plan (T-143), and what accepting a new
teaching plan does to it.

Apart from `past_paper_plan.py` because `teaching_plan.accept_plan` calls in here
and `past_paper_plan.py` calls `teaching_plan`: one module would import itself.
"""

from collections.abc import Iterable, Sequence
from datetime import date

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Group,
    Organization,
    PastPaperPlan,
    PlanBreak,
    PlannedPastPaper,
    TeachingPlan,
)
from app.models.base import utcnow
from app.services.past_paper_schedule import (
    ExamPaper,
    Layout,
    NamedBreak,
    Pattern,
    PlannedPaper,
    lay_out,
)
from app.services.timezones import now_in


async def organization_today(session: AsyncSession, organization_id: int) -> date:
    """The organization's calendar day, not one tutor's: a paper goes out to the
    whole class on one day, whoever is looking."""
    zone = await session.scalar(
        select(Organization.timezone).where(Organization.id == organization_id)
    )
    return now_in(zone).date()


async def stored_plan(session: AsyncSession, group_id: int) -> PastPaperPlan | None:
    """The class's past paper plan with its dates. The caller has already
    authorised the class, so the class id alone scopes it."""
    return await session.scalar(select(PastPaperPlan).where(PastPaperPlan.group_id == group_id))


async def has_past_paper_plan(session: AsyncSession, group_id: int) -> bool:
    found = await session.scalar(select(PastPaperPlan.id).where(PastPaperPlan.group_id == group_id))
    return found is not None


def exam_papers(
    calendar: Iterable[tuple[str, date]], ticked: Iterable[str]
) -> tuple[ExamPaper, ...]:
    """The academic calendar, in its own order, with the tutor's ticks. A plan may
    hold two papers with one name; the plan points at a paper by name, so the
    earlier date stands for both and nothing is planned after the first of them."""
    chosen = set(ticked)
    by_name: dict[str, ExamPaper] = {}
    for name, exam_date in calendar:
        if name not in by_name or exam_date < by_name[name].exam_date:
            by_name[name] = ExamPaper(name, exam_date, name in chosen)
    return tuple(by_name.values())


def named_breaks(breaks: Iterable[PlanBreak]) -> tuple[NamedBreak, ...]:
    return tuple(NamedBreak(b.start_date, b.end_date, b.label) for b in breaks)


def as_planned(items: Iterable[PlannedPastPaper]) -> list[PlannedPaper]:
    return [PlannedPaper(i.pattern_date, i.scheduled_date, i.exam_paper) for i in items]


def write_rows(plan: PastPaperPlan, rows: Sequence[PlannedPaper]) -> None:
    """Make the stored dates match `rows`. A date that is still in the plan keeps
    its row and its id, so a screen or a later pick pointing at it stays right."""
    stored = {i.pattern_date: i for i in plan.items}
    wanted = {r.pattern_date for r in rows}
    for row in rows:
        item = stored.get(row.pattern_date)
        if item is None:
            plan.items.append(
                PlannedPastPaper(
                    pattern_date=row.pattern_date,
                    scheduled_date=row.scheduled_date,
                    exam_paper=row.exam_paper,
                )
            )
        else:
            item.scheduled_date = row.scheduled_date
            item.exam_paper = row.exam_paper
    for pattern_date, item in stored.items():
        if pattern_date not in wanted:
            plan.items.remove(item)


def _change(before: Sequence[PlannedPaper], layout: Layout, papers_gone: list[str]) -> dict | None:
    """What to tell the tutor, in the shape `PastPaperPlan.last_change` documents."""
    old = {r.pattern_date for r in before}
    new = {r.pattern_date for r in layout.rows}
    if old == new and not (layout.undone_moves or papers_gone or layout.over_limit):
        return None
    return {
        "at": utcnow().isoformat(),
        "dates_added": len(new - old),
        "dates_removed": len(old - new),
        "undone_moves": [
            {
                "exam_paper": u.exam_paper,
                "moved_date": u.moved_date.isoformat(),
                "new_date": u.new_date.isoformat() if u.new_date else None,
            }
            for u in layout.undone_moves
        ],
        "papers_gone": papers_gone,
        "capped": layout.over_limit,
    }


async def reconcile_after_accept(
    session: AsyncSession,
    group: Group,
    teaching: TeachingPlan,
    calendar: Sequence[tuple[str, date]],
) -> None:
    """Lay the past papers out again for the exams and breaks of the teaching plan
    just accepted. In the caller's transaction, under its lock on the class's plan
    rows; it does not commit.

    Days the tutor moved stay unless an exam now falls on or before them. It never
    refuses: a past paper plan that no longer fits is cut or emptied and says so in
    `last_change`, because it must not stop a tutor accepting their teaching plan."""
    plan = await stored_plan(session, group.id)
    start = teaching.past_paper_start_date
    if plan is None or start is None:
        return
    breaks = await session.scalars(select(PlanBreak).where(PlanBreak.plan_id == teaching.id))
    names = {name for name, _ in calendar}
    gone = [name for name in plan.exam_papers if name not in names]
    before = as_planned(plan.items)
    layout = lay_out(
        before,
        Pattern(start, tuple(plan.weekdays), plan.every_weeks),
        exam_papers(calendar, plan.exam_papers),
        named_breaks(breaks),
        {},
        await organization_today(session, group.organization_id),
    )
    write_rows(plan, layout.rows)
    if gone:
        # Dropped, so the tab can ask which papers to practise and so the next
        # accept does not report the same ones again.
        plan.exam_papers = [name for name in plan.exam_papers if name in names]
    change = _change(before, layout, gone)
    if change is not None:
        # Kept when this accept changed nothing: the tutor may not have read it yet.
        plan.last_change = change
