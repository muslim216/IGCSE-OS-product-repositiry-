import contextlib
import logging
from collections.abc import AsyncIterator
from datetime import datetime, timezone
from typing import Annotated, Any

from fastapi import APIRouter, File, Form, HTTPException, Query, Response, UploadFile, status
from sqlalchemy import func, or_, select
from sqlalchemy.exc import DBAPIError, IntegrityError, OperationalError
from sqlalchemy.orm import selectinload

from app.api.deps import (
    CurrentUser,
    DbSession,
    StudentUser,
    TutorUser,
    assert_tutor,
    form_typed_answer,
)
from app.api.file_responses import FILE_RESPONSES, proxied_file
from app.models import (
    SETTLED_STATUSES,
    AssessableWork,
    Assignment,
    AssignmentQuestion,
    AssignmentStatus,
    Group,
    GroupMember,
    MarkOverrideAudit,
    Mistake,
    MistakeCategory,
    Mock,
    PastPaper,
    QuestionMark,
    RemarkRequest,
    RemarkRequestStatus,
    Submission,
    SubmissionFile,
    SubmissionStatus,
    User,
    UserRole,
)
from app.schemas.attempt_redo import AttemptRedoOut
from app.schemas.homework import (
    MAX_TYPED_ANSWER,
    MarkHistoryEntry,
    MarkRow,
    MarkUpdate,
    MistakeRevisionIn,
    MistakeRow,
    RemarkRequestCreate,
    RemarkRequestOut,
    ReviewQueueItem,
    StudentAssignment,
    StudentMarkRow,
    StudentSubmissionView,
    SubmissionDetail,
    SubmissionFileOut,
    SubmissionSummary,
    TypedAnswerOut,
)
from app.services import storage
from app.services.attempt_redo import (
    TRY_AGAIN,
    AttemptGone,
    RedoRefused,
    redo_attempt,
    redo_refusal,
    redo_summary,
)
from app.services.attempts import open_attempt
from app.services.groups import review_queue_predicate
from app.services.hand_in_gate import class_deleted as _class_deleted
from app.services.hand_in_gate import homework_open_to
from app.services.injection_scan import scan_typed_answer
from app.services.marking import (
    MarkingRetryNotFound,
    MarkingRetryRefused,
    can_retry_marking,
    queue_marking,
    record_marks_as_evidence,
    retry_marking,
)
from app.services.mistake_revision import RevisionRejected, revise_mistake
from app.services.readiness_v2_ai import enqueue_readiness_v2_debounced
from app.services.submission_kind import HOMEWORK, MOCK, PAST_PAPER, kind_of
from app.services.work import parent_of
from app.services.work_version import MarkState, work_version

logger = logging.getLogger(__name__)

router = APIRouter(tags=["submissions"])

# What a student is told about a submission's state. Lifecycle only: they never
# see the AI's drafts or its uncertainty, so `needs_review` — which is a queue
# position for the tutor, not a fact about the work — reads as "being marked"
# like every other in-flight state.
#
# Module level because two endpoints now map it. It was inline in _student_view
# while that was the only reader; the student home reads the whole list at once
# and cannot afford _student_view's per-assignment queries, so it derives the
# same values in bulk — from this one table rather than a second copy of it.
PUBLIC_STATUS: dict[SubmissionStatus, str] = {
    SubmissionStatus.submitted: "submitted",
    SubmissionStatus.marking: "being_marked",
    SubmissionStatus.ai_marked: "being_marked",
    SubmissionStatus.ai_failed: "being_marked",
    SubmissionStatus.needs_review: "being_marked",
    SubmissionStatus.auto_finalized: "marked",
    SubmissionStatus.finalized: "marked",
}


#: `SubmissionDetail.version` as the tutor's page was given it. Optional in the
#: signature so a page loaded before this existed gets a sentence it can show
#: rather than a validation error.
OpenedVersion = Annotated[
    str | None, Query(description="`version` from the submission these marks were decided on.")
]

WORK_CHANGED = "This work has changed since you opened it. Check it again before you return it."
PAGE_OUT_OF_DATE = "This page is out of date. Reload it, then check the marks."
WORK_BUSY = "This work is being changed by something else right now. Try again in a moment."


async def _tutor_owns(db, user: User, submission: Submission) -> bool:
    """Whether this tutor may act on a submission.

    Ownership means something different for each kind — a past paper belongs to
    the organization, a mock to the tutor who set it, homework to whoever
    teaches the class — so there is a branch, and this is the one place it
    lives. Which branch comes from the parent row, so it can never disagree
    with the parent the check then reads.
    """
    if user.role == UserRole.admin:
        # Wider reach inside their organization, not across organizations
        # (`SEC-7`). The parent row carries the organization for every kind, so
        # the admin arm needs no branch of its own.
        return bool(submission.work.organization_id == user.organization_id)
    if user.role != UserRole.tutor:
        return False
    # The kind and the parent both come off `work_id`, so an authorization
    # check can never be answered about a different piece of work than the one
    # dispatch picked.
    kind = kind_of(submission)
    parent = await parent_of(db, submission)
    if parent is None:
        return False
    if kind is PAST_PAPER:
        # Past papers belong to the organization, not to one tutor's group.
        return bool(parent.organization_id == user.organization_id)
    if kind is MOCK:
        # A mock belongs to the tutor who set it, like an assignment — but
        # without a group in between, since a mock can be extracted before it is
        # set to anyone (Mock.group_id is nullable).
        return bool(parent.tutor_id == user.id)
    group = await db.get(Group, parent.group_id)
    return group is not None and group.tutor_id == user.id


async def _tutor_submission(db, user: User, submission_id: int) -> Submission:
    assert_tutor(user)
    submission = await db.get(Submission, submission_id, options=[selectinload(Submission.files)])
    if submission is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Submission not found")
    if not await _tutor_owns(db, user, submission):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Submission not found")
    return submission


async def _held_and_reread(db, submission_id: int) -> Submission:
    """The submission, locked until this request ends and read again.

    The same single row a new hand-in and the marking job lock
    (`attempts.open_attempt`, `marking._still_the_same_attempt`), so one of them
    waits for the other. `populate_existing`: the ownership check has already
    loaded this row, and a lock is worth nothing if what we then read is that
    earlier copy.
    """
    submission = await db.get(
        Submission,
        submission_id,
        options=[selectinload(Submission.files)],
        with_for_update=True,
        populate_existing=True,
    )
    if submission is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Submission not found")
    return submission


