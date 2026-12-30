from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field

from app.schemas.teaching_plan import PAPERS_RANGE

#: 0 = Monday .. 6 = Sunday, as everywhere else in the teaching plan.
Weekday = Annotated[int, Field(ge=0, le=6)]

#: As long as `teaching_plan_papers.name` allows.
PaperName = Annotated[str, Field(max_length=80)]


class PastPaperMoveIn(BaseModel):
    """The tutor put the paper of `pattern_date` on `scheduled_date`."""

    pattern_date: date
    scheduled_date: date


class PastPaperPlanIn(BaseModel):
    """The whole setup screen. The preview and the save take the same body. An empty
    `weekdays` or `exam_papers` is refused by the service, in a sentence."""

    start_date: date
    weekdays: list[Weekday] = Field(max_length=7)
    every_weeks: int = Field(ge=1, le=4)
    #: Names from `exam_papers` in `GET`.
    exam_papers: list[PaperName] = Field(max_length=PAPERS_RANGE[1])
    #: Dates moved on this screen since it opened. Days moved and saved earlier are
    #: kept without being sent. Empty it when the start, days or how often change.
    moves: list[PastPaperMoveIn] = Field(default=[], max_length=200)


class PlannedPastPaperUpdate(BaseModel):
    scheduled_date: date


class PastPaperExamOut(BaseModel):
    """One paper of the academic calendar, to tick."""

    name: str
    exam_date: date


class PastPaperStartOptionOut(BaseModel):
    kind: Literal["after_break", "six_weeks_before_revision", "revision_start"]
    start_date: date
    #: The break's own name, for `after_break` only.
    break_label: str | None


class PastPaperSettingsOut(BaseModel):
    weekdays: list[int]
    every_weeks: int
    #: Empty when every paper the tutor ticked has left the academic calendar: ask
    #: which papers to practise.
    exam_papers: list[str]


class PlannedPastPaperOut(BaseModel):
    #: None in a preview for a date that is not saved yet.
    id: int | None
    #: The day the tutor's days and how often gave.
    pattern_date: date
    #: The day it is on.
    scheduled_date: date
    #: The tutor moved this one.
    moved: bool
    exam_paper: str
    #: That paper's exam: the paper must be before it. None when the exam is no
    #: longer in the academic calendar.
    exam_date: date | None
    due_date: date


class UndoneMoveOut(BaseModel):
    """A day the tutor chose that an exam date has since made impossible."""

    exam_paper: str
    moved_date: date
    #: The day it went back to. None: it was taken out of the plan.
    new_date: date | None


class PastPaperPlanChangeOut(BaseModel):
    """What accepting a new teaching plan last did to these dates."""

    at: datetime
    dates_added: int
    dates_removed: int
    undone_moves: list[UndoneMoveOut]
    #: Ticked papers that are no longer in the academic calendar.
    papers_gone: list[str]
    #: The new exam dates gave more past papers than a plan can hold.
    capped: bool


class PastPaperPlanOut(BaseModel):
    #: False: no accepted teaching plan, so no exams to plan toward yet. Everything
    #: else is then empty.
    has_teaching_plan: bool
    #: Today where the class is. A paper dated on or before it is already set.
    today: date
    exam_papers: list[PastPaperExamOut]
    #: None: not chosen yet. Can be set before `settings` is, on a class whose
    #: teaching plan was given a start date before past papers had their own plan.
    start_date: date | None
    #: The last day past papers can start: the first exam.
    latest_start_date: date | None
    start_options: list[PastPaperStartOptionOut]
    #: None: past papers have not been set up.
    settings: PastPaperSettingsOut | None
    #: In date order.
    items: list[PlannedPastPaperOut]
    last_change: PastPaperPlanChangeOut | None


class PastPaperPlanPreviewOut(BaseModel):
    """What saving this body would give. Nothing is stored."""

    items: list[PlannedPastPaperOut]
    #: Days the tutor had moved and saved that go back to the new days.
    moves_dropped: int
    #: Days the tutor had moved that an exam date no longer allows.
    undone_moves: list[UndoneMoveOut]
