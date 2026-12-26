"""When a class's past papers fall (T-143): dates in, dates out.

Pure: frozen dataclasses in, values out, no session and no clock (`BE-4`,
`CODE-3`). `today` is always passed in, in the organization's zone. The setup
screen's preview calls the server, so this is the only copy of the rules.

A row's `pattern_date` is the day the tutor's days and "how often" gave. It is
the row's identity and its place in the turns; `scheduled_date` is the day the
paper is actually on. The tutor moved it exactly when the two differ.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Literal

from app.services.plan_scheduler import DAYS_IN_WEEK, DateRange, available_lesson_dates

#: Most past papers one class's plan may hold, the ones already past included.
MAX_PLANNED = 200

#: No real plan runs this long. Without it a mistyped exam year would walk every
#: day to it on the event loop (`BE-13`); past it, the plan is over the limit.
HORIZON_DAYS = 5 * 366

#: Handed out on a Monday, due on the Sunday.
DAYS_TO_DO_A_PAPER = 6

WEEKS_BEFORE_REVISION = 6

StartOptionKind = Literal["after_break", "six_weeks_before_revision", "revision_start"]


class MoveRefused(ValueError):
    """A date the tutor picked for a paper that it cannot be on. Says why."""


@dataclass(frozen=True)
class ExamPaper:
    """One paper of the academic calendar. Always passed in the calendar's order."""

    name: str
    exam_date: date
    ticked: bool = True


@dataclass(frozen=True)
class NamedBreak(DateRange):
    label: str = ""


@dataclass(frozen=True)
class Pattern:
    start: date
    weekdays: tuple[int, ...]  # 0 = Monday .. 6 = Sunday, sorted, no repeats
    every_weeks: int


@dataclass(frozen=True)
class PlannedPaper:
    pattern_date: date
    scheduled_date: date
    exam_paper: str

    @property
    def moved(self) -> bool:
        return self.scheduled_date != self.pattern_date


@dataclass(frozen=True)
class UndoneMove:
    """A day the tutor chose that the paper can no longer be on."""

    exam_paper: str
    moved_date: date
    new_date: date | None  # None: its own day does not fit either, so it is gone


@dataclass(frozen=True)
class Layout:
    rows: tuple[PlannedPaper, ...]  # by pattern_date
    moves_dropped: int  # days the tutor had moved, lost to a new pattern
    undone_moves: tuple[UndoneMove, ...]  # days the tutor had moved, lost to an exam date
    over_limit: bool  # `rows` was cut to `MAX_PLANNED`


@dataclass(frozen=True)
class StartOption:
    kind: StartOptionKind
    start_date: date
    break_label: str | None = None


def day_text(day: date) -> str:
    return f"{day.day} {day:%B}"


def _monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def pattern_dates(
    start: date,
    end: date,
    weekdays: tuple[int, ...],
    every: int,
    breaks: Sequence[DateRange] = (),
    *,
    not_before: date | None = None,
) -> list[date]:
    """The chosen weekdays in `[start, end)`, every `every` weeks, outside breaks.
    Weeks are counted from the Monday of `start`, even when `not_before` skips the
    first of them, so saving later does not shift "every 2 weeks"."""
    first = max(start, not_before) if not_before is not None else start
    week_one = _monday(start)
    return [
        day
        for day in available_lesson_dates(first, end, weekdays, tuple(breaks))
        if (_monday(day) - week_one).days // DAYS_IN_WEEK % every == 0
    ]


def next_paper(papers: Sequence[ExamPaper], after: str | None, day: date) -> str | None:
    """The ticked paper whose turn follows `after`'s in the calendar's order,
    skipping any whose exam is on or before `day`. None when all of them are done."""
    turn = next((i + 1 for i, p in enumerate(papers) if p.name == after), 0)
    for paper in (*papers[turn:], *papers[:turn]):
        if paper.ticked and paper.exam_date > day:
            return paper.name
    return None


def due_date(scheduled: date, exam_date: date | None) -> date:
    """Six days later, but no later than the day before that paper's exam. Never
    before `scheduled`: an exam can be brought forward past a paper already out."""
    due = scheduled + timedelta(days=DAYS_TO_DO_A_PAPER)
    if exam_date is None:
        return due
    return max(scheduled, min(due, exam_date - timedelta(days=1)))


def check_move(
    row: PlannedPaper,
    target: date,
    exam_date: date | None,
    start: date,
    today: date,
    *,
    in_pattern: bool,
) -> None:
    """Raises `MoveRefused` unless `row` can be on `target`. `in_pattern` is whether
    the row's own day is still one the plan gives. A day in a break is allowed: the
    tutor chose it."""
    if target < today:
        raise MoveRefused("Pick today or a later day.")
    if target < start:
        raise MoveRefused(f"Past papers start on {day_text(start)}. Pick that day or later.")
    if exam_date is not None and target >= exam_date:
        raise MoveRefused(f"{row.exam_paper} is on {day_text(exam_date)}. Pick a day before it.")
    # A paper whose exam has left the calendar has no exam to stop at, and a
    # mistyped year would be stored as it is.
    if target > today + timedelta(days=HORIZON_DAYS):
        raise MoveRefused("That is too far away. Check the year.")
    # An unmoved row off the pattern would vanish at the next save without a word.
    if target == row.pattern_date and not in_pattern:
        raise MoveRefused("That day is not in the plan any more. Pick another day.")