async def _work_as_opened(
    db, user: User, submission_id: int, version: str | None
) -> tuple[Submission, list[MarkRow]]:
    """The submission, held, and its marks, if they are still what the tutor was
    looking at when they decided. Whose it is comes first, so that a `409` is
    only ever said to someone who may see the work (`API-7`), and nothing is
    written before the last check has passed."""
    await _tutor_submission(db, user, submission_id)
    submission = await _held_and_reread(db, submission_id)
    # Its own check, not part of the version: returning work changes no mark.
    if submission.status == SubmissionStatus.finalized:
        raise HTTPException(status.HTTP_409_CONFLICT, "This submission is already finalized")
    marks, current = await _mark_rows(db, submission, await parent_of(db, submission))
    if version is None:
        raise HTTPException(status.HTTP_409_CONFLICT, PAGE_OUT_OF_DATE)
    if version != current:
        raise HTTPException(status.HTTP_409_CONFLICT, WORK_CHANGED)
    return submission, marks


@router.post(
    "/assignments/{assignment_id}/submissions",
    response_model=StudentSubmissionView,
    status_code=status.HTTP_201_CREATED,
)
async def submit_work(
    assignment_id: int,
    db: DbSession,
    user: StudentUser,
    files: Annotated[list[UploadFile] | None, File()] = None,
    # No `max_length=`: it validates the **raw** value, so a full-length answer
    # with a trailing newline would be a 422 for text that stores fine.
    # `form_typed_answer` trims first and then bounds. The cap is stated in the
    # description so the contract still tells a client what it is, even though
    # it is no longer a machine-readable constraint (cubic).
    typed_answer: Annotated[
        str | None,
        Form(
            description=(
                f"The student's answers as text. At most {MAX_TYPED_ANSWER} characters "
                "after leading and trailing whitespace is trimmed."
            )
        ),
    ] = None,
) -> StudentSubmissionView:
    assignment = await db.get(Assignment, assignment_id)
    # Published, the class not deleted, the student still in it — the gate a
    # tutor's redo shares (`services/hand_in_gate`), so it cannot delete an
    # attempt this route would then refuse to replace.
    if assignment is None or not await homework_open_to(db, assignment, user.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assignment not found")
    # Either channel, or both: a student may type most of an answer and
    # photograph the working (AV-73). Neither is not a submission.
    storage.check_file_count(files)
    typed = form_typed_answer(typed_answer)
    if not files and typed is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Add your answers — upload a photo or type them in",
        )

    async with storage.discarded_unless_kept(db) as saved:
        # Written before `open_attempt` takes the attempt's row lock, as mocks do,
        # so the lock covers only the check-and-insert and not a phone's upload.
        # Every way out before the commit deletes them (`discarded_unless_kept`).
        for upload in files or []:
            saved.append(
                await storage.save_upload(
                    upload, organization_id=user.organization_id, student_id=user.id
                )
            )
        submission, settled = await open_attempt(db, HOMEWORK, assignment_id, user.id)
        if settled:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "This homework has marks that are already final, so it can't be replaced",
            )

        # Replaced, never merged with what a previous attempt typed — the same rule
        # the files above follow. A resubmission is the whole answer again.
        submission.typed_answer = typed
        # The deterministic scan (AV-93), run here rather than in the handler: it is
        # a pure function over text that is already in hand, and running it at the
        # point of submission means the verdict is stored before anything is queued,
        # so a marking run cannot start against an unscanned answer.
        submission.typed_flag_reason = scan_typed_answer(typed).reason

        for position, (path, name, mime) in enumerate(saved):
            db.add(
                SubmissionFile(
                    submission_id=submission.id, position=position, path=path, name=name, mime=mime
                )
            )
        await queue_marking(db, submission.id)
    await db.commit()
    return await _student_view(db, assignment, submission)


async def _student_view(
    db, assignment: Assignment, submission: Submission | None
) -> StudentSubmissionView:
    total_max = (
        await db.scalar(
            select(func.coalesce(func.sum(AssignmentQuestion.max_marks), 0)).where(
                AssignmentQuestion.assignment_id == assignment.id
            )
        )
    ) or 0
    if submission is None:
        return StudentSubmissionView(
            submission_id=None,
            status="not_submitted",
            submitted_at=None,
            finalized_at=None,
            total=None,
            total_max=total_max,
            marks=[],
        )
    marks: list[StudentMarkRow] = []
    total: int | None = None
    if submission.status in SETTLED_STATUSES:
        rows = (
            await db.execute(
                select(QuestionMark, AssignmentQuestion)
                .join(AssignmentQuestion, AssignmentQuestion.id == QuestionMark.question_id)
                .where(QuestionMark.submission_id == submission.id)
                .order_by(AssignmentQuestion.position)
            )
        ).all()
        remark_status = dict(
            (
                await db.execute(
                    select(RemarkRequest.question_mark_id, RemarkRequest.status).where(
                        RemarkRequest.question_mark_id.in_([m.id for m, _ in rows] or [0])
                    )
                )
            ).all()
        )
        marks = [
            StudentMarkRow(
                question_id=q.id,
                number=q.number,
                text_summary=q.text_summary,
                max_marks=q.max_marks,
                final_marks=m.final_marks,
                final_feedback=m.final_feedback,
                remark_status=(remark_status[m.id].value if m.id in remark_status else None),
            )
            for m, q in rows
        ]
        total = sum(m.final_marks or 0 for m, _ in rows)
    return StudentSubmissionView(
        submission_id=submission.id,
        status=PUBLIC_STATUS[submission.status],
        submitted_at=submission.submitted_at,
        finalized_at=submission.finalized_at,
        total=total,
        total_max=total_max,
        marks=marks,
    )


