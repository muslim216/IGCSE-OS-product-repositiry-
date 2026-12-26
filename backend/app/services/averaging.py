"""The averaging grade: the plain mean of a student's marked work in a subject.

Distinct from the *predicted* grade, and deliberately so. The predicted grade
comes from the readiness score — weighted and recency-aware, a claim about where
the student is heading. The averaging grade is backward-looking: what they have
actually been getting. Both map through the same boundaries, and the gap between
them is the story a student and a parent are shown (experience-design.md §3.3).

Only settled work counts (PROD-5): a submission is included once it is finalized
or auto-finalized, never while a mark is still a draft. Past papers contribute
through the same path as homework, because both are Submission + QuestionMark
rows (PROD-9, ADR-0004).
"""

from collections import defaultdict
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    SETTLED_STATUSES,
    AssessableWork,
    AssignmentQuestion,
    MockQuestion,
    PastPaperQuestion,
    QuestionMark,
    Subject,
    Submission,
)


@dataclass(frozen=True)
class MarkRow:
    """Marks on one piece of work: which piece, the marks settled on, and what
    they were out of. The database sums a piece's marked questions into one row
    (`fetch_marked_rows_for`), so a list of 500 students does not bring every
    question back; several rows for one piece add up the same way. final_marks is
    None for a question nobody has marked, and the pure function below leaves it
    out."""

    submission_id: int
    final_marks: int | None
    max_marks: int
    #: When the marks counted, or when the work was handed in if that was never
    #: recorded. Only for putting pieces in order.
    returned_at: datetime | None = None


@dataclass(frozen=True)
class Averaging:
    """score is None when there is nothing to average — never 0, which would be
    a claim that the student scored nothing (PROD-2). marked_piece_count travels
    with the score so a surface can say what the value was computed from
    (PROD-1); it is the number of pieces that actually contributed, not the
    number submitted."""

    score: float | None
    marked_piece_count: int


def _percentages(rows: Sequence[MarkRow]) -> dict[int, float]:
    """One percentage per piece of marked work, by submission id."""
    # submission_id -> [marks earned, marks available] across its marked questions
    totals: dict[int, list[int]] = {}
    for row in rows:
        # An unmarked question is excluded, never counted as a zero — a blank is
        # an absence of evidence, not evidence of failure (PROD-2, UX-19).
        if row.final_marks is None:
            continue
        bucket = totals.setdefault(row.submission_id, [0, 0])
        bucket[0] += row.final_marks
        bucket[1] += row.max_marks
    return {piece: got / mx * 100 for piece, (got, mx) in totals.items() if mx > 0}


def average_marked_work(rows: Sequence[MarkRow]) -> Averaging:
    """Mean of one percentage per piece of marked work.

    Each piece counts once, however many marks it carried: this is "the plain
    mean of marked work" (§3.3), so a 60-mark past paper does not drown out six
    short homeworks. Aggregating every question into one marks-over-total ratio
    was the alternative, and it answers a different question — how the student
    did across all marks — which is not what the surfaces claim.

    Pure: rows in, values out, no session (BE-4, CODE-3).
    """
    percentages = _percentages(rows).values()
    if not percentages:
        return Averaging(score=None, marked_piece_count=0)
    return Averaging(
        score=round(sum(percentages) / len(percentages), 1),
        marked_piece_count=len(percentages),
    )


def recent_percentages(rows: Sequence[MarkRow], count: int) -> list[float]:
    """The last `count` pieces' percentages, oldest first. The same pieces and
    the same percentages the average is made of, so a bar and the average beside
    it cannot disagree. Every row must carry `returned_at`."""
    percentages = _percentages(rows)
    pieces = sorted(
        (row for row in rows if row.submission_id in percentages),
        key=lambda row: (row.returned_at, row.submission_id),
    )
    return [round(percentages[row.submission_id], 1) for row in pieces[-count:]]