def _window(pattern: Pattern, papers: Sequence[ExamPaper], today: date) -> tuple[date, bool]:
    """The day the pattern stops before, and whether that cut it short."""
    first = max(pattern.start, today)
    last_exam = max((p.exam_date for p in papers if p.ticked), default=first)
    if (last_exam - first).days > HORIZON_DAYS:
        return first + timedelta(days=HORIZON_DAYS), True
    return last_exam, False


def lay_out(
    existing: Sequence[PlannedPaper],
    pattern: Pattern,
    papers: Sequence[ExamPaper],
    breaks: Sequence[DateRange],
    moves: Mapping[date, date],
    today: date,
    *,
    saved_pattern: Pattern | None = None,
) -> Layout:
    """The whole plan: what `existing` becomes under this pattern and these papers.

    - A row dated today or earlier is the record. Only the tutor's own move changes
      it, and its pattern date is never used twice.
    - A day the tutor moved stays, with its paper, unless `saved_pattern` says the
      start, days or how often changed (then every moved day is laid out again), or
      its exam is now on or before it (then it goes back to its own day, or goes).
    - Everything else is dealt afresh, in pattern order, so the same input always
      gives the same plan and saving twice changes nothing.

    `moves` maps a pattern date to the day the tutor picked now. Raises `MoveRefused`.
    """
    records = {r.pattern_date: r for r in existing if r.scheduled_date <= today}
    ahead = [r for r in existing if r.scheduled_date > today]
    repatterned = saved_pattern is not None and saved_pattern != pattern
    held = {} if repatterned else {r.pattern_date: r for r in ahead if r.moved}
    dropped = sum(r.moved and r.pattern_date not in moves for r in ahead) if repatterned else 0

    end, cut = _window(pattern, papers, today)
    fresh = set(
        pattern_dates(
            pattern.start, end, pattern.weekdays, pattern.every_weeks, breaks, not_before=today
        )
    )
    turns = sorted(records.keys() | held.keys() | fresh)
    if not moves.keys() <= set(turns):
        raise MoveRefused("The dates have changed since you moved one. Check them and try again.")

    exams = {p.name: p for p in papers}
    rows: list[PlannedPaper] = []
    undone: list[UndoneMove] = []
    previous: str | None = None
    for day in turns:
        row = records.get(day)
        if row is None:
            row, lost = _deal(day, held.get(day), papers, exams, previous, day in fresh)
            if lost is not None:
                undone.append(lost)
            if row is None:
                continue
        row = _moved(row, moves.get(day), exams, pattern.start, today, in_pattern=day in fresh)
        rows.append(row)
        previous = row.exam_paper

    over = cut or len(rows) > MAX_PLANNED
    return Layout(_first(rows, records), dropped, tuple(undone), over)


def _moved(
    row: PlannedPaper,
    target: date | None,
    exams: Mapping[str, ExamPaper],
    start: date,
    today: date,
    *,
    in_pattern: bool,
) -> PlannedPaper:
    """`row` on the day the tutor picked now, if they did. The saved day sent again
    is not a new move, so it is not checked as one."""
    if target is None or target == row.scheduled_date:
        return row
    exam = exams.get(row.exam_paper)
    check_move(row, target, exam.exam_date if exam else None, start, today, in_pattern=in_pattern)
    return PlannedPaper(row.pattern_date, target, row.exam_paper)


def _deal(
    day: date,
    held: PlannedPaper | None,
    papers: Sequence[ExamPaper],
    exams: Mapping[str, ExamPaper],
    previous: str | None,
    in_pattern: bool,
) -> tuple[PlannedPaper | None, UndoneMove | None]:
    """One turn that has not gone out: the day the tutor moved it to if that still
    works, else its own day with whichever paper is next."""
    lost = None
    if held is not None:
        own = exams.get(held.exam_paper)
        if own is None or not own.ticked:
            paper = next_paper(papers, previous, held.scheduled_date)
        else:
            paper = own.name if own.exam_date > held.scheduled_date else None
        if paper is not None:
            return PlannedPaper(day, held.scheduled_date, paper), None
        lost = UndoneMove(held.exam_paper, held.scheduled_date, day if in_pattern else None)
    paper = next_paper(papers, previous, day) if in_pattern else None
    return (PlannedPaper(day, day, paper) if paper is not None else None), lost


def _first(rows: Sequence[PlannedPaper], records: Mapping[date, PlannedPaper]) -> tuple:
    """At most `MAX_PLANNED` rows, never giving up one that already went out."""
    room = MAX_PLANNED - len(records)
    kept = []
    for row in rows:
        if row.pattern_date not in records:
            if room <= 0:
                continue
            room -= 1
        kept.append(row)
    return tuple(kept)


def start_options(
    breaks: Sequence[NamedBreak], revision_start: date | None, latest: date, today: date
) -> list[StartOption]:
    """The starts worth offering, earliest first. One that is past, after `latest`
    (the first exam) or has no date behind it is left out (`PROD-2`)."""
    options: list[StartOption] = []
    upcoming = min((b for b in breaks if b.end >= today), key=lambda b: b.start, default=None)
    if upcoming is not None:
        day = _monday(upcoming.end) + timedelta(days=DAYS_IN_WEEK)
        while any(b.start <= day <= b.end for b in breaks):
            day += timedelta(days=DAYS_IN_WEEK)
        options.append(StartOption("after_break", day, upcoming.label))
    if revision_start is not None:
        six_before = revision_start - timedelta(weeks=WEEKS_BEFORE_REVISION)
        options.append(StartOption("six_weeks_before_revision", six_before))
        options.append(StartOption("revision_start", revision_start))
    return sorted(
        (o for o in options if today <= o.start_date <= latest), key=lambda o: o.start_date
    )