@router.get("/me/assignments", response_model=list[StudentAssignment])
async def my_assignments(db: DbSession, user: StudentUser) -> list[StudentAssignment]:
    rows = (
        await db.execute(
            select(Assignment, Group)
            .join(Group, Group.id == Assignment.group_id)
            .join(GroupMember, GroupMember.group_id == Group.id)
            .where(
                GroupMember.student_id == user.id,
                Assignment.status.in_([AssignmentStatus.published, AssignmentStatus.closed]),
                # A deleted class's homework stays only where this student already
                # handed something in: their marks and remark rights are theirs.
                or_(
                    Group.deleted_at.is_(None),
                    select(Submission.id)
                    .where(
                        Submission.work_id == Assignment.work_id,
                        Submission.student_id == user.id,
                    )
                    .exists(),
                ),
            )
            .options(selectinload(Group.subject))
            .order_by(Assignment.due_at.is_(None), Assignment.due_at)
        )
    ).all()
    # Three grouped reads, not four per assignment.
    #
    # This list is the student's home surface — every learner opens it daily, and
    # it is the one place where the per-row cost is multiplied by a number that
    # grows all year. It used to call _student_view() per assignment, which is
    # four more round trips each: question totals, the submission, its marks, and
    # its remark requests. That helper is still exactly right for one assignment
    # (it returns the per-question detail this list has no use for); it is simply
    # the wrong shape for a list, so the list stops using it (PERF-1).
    assignment_ids = [a.id for a, _ in rows]
    stats = {
        aid: (count, total)
        for aid, count, total in (
            await db.execute(
                select(
                    AssignmentQuestion.assignment_id,
                    func.count(AssignmentQuestion.id),
                    func.coalesce(func.sum(AssignmentQuestion.max_marks), 0),
                )
                .where(AssignmentQuestion.assignment_id.in_(assignment_ids))
                .group_by(AssignmentQuestion.assignment_id)
            )
        ).all()
    }
    # Submissions are found by the parent they answer, not by an assignment
    # key they no longer carry (D6), so the rows have to be mapped back.
    by_work = {a.work_id: a.id for a, _ in rows}
    submissions = {
        by_work[s.work_id]: s
        for s in (
            await db.scalars(
                select(Submission).where(
                    Submission.work_id.in_(by_work),
                    Submission.student_id == user.id,
                )
            )
        ).all()
    }
    # Only settled submissions have a total to show; asking for the rest would
    # return sums over draft marks the student must never see.
    settled_ids = [s.id for s in submissions.values() if s.status in SETTLED_STATUSES]
    totals = dict(
        (
            await db.execute(
                select(
                    QuestionMark.submission_id,
                    func.coalesce(func.sum(QuestionMark.final_marks), 0),
                )
                .where(QuestionMark.submission_id.in_(settled_ids))
                .group_by(QuestionMark.submission_id)
            )
        ).all()
    )
    best_in_class = await _best_settled_totals(db, assignment_ids)

    out: list[StudentAssignment] = []
    for assignment, group in rows:
        question_count, total_marks = stats.get(assignment.id, (0, 0))
        submission = submissions.get(assignment.id)
        my_total = (
            totals.get(submission.id, 0)
            if submission is not None and submission.status in SETTLED_STATUSES
            else None
        )
        best, marked_count = best_in_class.get(assignment.id, (None, 0))
        out.append(
            StudentAssignment(
                id=assignment.id,
                title=assignment.title,
                instructions=assignment.instructions,
                due_at=assignment.due_at,
                subject_name=group.subject.name,
                group_name=group.name,
                question_count=question_count,
                total_marks=total_marks,
                submission_status=(
                    PUBLIC_STATUS[submission.status] if submission else "not_submitted"
                ),
                # Whether the assignment still accepts a submission. This list
                # includes closed assignments so their marks stay in the
                # student's history, but a closed piece is not something to
                # "start" — the submit endpoint rejects it — and the home must
                # not offer a Start link on work that cannot be started (Qodo).
                is_open=assignment.status == AssignmentStatus.published,
                my_total=my_total,
                # When the mark landed, which is what lets the student's home say
                # "marked this week" rather than listing every piece ever marked.
                # None for anything not yet settled — never a placeholder date.
                finalized_at=submission.finalized_at if submission is not None else None,
                # The one sanctioned form of peer comparison on a student
                # surface: an achievement event, told only to the student it
                # happened to (experience-design §5.1). Never a standing, never
                # broadcast, and false rather than true when they are the only
                # marked submission — "highest" among one person tells them
                # nothing about themselves and something about everyone else.
                highest_in_class=(
                    my_total is not None
                    and marked_count > 1
                    and best is not None
                    and my_total >= best
                ),
            )
        )
    return out


async def _best_settled_totals(db, assignment_ids: list[int]) -> dict[int, tuple[int | None, int]]:
    """Per assignment: the best settled total anyone scored, and how many settled
    submissions there were.

    Two values from one query because the count is what stops a class of one
    from being told they came top. Nothing here reaches a response — only the
    reader's own boolean does — so no classmate's mark leaves the server.
    """
    if not assignment_ids:
        return {}
    # The assignment comes from the join now rather than off the submission,
    # which no longer names one (D6).
    per_submission = (
        select(
            Assignment.id.label("assignment_id"),
            func.coalesce(func.sum(QuestionMark.final_marks), 0).label("total"),
        )
        .join(Submission, Submission.work_id == Assignment.work_id)
        .join(QuestionMark, QuestionMark.submission_id == Submission.id)
        .where(
            Assignment.id.in_(assignment_ids),
            Submission.status.in_(SETTLED_STATUSES),
        )
        .group_by(Submission.id, Assignment.id)
        .subquery()
    )
    return {
        aid: (best, count)
        for aid, best, count in (
            await db.execute(
                select(
                    per_submission.c.assignment_id,
                    func.max(per_submission.c.total),
                    func.count(),
                ).group_by(per_submission.c.assignment_id)
            )
        ).all()
    }