async def fetch_marked_rows_for(
    db: AsyncSession, pairs: Collection[tuple[int, int]]
) -> dict[tuple[int, int], list[MarkRow]]:
    """Settled marked work for exactly these (student, subject) pairs, one row per
    piece, in one query however many pairs. A pair with none is not a key.

    `AssessableWork` carries the subject and the organization for every kind of
    work, so homework, past papers and mocks are read together (`API-20`). Each
    kind keeps its questions in a table of its own, and a mark names a question
    in exactly one of them, so all three are joined and the one that matched says
    what the question was out of. A kind missing there would not raise: its
    pieces would drop out of a number a student and their parent are shown as
    "what they have actually been getting" (`PROD-1`).

    Work counts only in the organization its subject belongs to (`SEC-7`). Exact
    pairs, never every student with every subject: a student's other subject may
    be somebody else's class (`SEC-8`).
    """
    if not pairs:
        return {}
    students_of: dict[int, set[int]] = defaultdict(set)
    for student_id, subject_id in pairs:
        students_of[subject_id].add(student_id)
    max_marks = func.coalesce(
        AssignmentQuestion.max_marks, PastPaperQuestion.max_marks, MockQuestion.max_marks
    )
    rows = await db.execute(
        select(
            Submission.student_id,
            AssessableWork.subject_id,
            Submission.id,
            func.sum(QuestionMark.final_marks),
            func.sum(max_marks),
            func.coalesce(Submission.finalized_at, Submission.submitted_at),
        )
        .join(QuestionMark, QuestionMark.submission_id == Submission.id)
        .join(AssessableWork, AssessableWork.id == Submission.work_id)
        .join(Subject, Subject.id == AssessableWork.subject_id)
        .outerjoin(AssignmentQuestion, AssignmentQuestion.id == QuestionMark.question_id)
        .outerjoin(PastPaperQuestion, PastPaperQuestion.id == QuestionMark.past_paper_question_id)
        .outerjoin(MockQuestion, MockQuestion.id == QuestionMark.mock_question_id)
        .where(
            # Already implied by the pairs below. Said plainly so the index on
            # `submissions.student_id` can be used, which an OR over two tables
            # does not allow.
            Submission.student_id.in_({student_id for student_id, _ in pairs}),
            or_(
                *(
                    and_(AssessableWork.subject_id == subject_id, Submission.student_id.in_(ids))
                    for subject_id, ids in students_of.items()
                )
            ),
            AssessableWork.organization_id == Subject.organization_id,
            Submission.status.in_(SETTLED_STATUSES),
            QuestionMark.final_marks.is_not(None),
            # A mark whose question is gone is out of nothing, so it is no part
            # of a percentage.
            max_marks.is_not(None),
        )
        .group_by(
            Submission.id,
            Submission.student_id,
            AssessableWork.subject_id,
            Submission.finalized_at,
            Submission.submitted_at,
        )
        # The mean adds floating-point numbers, so their order is part of the
        # answer: the same for one student as for five hundred.
        .order_by(Submission.id)
    )
    found: dict[tuple[int, int], list[MarkRow]] = defaultdict(list)
    for student_id, subject_id, *piece in rows:
        found[(student_id, subject_id)].append(MarkRow(*piece))
    return dict(found)


async def fetch_marked_rows(db: AsyncSession, student_id: int, subject_id: int) -> list[MarkRow]:
    """One student in one subject, through the query the Students list uses, so
    that list and the student's own page cannot disagree."""
    pair = (student_id, subject_id)
    return (await fetch_marked_rows_for(db, [pair])).get(pair, [])


async def subject_averaging(db: AsyncSession, student_id: int, subject_id: int) -> Averaging:
    """The averaging value for one student in one subject. Mapping it to a grade
    is the caller's job, because which boundary list applies depends on which
    engine answered (see readiness_summary and readiness_summary_v2)."""
    return average_marked_work(await fetch_marked_rows(db, student_id, subject_id))
