from datetime import datetime
from typing import Literal

from pydantic import BaseModel


class TutorHomeworkRow(BaseModel):
    """One piece of homework in the cross-class Homework list. The three counts
    are plain tallies of rows, nothing derived: no score, no readiness."""

    id: int
    title: str
    status: str
    due_at: datetime | None
    created_at: datetime
    group_id: int
    group_name: str
    subject_name: str
    enrolled_count: int
    submitted_count: int
    marked_count: int


#: `redo`: a tutor asked for it again and nothing new has arrived. `marking`:
#: Avora is on it. `to_check`: it waits for the tutor, a failed marking included.
LastHomeworkState = Literal["not_handed_in", "redo", "marking", "to_check", "returned"]


class LastHomework(BaseModel):
    """Where a student is with the newest homework of a class. The marks are over
    the questions that were marked, both null unless the work is returned, and
    null then too if no question was (`PROD-2`)."""

    state: LastHomeworkState
    due_at: datetime | None
    awarded: int | None
    available: int | None


class TutorStudentClass(BaseModel):
    """A student in one class. The average and the recent marks are percentages
    over all their returned work in the class's subject, as on the student's own
    page. Null and empty when there is none, never 0 (`PROD-2`)."""

    group_id: int
    group_name: str
    subject_id: int
    subject_name: str
    #: Null when the class has set them none.
    last_homework: LastHomework | None
    average: float | None
    #: At most five, oldest first.
    recent: list[float]


class TutorStudentRow(BaseModel):
    """A child waiting to be deleted keeps their name, classes and date; the rest
    is blank until an undo."""

    id: int
    name: str
    classes: list[TutorStudentClass]
    #: Null when it is not this organization's to say: the student belongs to
    #: another one, or is waiting to be deleted.
    parent: Literal["linked", "invited", "none"] | None
    #: When this child's data will be deleted, while a request to delete it can
    #: still be undone. Null for everyone else.
    erasure_scheduled_for: datetime | None


class TutorHomeworkList(BaseModel):
    """`truncated` is true only when the server left rows out; `limit` is the cap
    it applied, so the page can name it without mirroring the number."""

    items: list[TutorHomeworkRow]
    truncated: bool
    limit: int


class TutorStudentList(BaseModel):
    items: list[TutorStudentRow]
    truncated: bool
    limit: int