@router.get("/assignments/{assignment_id}/my-submission", response_model=StudentSubmissionView)
async def my_submission(
    assignment_id: int, db: DbSession, user: StudentUser
) -> StudentSubmissionView:
    assignment = await db.get(Assignment, assignment_id)
    if assignment is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assignment not found")
    member = await db.scalar(
        select(GroupMember).where(
            GroupMember.group_id == assignment.group_id, GroupMember.student_id == user.id
        )
    )
    if member is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assignment not found")
    submission = await db.scalar(
        select(Submission).where(
            Submission.work_id == assignment.work_id, Submission.student_id == user.id
        )
    )
    if submission is None and await _class_deleted(db, assignment.group_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assignment not found")
    return await _student_view(db, assignment, submission)


@router.get("/assignments/{assignment_id}/submissions", response_model=list[SubmissionSummary])
async def list_submissions(
    assignment_id: int, db: DbSession, user: TutorUser
) -> list[SubmissionSummary]:
    assignment = await db.get(Assignment, assignment_id)
    if assignment is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assignment not found")
    group = await db.get(Group, assignment.group_id)
    # The organization binds first, admins included (`SEC-7`). The class's own
    # submissions page goes with the class; marking continues from the review queue.
    if (
        group.organization_id != user.organization_id
        or (group.tutor_id != user.id and user.role != UserRole.admin)
        or group.deleted_at is not None
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assignment not found")
    total_max = (
        await db.scalar(
            select(func.coalesce(func.sum(AssignmentQuestion.max_marks), 0)).where(
                AssignmentQuestion.assignment_id == assignment.id
            )
        )
    ) or 0
    rows = (
        await db.execute(
            select(Submission, User)
            .join(User, User.id == Submission.student_id)
            .where(Submission.work_id == assignment.work_id)
            .order_by(User.name)
        )
    ).all()
    # One grouped query for every settled hand-in's total, not one per row: the
    # tutor's page polls this while marking runs (audit CAP-12).
    sums = await db.execute(
        select(QuestionMark.submission_id, func.sum(QuestionMark.final_marks))
        .join(Submission, Submission.id == QuestionMark.submission_id)
        .where(
            Submission.work_id == assignment.work_id,
            Submission.status.in_(SETTLED_STATUSES),
        )
        .group_by(QuestionMark.submission_id)
    )
    totals: dict[int, int | None] = dict(sums.tuples().all())
    out = []
    for submission, student in rows:
        total_final = None
        if submission.status in SETTLED_STATUSES:
            total_final = totals.get(submission.id) or 0
        out.append(
            SubmissionSummary(
                id=submission.id,
                student_id=student.id,
                student_name=student.name,
                status=submission.status.value,
                submitted_at=submission.submitted_at,
                total_final=total_final,
                total_max=total_max,
            )
        )
    return out


async def _open_remarks(db, submission_id: int) -> dict[int, tuple[int, str | None]]:
    """question_mark_id -> (request id, the student's stated reason), for requests
    still open."""
    rows = (
        await db.execute(
            select(RemarkRequest.question_mark_id, RemarkRequest.id, RemarkRequest.reason)
            .join(QuestionMark, QuestionMark.id == RemarkRequest.question_mark_id)
            .where(
                QuestionMark.submission_id == submission_id,
                RemarkRequest.status == RemarkRequestStatus.open,
            )
        )
    ).all()
    return {mark_id: (request_id, reason) for mark_id, request_id, reason in rows}


async def _bare_question_count(db, kind, parent: Any) -> int:
    """Questions on this piece of work with no row in this kind's topic table.

    Derived at read time from the link rows (`PROD-14`) — never stored, so
    re-extracting or re-linking topics is reflected immediately with nothing
    to keep in sync. One query against `kind.topic_model`, never a three-way
    branch on the arm (`API-20`).
    """
    question = kind.question_model
    topic = kind.topic_model
    scope = getattr(question, kind.parent_fk) == parent.id
    result = await db.execute(
        select(func.count())
        .select_from(question)
        .outerjoin(topic, topic.question_id == question.id)
        .where(scope, topic.question_id.is_(None))
    )
    return result.scalar_one()


async def _mistakes_by_mark(db, submission_id: int) -> dict[int, list[MistakeRow]]:
    """This submission's mistake tags, grouped by the question mark each hangs
    off.

    One query with the category joined, not `m.category.name` per row: that is
    a lazy load inside an async request, which is the blocking call `BE-13`
    and `PERF-1` forbid — the same reason `_mistake_points_and_analysed` reads
    the name through a join.

    **A list per mark, not one tag.** The tagging prompt tells the model that a
    question can show more than one kind of mistake and to "list every category
    that genuinely applies, not just the first" (`prompts.py`), and nothing
    downstream collapses them: `_mistake_points_and_analysed` counts every row
    it finds. Keying one tag per mark would show the tutor the last one and
    hide the rest — evidence that counts against the student in readiness and
    that they could neither see nor revise (`PROD-1`, `AV-38`).
    """
    rows = (
        await db.execute(
            select(Mistake, MistakeCategory.name)
            .join(MistakeCategory, MistakeCategory.id == Mistake.category_id)
            .join(QuestionMark, QuestionMark.id == Mistake.question_mark_id)
            .where(QuestionMark.submission_id == submission_id)
            .order_by(Mistake.id)
        )
    ).all()
    grouped: dict[int, list[MistakeRow]] = {}
    for m, name in rows:
        grouped.setdefault(m.question_mark_id, []).append(
            MistakeRow(
                id=m.id,
                category_id=m.category_id,
                category_name=name,
                severity=m.severity,
                source=m.source.value,
                note=m.note,
            )
        )
    return grouped


def _version(
    submission: Submission,
    marks: list[tuple[int, QuestionMark]],
    open_remarks: dict[int, tuple[int, str | None]],
) -> str:
    """The version of the work these (question id, mark) pairs are about to show."""
    return work_version(
        submission.id,
        submission.submitted_at,
        [
            MarkState(
                question_id=question_id,
                ai_marks=m.ai_marks,
                ai_feedback=m.ai_feedback,
                final_marks=m.final_marks,
                final_feedback=m.final_feedback,
                open_remark_id=open_remarks[m.id][0] if m.id in open_remarks else None,
            )
            for question_id, m in marks
        ],
    )


async def _mark_rows(db, submission: Submission, parent: Any) -> tuple[list[MarkRow], str]:
    """One row per question, whatever kind of work it is — the review UI is the
    same for homework, a past paper and a mock — and the version of the work
    those rows show. Both from one read, so the version can never name marks the
    caller was not given.

    The parent is passed in rather than loaded here: every caller has already
    loaded it, to decide whether this tutor may see the submission at all.
    """
    open_remarks = await _open_remarks(db, submission.id)
    mistakes = await _mistakes_by_mark(db, submission.id)
    kind = kind_of(submission)
    question = kind.question_model
    link = getattr(QuestionMark, kind.mark_fk)
    # `parent_fk` still names the question table's column; the submission side
    # of it went with the three old keys (D6), so the value comes off the
    # parent row this submission answers.
    scope = getattr(question, kind.parent_fk) == parent.id
    rows = (
        await db.execute(
            select(question, QuestionMark)
            .outerjoin(
                QuestionMark,
                (link == question.id) & (QuestionMark.submission_id == submission.id),
            )
            .where(scope)
            .order_by(question.position)
        )
    ).all()
    version = _version(submission, [(q.id, m) for q, m in rows if m is not None], open_remarks)
    return [
        MarkRow(
            question_id=q.id,
            number=q.number,
            text_summary=q.text_summary,
            max_marks=q.max_marks,
            has_mark_scheme=q.has_mark_scheme,
            ai_transcription=m.ai_transcription if m else None,
            ai_marks=m.ai_marks if m else None,
            ai_feedback=m.ai_feedback if m else None,
            ai_confidence=m.ai_confidence.value if m and m.ai_confidence else None,
            final_marks=m.final_marks if m else None,
            final_feedback=m.final_feedback if m else None,
            overridden=m.overridden if m else False,
            scheme_conflict=m.scheme_conflict if m else None,
            needs_review=m.needs_review if m else False,
            auto_finalized=m.auto_finalized if m else False,
            remark_requested=m.id in open_remarks if m else False,
            remark_reason=open_remarks[m.id][1] if m and m.id in open_remarks else None,
            mistakes=mistakes.get(m.id, []) if m else [],
        )
        for q, m in rows
    ], version


@router.get("/submissions/review-queue", response_model=list[ReviewQueueItem])
async def review_queue(db: DbSession, user: TutorUser) -> list[ReviewQueueItem]:
    """Everything waiting on this tutor: submissions with at least one question
    the AI was unsure about, or with a student's remark request open. This is
    the whole of the tutor's marking workload — confidently marked work never
    appears here."""
    # Still left-joined three ways, because the queue shows each kind's own
    # title and due date. Whose work it is no longer comes from these joins
    # though — the parent row carries that, and the join to it is inner because
    # every submission has one (D4). A mock with no mark scheme never
    # auto-finalizes (`AI-11`), so every one of them arrives here.
    #
    # The three joins go through `work_id` rather than each kind's own key, so
    # the title on a row and the organization that let the tutor see it come
    # from the same piece of work. Joining on the old keys let those be two
    # different rows if a submission's key and its parent ever disagreed:
    # authorized as one organization's work, displayed as another's. Each
    # child's `work_id` is unique, so this still matches at most one.
    rows = (
        await db.execute(
            select(Submission, Assignment, PastPaper, Mock, User)
            .join(AssessableWork, AssessableWork.id == Submission.work_id)
            .outerjoin(Assignment, Assignment.work_id == Submission.work_id)
            .outerjoin(PastPaper, PastPaper.work_id == Submission.work_id)
            .outerjoin(Mock, Mock.work_id == Submission.work_id)
            .join(User, User.id == Submission.student_id)
            # Shared with the home's headline count, which links here — see
            # services/groups.review_queue_predicate.
            .where(*review_queue_predicate(user.organization_id))
            .order_by(Submission.submitted_at.desc())
        )
    ).all()
    # Two grouped counts for the whole queue, not two queries per row: a class
    # mock lands 25-60 rows here at once (audit DB-04). Keyed by the same
    # predicate as a subquery rather than a list of ids, so a long queue cannot
    # run into the driver's limit on bound parameters.
    ids = (
        select(Submission.id)
        .join(AssessableWork, AssessableWork.id == Submission.work_id)
        .where(*review_queue_predicate(user.organization_id))
    )
    unsure_by_id: dict[int, int] = dict(
        (
            await db.execute(
                select(QuestionMark.submission_id, func.count(QuestionMark.id))
                .where(QuestionMark.submission_id.in_(ids), QuestionMark.needs_review.is_(True))
                .group_by(QuestionMark.submission_id)
            )
        )
        .tuples()
        .all()
    )
    remarks_by_id: dict[int, int] = dict(
        (
            await db.execute(
                select(QuestionMark.submission_id, func.count(RemarkRequest.id))
                .join(QuestionMark, QuestionMark.id == RemarkRequest.question_mark_id)
                .where(
                    QuestionMark.submission_id.in_(ids),
                    RemarkRequest.status == RemarkRequestStatus.open,
                )
                .group_by(QuestionMark.submission_id)
            )
        )
        .tuples()
        .all()
    )
    out: list[ReviewQueueItem] = []
    for submission, assignment, past_paper, mock, student in rows:
        unsure = unsure_by_id.get(submission.id, 0)
        remarks = remarks_by_id.get(submission.id, 0)
        out.append(
            ReviewQueueItem(
                submission_id=submission.id,
                assignment_id=assignment.id if assignment else None,
                past_paper_id=past_paper.id if past_paper else None,
                mock_id=mock.id if mock else None,
                assignment_title=(
                    assignment.title
                    if assignment
                    else mock.title
                    if mock
                    else past_paper.display_title
                ),
                student_id=student.id,
                student_name=student.name,
                submitted_at=submission.submitted_at,
                unsure_count=unsure,
                remark_request_count=remarks,
            )
        )
    return out


@router.get("/submissions/{submission_id}", response_model=SubmissionDetail)
async def submission_detail(
    submission_id: int, db: DbSession, user: CurrentUser
) -> SubmissionDetail:
    return await _detail(db, user, await _tutor_submission(db, user, submission_id))


async def _detail(db, user: User, submission: Submission) -> SubmissionDetail:
    """The review page's view of a submission this tutor may see."""
    student = await db.get(User, submission.student_id)
    # One parent load for both the title and the id. The response still names
    # the kind-specific id the frontend routes on, so the contract is unchanged
    # by D6 — only where the id is read from.
    kind = kind_of(submission)
    parent = await parent_of(db, submission)
    if kind is PAST_PAPER:
        title = parent.display_title
    elif kind is MOCK:
        title = parent.title
    else:
        title = parent.title
    mark_rows, version = await _mark_rows(db, submission, parent)
    return SubmissionDetail(
        id=submission.id,
        assignment_id=parent.id if kind is HOMEWORK else None,
        past_paper_id=parent.id if kind is PAST_PAPER else None,
        mock_id=parent.id if kind is MOCK else None,
        assignment_title=title,
        student_id=student.id,
        student_name=student.name,
        status=submission.status.value,
        ai_error=submission.ai_error,
        submitted_at=submission.submitted_at,
        version=version,
        measured_minutes=submission.measured_minutes,
        # Only a mock has a time to be late for, and only one that was
        # actually timed. The column is NOT NULL and defaults false for every
        # kind, so without this a homework submission — or a mock handed in
        # without ever being opened through the API — would report "on time"
        # about a sitting nothing measured.
        submitted_late=(
            submission.submitted_late if submission.measured_minutes is not None else None
        ),
        files=[SubmissionFileOut.model_validate(f) for f in submission.files],
        typed_answer=(
            TypedAnswerOut(text=submission.typed_answer, flag_reason=submission.typed_flag_reason)
            if submission.typed_answer
            else None
        ),
        subject_id=submission.work.subject_id,
        marks=mark_rows,
        bare_question_count=await _bare_question_count(db, kind, parent),
        mistakes_analysed=submission.mistakes_analysed_at is not None,
        # The same rule the redo endpoint raises from, over the mark rows just
        # read — so the button cannot offer what the endpoint would refuse.
        can_redo=await redo_refusal(db, submission, user, mark_rows, parent) is None,
        can_retry=await can_retry_marking(db, submission, user),
    )


@router.get(
    "/submissions/{submission_id}/files/{file_id}",
    response_class=Response,
    responses=FILE_RESPONSES,
)
async def submission_file(
    submission_id: int, file_id: int, db: DbSession, user: CurrentUser
) -> Response:
    submission = await db.get(Submission, submission_id, options=[selectinload(Submission.files)])
    if submission is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    if user.id != submission.student_id and not await _tutor_owns(db, user, submission):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    file = next((f for f in submission.files if f.id == file_id), None)
    if file is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    # Proxied, not signed: the ownership check above must run on every view
    # (threat review F3). See app/api/file_responses.py.
    return await proxied_file(file.path, mime=file.mime, filename=file.name)


@router.put("/submissions/{submission_id}/marks", response_model=SubmissionDetail)
async def save_marks(
    submission_id: int,
    body: list[MarkUpdate],
    db: DbSession,
    user: CurrentUser,
    version: OpenedVersion = None,
) -> SubmissionDetail:
    """Set or change marks as the tutor. Works on an auto-finalized submission
    too — the tutor keeps override authority over any mark at any time — and
    every change to an already-set mark is written to the append-only audit.

    `409`, with a sentence for the tutor and nothing written, unless `version` is
    still the version of the work: marks go on the work the tutor opened. The
    answer carries the next version, for the finalize that follows."""
    async with _clash_is_a_sentence(db, submission_id):
        submission, _ = await _work_as_opened(db, user, submission_id, version)
        await _write_marks(db, submission, body, user)
        await _refresh_review_state(db, submission)
        # Built while the work is still held. Read after the commit, it could
        # carry marks that arrived in between, under a version that says the
        # tutor has seen them.
        saved = await _detail(db, user, submission)
        await db.commit()
    return saved


async def _write_marks(db, submission: Submission, body: list[MarkUpdate], user: User) -> None:
    open_remarks = {
        r.question_mark_id: r
        for r in (
            await db.scalars(
                select(RemarkRequest)
                .join(QuestionMark, QuestionMark.id == RemarkRequest.question_mark_id)
                .where(
                    QuestionMark.submission_id == submission.id,
                    RemarkRequest.status == RemarkRequestStatus.open,
                )
            )
        ).all()
    }
    # Homework, past papers and mocks keep their questions in three different
    # tables; the tutor's review screen is the same for all of them. Which
    # table, and which row in it, both come off the parent — so the filter is
    # derived rather than branched on.
    kind = kind_of(submission)
    parent = await parent_of(db, submission)
    question_query = select(kind.question_model).where(
        getattr(kind.question_model, kind.parent_fk) == parent.id
    )
    questions = {q.id: q for q in (await db.scalars(question_query)).all()}
    existing = {
        getattr(m, kind.mark_fk): m
        for m in (
            await db.scalars(
                select(QuestionMark).where(QuestionMark.submission_id == submission.id)
            )
        ).all()
    }
    for update in body:
        question = questions.get(update.question_id)
        if question is None:
            continue
        mark = existing.get(update.question_id)
        if mark is None:
            mark = QuestionMark(submission_id=submission.id)
            setattr(mark, kind.mark_fk, question.id)
            db.add(mark)
            await db.flush()
            existing[question.id] = mark
        if update.final_marks is not None and update.final_marks > question.max_marks:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                f"Q{question.number}: marks cannot exceed {question.max_marks}",
            )
        _rule_on(db, mark, update, open_remarks.get(mark.id), user)
    await db.flush()


def _rule_on(
    db, mark: QuestionMark, update: MarkUpdate, remark: RemarkRequest | None, user: User
) -> None:
    """The tutor's decision on one question, and the record of it."""
    previous = mark.final_marks
    if previous is not None and previous != update.final_marks:
        # Changing a mark that already counted — record who, when, and
        # what it was. Append-only; nothing edits or deletes these.
        db.add(
            MarkOverrideAudit(
                question_mark_id=mark.id,
                old_marks=previous,
                new_marks=update.final_marks,
                changed_by_id=user.id,
                reason="remark_request" if remark is not None else None,
            )
        )
    mark.final_marks = update.final_marks
    mark.final_feedback = update.final_feedback
    mark.overridden = mark.ai_marks is not None and update.final_marks != mark.ai_marks
    if update.final_marks is not None:
        # A tutor has now ruled on it, so it leaves the review queue —
        # whether they changed the number or confirmed the AI's.
        mark.needs_review = False
        mark.auto_finalized = False
    if remark is not None:
        remark.status = RemarkRequestStatus.resolved
        remark.resolved_at = datetime.now(timezone.utc)


@router.patch(
    "/submissions/{submission_id}/mistakes/{mistake_id}",
    response_model=SubmissionDetail,
)
async def revise_submission_mistake(
    submission_id: int,
    mistake_id: int,
    body: MistakeRevisionIn,
    db: DbSession,
    user: TutorUser,
) -> SubmissionDetail:
    """Change the category or severity of a mistake the tagging job proposed
    (`AV-38`, task 4.3).

    **Unlike `save_marks`, this works on a finalized submission**, and that is
    deliberate rather than an oversight. A mark is a number a student is owed
    and finalizing settles it; a mistake tag is the tutor's own note about a
    pattern, it is never shown as part of the result, and `AV-38` says the
    tutor may revise one but is never prompted to — a window that closes on
    finalize would be a prompt, just an implicit one.

    Every change writes an append-only audit row (`PROD-7`, `AI-12`); see
    `services/mistake_revision.py`.
    """
    submission = await _tutor_submission(db, user, submission_id)
    try:
        changed = await revise_mistake(
            db,
            submission,
            mistake_id=mistake_id,
            category_id=body.category_id,
            severity=body.severity,
            tutor=user,
        )
    except RevisionRejected as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    if changed:
        # Severity feeds the Mistake Analysis factor and the category is what
        # the factor groups by, so a revision that never reached readiness
        # would leave the score describing the AI's opinion after the tutor
        # had corrected it — silently, and until the student's next piece of
        # work happened to be marked. Debounced, the same call
        # `record_marks_as_evidence` makes, so a tutor working down a page of
        # questions queues one recompute rather than one each (`AV-37`).
        await enqueue_readiness_v2_debounced(db, submission.student_id, submission.work.subject_id)
    await db.commit()
    # The whole submission back, exactly as `save_marks` does, so a caller
    # that wants the revised tag has it without a second request. The review
    # page does not use it — it invalidates its own query instead, because
    # holding the mutation open across that refetch is what keeps both its
    # selects disabled over stale data. Returning it anyway costs nothing and
    # keeps the two write endpoints on this router answering alike.
    return await submission_detail(submission_id, db, user)


async def _subject_id(db, submission: Submission) -> int:
    """The subject a submission's evidence belongs to.

    One attribute now. This used to branch three ways and, for homework, walk
    the assignment to its class to find the subject there — three round trips
    and three chances to add a fourth kind in only two of them. The parent row
    carries the subject for every kind (`SEC-8` scopes student-visible material
    by organization *and* subject, so it had to).
    """
    return submission.work.subject_id


async def _refresh_review_state(db, submission: Submission) -> None:
    """Move a submission out of the review queue once nothing on it is still
    waiting for a tutor. A submission that had already settled stays settled."""
    if submission.status not in (SubmissionStatus.needs_review, *SETTLED_STATUSES):
        return
    outstanding = await db.scalar(
        select(QuestionMark.id)
        .outerjoin(
            RemarkRequest,
            (RemarkRequest.question_mark_id == QuestionMark.id)
            & (RemarkRequest.status == RemarkRequestStatus.open),
        )
        .where(
            QuestionMark.submission_id == submission.id,
            (QuestionMark.needs_review.is_(True)) | (RemarkRequest.id.is_not(None)),
        )
        .limit(1)
    )
    if outstanding is not None:
        submission.status = SubmissionStatus.needs_review
    elif submission.status == SubmissionStatus.needs_review:
        # Everything is decided but no tutor has pressed finalize yet; leave it
        # for them to sign off rather than settling it behind their back.
        submission.status = SubmissionStatus.ai_marked


@router.post("/submissions/{submission_id}/finalize", response_model=SubmissionDetail)
async def finalize_submission(
    submission_id: int, db: DbSession, user: CurrentUser, version: OpenedVersion = None
) -> SubmissionDetail:
    """Sign off a submission. Only the questions the AI wasn't sure about (and
    any open remark requests) need the tutor's attention — confidently
    auto-marked questions already carry a final mark. `409` unless `version` is
    still the version of the work, as for `save_marks`."""
    async with _clash_is_a_sentence(db, submission_id):
        submission, marks = await _work_as_opened(db, user, submission_id, version)
        await _sign_off(db, submission, marks, user)
        await db.commit()
    return await submission_detail(submission_id, db, user)


async def _sign_off(db, submission: Submission, marks: list[MarkRow], user: User) -> None:
    if not marks:
        # A paper the AI could not read has no questions, so nothing below would
        # be missing: the student would be told it is marked, and could no
        # longer hand it in again.
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "This work has no questions to mark yet, so there is nothing to return",
        )
    missing = [m.number for m in marks if m.final_marks is None]
    if missing:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"Set final marks for every question first (missing: {', '.join(missing)})",
        )
    unresolved = [m.number for m in marks if m.remark_requested]
    if unresolved:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Resolve the open remark requests first (Q" + ", Q".join(unresolved) + ")",
        )
    submission.status = SubmissionStatus.finalized
    submission.finalized_at = datetime.now(timezone.utc)
    submission.finalized_by_id = user.id
    for row in await db.scalars(
        select(QuestionMark).where(QuestionMark.submission_id == submission.id)
    ):
        if row.needs_review and row.auto_finalized:
            # A pre-filled AI mark the tutor has now signed off (T-095): it is
            # the tutor's mark, as `save_marks` would record it, so the
            # "stood without a tutor" count and the AI-agreement figure read it
            # as checked rather than automatic.
            row.auto_finalized = False
        row.needs_review = False
    await db.flush()

    # Finalized marks become readiness evidence; recompute in the background.
    await record_marks_as_evidence(db, submission, await _subject_id(db, submission))


