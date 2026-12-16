"""Opening a student's attempt at a piece of work.

One function, because this logic existed three times — once in each of the
homework, past-paper and mock routers — and the copies had already drifted
twice. Homework reset `submitted_at` when a student replaced an attempt;
neither past papers nor mocks did, so a re-logged paper sat in the tutor's
review queue ordered by the attempt it had just replaced. The mock copy was
written from the homework one and lost the same line again.

That is the cost of a copied block: each divergence is invisible until someone
compares the three side by side. `API-20`'s discriminator already names which
foreign key each kind uses, so there is nothing kind-specific left here.
"""

from collections.abc import Iterable
from datetime import datetime, timezone
from typing import Protocol

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models import (
    SETTLED_STATUSES,
    AssessableWork,
    Mistake,
    MistakeTopic,
    Submission,
    SubmissionStatus,
)
from app.services.submission_kind import SubmissionKind


class HasFinalMarks(Protocol):
    """A `QuestionMark`, or any row shaped like one (the review page's `MarkRow`)."""

    @property
    def final_marks(self) -> int | None: ...

    @property
    def auto_finalized(self) -> bool: ...

    @property
    def needs_review(self) -> bool: ...


def attempt_is_locked(submission: Submission, marks: Iterable[HasFinalMarks] | None = None) -> bool:
    """Whether a student may no longer replace this attempt.

    The one definition, shared by `open_attempt` (which refuses a replacement)
    and `services/attempt_redo` (which only lets a tutor set a *locked* attempt
    aside), so the two cannot drift: an attempt a student can replace is one a
    tutor has no reason to redo. `marks` defaults to `submission.marks`, which
    must then be loaded; a caller that already holds the rows passes them.
    """
    held = submission.marks if marks is None else marks
    return (
        submission.status in SETTLED_STATUSES
        # The status alone is not the lock. A remark request moves a finalized
        # submission back to `needs_review` so the tutor sees it, and a
        # half-decided auto-marked one waits there too; replacing either would
        # delete marks that already count, and the tutor's mistake revisions
        # with them (`PROD-5`, `PROD-7`). One final mark settles the attempt.
        # Except an AI mark still waiting for the tutor's sign-off (T-095,
        # auto-finalize off): it is a pre-filled draft that has not counted,
        # so the student may still replace their pages while it says "being
        # marked".
        or any(mark.final_marks is not None and not _unsigned_ai_draft(mark) for mark in held)
    )


async def open_attempt(
    session: AsyncSession, kind: SubmissionKind, parent_id: int, student_id: int
) -> tuple[Submission, bool]:
    """Open a student's attempt, or re-open the one they already have.

    Returns `(submission, already_settled)`. Settled means finalized, or
    carrying at least one final mark whatever its status says. The caller
    raises its own `409` when settled rather than this doing it, because the
    wording a student sees differs per kind — homework's reads wrong for a
    past paper they logged themselves.

    A replacement is the whole answer again, never a merge: the previous pages
    and every AI draft against them are deleted, which is what keeps
    `mark_submission` idempotent on a re-run (`BE-6`).
    """
    # The parent is loaded first because its `work_id` is what identifies the
    # attempt — a submission says which piece of work it answers and nothing
    # else (D6).
    parent = await session.get(kind.parent_model, parent_id)
    if parent is None:
        raise ValueError(f"no {kind.name} with id {parent_id}")

    # Locked before the marks are read. A marking job that is writing marks
    # holds this row (`marking._still_the_same_attempt`), so a replacement
    # waits for it and then sees those marks: it deletes them, or refuses if one
    # is final. Read unlocked, it could miss marks still being written and leave
    # them on the new attempt, where they would count against pages nobody
    # marked (`DB-08`). `selectin` loads are separate queries, so nothing joined
    # falls under the lock.
    submission = await session.scalar(
        select(Submission)
        .where(
            Submission.work_id == parent.work_id,
            Submission.student_id == student_id,
        )
        .options(selectinload(Submission.files), selectinload(Submission.marks))
        .with_for_update()
    )
    if submission is not None and attempt_is_locked(submission):
        return submission, True

    if submission is None:
        # The parent row is attached, not just its id. `Submission.work` is
        # eagerly loaded, but eager loading only fills a row read back from the
        # database — a submission built here and handed straight to the caller
        # would have nothing there, and the first reader to ask what kind of
        # work it is would raise `MissingGreenlet` instead of answering.
        work = await session.get(AssessableWork, parent.work_id)
        submission = Submission(student_id=student_id, work=work)
        session.add(submission)
        await session.flush()
        return submission, False

    # The mistakes tagged on those marks go with them. A mistake is an
    # observation about an answer that is about to stop existing, and its
    # foreign key has no cascade — left behind it is an orphan row that
    # `_mistake_points_and_analysed` would still count. Deleted before the
    # marks, because the key points that way.
    mark_ids = [mark.id for mark in submission.marks]
    if mark_ids:
        # The topic links go one step ahead of the mistakes, for the reason
        # above taken one level further out: `mistake_topics.mistake_id` has no
        # cascade either, so a link left behind points at a mistake that no
        # longer exists. 4.4's topic rollups read those rows, and an orphan is a
        # mistake counted against a topic for an answer the student replaced.
        mistake_ids = (
            await session.scalars(select(Mistake.id).where(Mistake.question_mark_id.in_(mark_ids)))
        ).all()
        if mistake_ids:
            await session.execute(
                delete(MistakeTopic).where(MistakeTopic.mistake_id.in_(mistake_ids))
            )
        await session.execute(delete(Mistake).where(Mistake.question_mark_id.in_(mark_ids)))
    for file in list(submission.files):
        await session.delete(file)
    for mark in list(submission.marks):
        await session.delete(mark)
    submission.status = SubmissionStatus.submitted
    submission.ai_error = None
    # Cleared with them: the replacement's pages have not been examined for
    # mistakes, and leaving this set would count its fresh marks as though
    # they had been (PROD-2).
    submission.mistakes_analysed_at = None
    # The review queue orders by this. Keeping the first attempt's timestamp
    # sorts a resubmission as though it never happened.
    submission.submitted_at = datetime.now(timezone.utc)
    await session.flush()
    return submission, False


def _unsigned_ai_draft(mark: HasFinalMarks) -> bool:
    """A confident AI mark pre-filled as final but still waiting for the
    tutor's sign-off (`marking_auto_finalize` off). With the switch on such a
    mark has already counted, so `needs_review` is false and this is false."""
    return bool(mark.auto_finalized and mark.needs_review)