@router.get(
    "/submissions/{submission_id}/marks/{question_id}/history",
    response_model=list[MarkHistoryEntry],
)
async def mark_history(
    submission_id: int, question_id: int, db: DbSession, user: CurrentUser
) -> list[MarkHistoryEntry]:
    """Every tutor change to this mark, oldest first."""
    submission = await _tutor_submission(db, user, submission_id)
    mark = await db.scalar(
        select(QuestionMark).where(
            QuestionMark.submission_id == submission.id,
            getattr(QuestionMark, kind_of(submission).mark_fk) == question_id,
        )
    )
    if mark is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Mark not found")
    rows = (
        await db.execute(
            select(MarkOverrideAudit, User)
            .join(User, User.id == MarkOverrideAudit.changed_by_id)
            .where(MarkOverrideAudit.question_mark_id == mark.id)
            .order_by(MarkOverrideAudit.created_at)
        )
    ).all()
    return [
        MarkHistoryEntry(
            old_marks=audit.old_marks,
            new_marks=audit.new_marks,
            changed_by_name=changed_by.name,
            reason=audit.reason,
            created_at=audit.created_at,
        )
        for audit, changed_by in rows
    ]


@router.post(
    "/submissions/{submission_id}/questions/{question_id}/remark-request",
    response_model=RemarkRequestOut,
    status_code=status.HTTP_201_CREATED,
)
async def request_remark(
    submission_id: int,
    question_id: int,
    body: RemarkRequestCreate,
    db: DbSession,
    user: StudentUser,
) -> RemarkRequestOut:
    """A student contesting a mark that counted. This never triggers an AI
    re-mark: it puts the question in front of the tutor, with the AI's original
    reasoning attached. One request per question, ever — once the tutor rules
    on it, that question is settled."""
    submission = await db.get(Submission, submission_id)
    if submission is None or submission.student_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Submission not found")
    async with _clash_is_a_sentence(db, submission_id):
        # Held and read again, so a request made as the tutor returns the work
        # lands before that or after it, and either way brings the work back.
        submission = await _held_and_reread(db, submission_id)
        request = await _add_remark_request(db, submission, question_id, body.reason, user)
        await db.commit()
    return RemarkRequestOut(
        id=request.id,
        question_id=question_id,
        status=request.status.value,
        reason=request.reason,
        created_at=request.created_at,
    )


async def _add_remark_request(
    db, submission: Submission, question_id: int, reason: str | None, user: User
) -> RemarkRequest:
    mark = await db.scalar(
        select(QuestionMark).where(
            QuestionMark.submission_id == submission.id,
            getattr(QuestionMark, kind_of(submission).mark_fk) == question_id,
        )
    )
    if mark is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Mark not found")
    # An AI mark still waiting for the tutor's sign-off (T-095) is hidden from
    # the student, so a request on it would spend their one request per
    # question on a mark they have never seen.
    if mark.final_marks is None or (mark.auto_finalized and mark.needs_review):
        raise HTTPException(status.HTTP_409_CONFLICT, "This question hasn't been marked yet")
    existing = await db.scalar(
        select(RemarkRequest).where(RemarkRequest.question_mark_id == mark.id)
    )
    if existing is not None:
        detail = (
            "You've already asked for this question to be looked at again"
            if existing.status == RemarkRequestStatus.open
            else "This question has already been re-marked by your tutor"
        )
        raise HTTPException(status.HTTP_409_CONFLICT, detail)

    request = RemarkRequest(question_mark_id=mark.id, requested_by_id=user.id, reason=reason)
    db.add(request)
    # Put the submission back in front of the tutor.
    submission.status = SubmissionStatus.needs_review
    return request


#: Postgres states that mean "retry": deadlock detected, serialization failure,
#: lock not available.
_RETRYABLE_SQLSTATES = {"40P01", "40001", "55P03"}


def _is_retryable(exc: DBAPIError) -> bool:
    """Whether a database error raised by a write here is a clash with another writer
    rather than a fault. The asyncpg adapter does not always translate a deadlock
    into `OperationalError`, so the SQLSTATE is read as well."""
    if isinstance(exc, (IntegrityError, OperationalError)):
        return True
    return getattr(exc.orig, "sqlstate", None) in _RETRYABLE_SQLSTATES


@contextlib.asynccontextmanager
async def _clash_is_a_sentence(db, submission_id: int) -> AsyncIterator[None]:
    """Turn a clash with another writer into a `409` the reader can act on.

    A child's data being deleted takes the marks before the submission, the other
    way round from the routes here, so the two can each wait on the other until
    the database refuses one. Nothing was written; trying again finds the work, or
    finds it gone. Anything else is a real fault and keeps its `500`.
    """
    try:
        yield
    except DBAPIError as exc:
        await db.rollback()
        if not _is_retryable(exc):
            raise
        # The error's name only: its text carries the statement's values, which
        # here are a child's marks and feedback.
        logger.warning(
            "submission %s: gave way to another writer (%s)", submission_id, type(exc.orig).__name__
        )
        raise HTTPException(status.HTTP_409_CONFLICT, WORK_BUSY) from exc


@router.post("/submissions/{submission_id}/retry-marking")
async def retry_submission_marking(
    submission_id: int, db: DbSession, user: TutorUser
) -> SubmissionDetail:
    """Send work the AI could not mark back to the AI.

    Tutor-only; another tutor's or organization's submission is a `404`
    (`API-7`, `API-20`), and so is a past paper's for a tutor who does not
    teach this student in that subject. `409`, with a sentence for the tutor, unless the
    attempt is `ai_failed`, or while a marking job for it is running. The
    attempt goes back to `submitted` and is marked again; see
    `services.marking.retry_marking`.
    """
    submission = await _tutor_submission(db, user, submission_id)
    try:
        await retry_marking(db, submission, user)
    except MarkingRetryNotFound as exc:
        await db.rollback()
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except MarkingRetryRefused as exc:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    await db.commit()
    return await submission_detail(submission_id, db, user)


@router.post(
    "/submissions/{submission_id}/redo",
    response_model=AttemptRedoOut,
    status_code=status.HTTP_201_CREATED,
)
async def let_student_redo(submission_id: int, db: DbSession, user: TutorUser) -> AttemptRedoOut:
    """Set a locked attempt aside so the student can hand the work in again.

    Tutor-only, and ownership goes through `_tutor_owns` like every other
    tutor route on a submission, so another tutor's or another organization's
    attempt is a 404 (`API-7`, `API-20`). The old attempt stops counting
    toward readiness at once; a record of it is kept and cannot be edited or
    deleted through the API (`PROD-7`). See `services/attempt_redo.py`.

    Also `404` unless this tutor teaches the student (a past paper is
    organization-wide for marking, which is not enough for a destructive
    action). `409`, with a sentence for the tutor, when the attempt is not
    locked (the student can already replace it), when marking or tagging is
    queued or running for it, when the student could not hand the work in
    again, or when something wrote to it mid-redo. A second call finds the
    submission gone and answers `404`, which is what makes a double-click
    harmless. The rule is `redo_refusal`, shared with `can_redo`.
    """
    await _tutor_submission(db, user, submission_id)
    try:
        redo = await redo_attempt(db, submission_id, user)
        summary = await redo_summary(db, redo)
        await db.commit()
    except AttemptGone as exc:
        await db.rollback()
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except RedoRefused as exc:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except DBAPIError as exc:
        # A row written under us between the lock and the delete, a lock wait
        # that timed out, or a deadlock: all mean "someone else was at this
        # attempt", and nothing was deleted. Anything else is a real fault and
        # keeps its 500.
        await db.rollback()
        if not _is_retryable(exc):
            raise
        raise HTTPException(status.HTTP_409_CONFLICT, TRY_AGAIN) from exc
    return summary
