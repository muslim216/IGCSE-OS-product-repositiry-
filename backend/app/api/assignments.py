from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, File, Form, HTTPException, UploadFile, status
from sqlalchemy import and_, exists, func, or_, select
from sqlalchemy.orm import selectinload

from app.api.deps import (
    CurrentUser,
    DbSession,
    TutorUser,
    assert_tutor,
    form_notes,
    resolve_chapter,
)
from app.models import (
    AssessableWork,
    Assignment,
    AssignmentQuestion,
    AssignmentStatus,
    Classified,
    Group,
    Lesson,
    Mock,
    PastPaper,
    PastPaperQuestion,
    QuestionTopic,
    Submission,
    SubmissionStatus,
    Topic,
    User,
    UserRole,
    WorkKind,
)
from app.schemas.groups import TopicOut
from app.schemas.homework import (
    AssignmentAttention,
    AssignmentCreate,
    AssignmentDetail,
    AssignmentOut,
    QuestionIn,
    QuestionOut,
)
from app.schemas.tutor_lists import TutorHomeworkList
from app.services.assignments import create_from_upload
from app.services.extraction import run_now
from app.services.notifications.triggers import announce_homework_set
from app.services.tutor_lists import tutor_homework
from app.services.work import create_work
from app.workers.jobs import enqueue

router = APIRouter(prefix="/assignments", tags=["assignments"])


async def _owned_assignment(
    db, user: User, assignment_id: int, *, include_deleted: bool = False
) -> Assignment:
    """`include_deleted` is for read-only history: a deleted class's homework is
    not editable or publishable, but work already handed in is still marked."""
    assert_tutor(user)
    assignment = await db.get(Assignment, assignment_id)
    if assignment is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assignment not found")
    group = await db.get(Group, assignment.group_id)
    # The organization binds first and applies to admins too: an admin has wider
    # reach inside their organization, not across organizations (`SEC-7`).
    if (
        group.organization_id != user.organization_id
        or (group.tutor_id != user.id and user.role != UserRole.admin)
        or (group.deleted_at is not None and not include_deleted)
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assignment not found")
    return assignment


def _detail_stub(assignment: Assignment) -> AssignmentDetail:
    """The response for an assignment that has no questions yet — freshly
    created, or still extracting."""
    return AssignmentDetail(
        id=assignment.id,
        group_id=assignment.group_id,
        lesson_id=assignment.lesson_id,
        classified_id=assignment.classified_id,
        title=assignment.title,
        instructions=assignment.instructions,
        due_at=assignment.due_at,
        question_range=assignment.question_range,
        status=assignment.status.value,
        extraction_error=None,
        questions=[],
    )


async def _question_rows(db, assignment_id: int, subject_id: int) -> list[QuestionOut]:
    questions = (
        await db.scalars(
            select(AssignmentQuestion)
            .where(AssignmentQuestion.assignment_id == assignment_id)
            .options(selectinload(AssignmentQuestion.topics))
            .order_by(AssignmentQuestion.position)
        )
    ).all()
    topic_ids = {qt.topic_id for q in questions for qt in q.topics}
    topics = {}
    if topic_ids:
        # The class's subject only, so a tag written before writes were checked
        # (`SR-L`) can't hand back another subject's topic title.
        for t in (
            await db.scalars(
                select(Topic).where(Topic.id.in_(topic_ids), Topic.subject_id == subject_id)
            )
        ).all():
            topics[t.id] = TopicOut.model_validate(t)
    return [
        QuestionOut(
            id=q.id,
            number=q.number,
            text_summary=q.text_summary,
            max_marks=q.max_marks,
            has_mark_scheme=q.has_mark_scheme,
            topics=[topics[qt.topic_id] for qt in q.topics if qt.topic_id in topics],
        )
        for q in questions
    ]


@router.post("", response_model=AssignmentDetail, status_code=status.HTTP_201_CREATED)
async def create_assignment(
    body: AssignmentCreate, db: DbSession, user: TutorUser
) -> AssignmentDetail:
    group = await db.get(Group, body.group_id)
    if group is None or group.tutor_id != user.id or group.deleted_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Group not found")

    lesson_id: int | None = None
    if body.lesson_id is not None:
        lesson = await db.get(Lesson, body.lesson_id)
        if lesson is None or lesson.group_id != group.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Lesson not found")
        lesson_id = lesson.id

    if body.classified_id is None:
        work = await create_work(
            db,
            kind=WorkKind.homework,
            organization_id=group.organization_id,
            subject_id=group.subject_id,
            title=body.title,
        )
        assignment = Assignment(
            work_id=work.id,
            group_id=group.id,
            lesson_id=lesson_id,
            classified_id=None,
            title=body.title,
            instructions=body.instructions,
            due_at=body.due_at,
            question_range=body.question_range,
            status=AssignmentStatus.review,
        )
        db.add(assignment)
        await db.flush()
        await db.commit()
        return _detail_stub(assignment)

    classified = await db.get(Classified, body.classified_id)
    if classified is None or classified.tutor_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Classified not found")
    if classified.subject_id != group.subject_id:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "This classified belongs to a different subject than the group",
        )
    work = await create_work(
        db,
        kind=WorkKind.homework,
        organization_id=group.organization_id,
        subject_id=group.subject_id,
        title=body.title,
    )
    assignment = Assignment(
        work_id=work.id,
        group_id=group.id,
        lesson_id=lesson_id,
        classified_id=classified.id,
        title=body.title,
        instructions=body.instructions,
        due_at=body.due_at,
        question_range=body.question_range,
        status=AssignmentStatus.extracting,
    )
    db.add(assignment)
    await db.flush()
    await enqueue(db, "extract_assignment", {"assignment_id": assignment.id})
    await db.commit()
    return _detail_stub(assignment)


@router.post("/upload", response_model=AssignmentDetail, status_code=status.HTTP_201_CREATED)
async def create_assignment_with_paper(
    db: DbSession,
    user: TutorUser,
    group_id: Annotated[int, Form()],
    file: Annotated[UploadFile, File()],
    mark_scheme: Annotated[UploadFile | None, File()] = None,
    title: Annotated[str | None, Form()] = None,
    instructions: Annotated[str | None, Form()] = None,
    due_at: Annotated[datetime | None, Form()] = None,
    question_range: Annotated[str | None, Form()] = None,
    chapter_id: Annotated[int | None, Form()] = None,
    notes: Annotated[str | None, Form()] = None,
) -> AssignmentDetail:
    """Upload a question paper and set it as homework in one request.

    Previously the client had to POST the classified and then POST the
    assignment; a failure between the two left an orphaned classified behind.
    Only the group and the file are required — the title falls back to the
    file name, and everything else can be edited afterwards.
    """
    group = await db.get(Group, group_id)
    # The organization binds first, admins included (`SEC-7`).
    if (
        group is None
        or group.deleted_at is not None
        or group.organization_id != user.organization_id
        or (group.tutor_id != user.id and user.role != UserRole.admin)
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Group not found")

    assignment = await create_from_upload(
        db,
        group=group,
        tutor=user,
        file=file,
        mark_scheme=mark_scheme,
        title=title,
        instructions=instructions,
        due_at=due_at,
        question_range=question_range,
        # Checked against the group's subject before anything is written: the
        # composite key on `classifieds` would otherwise fail deep inside the
        # service with the upload already on disk.
        chapter_id=await resolve_chapter(db, chapter_id, group.subject_id),
        notes=form_notes(notes),
    )
    return _detail_stub(assignment)


@router.get("", response_model=TutorHomeworkList)
async def list_my_homework(db: DbSession, user: TutorUser) -> TutorHomeworkList:
    """Every piece of homework across the caller's classes, newest first, capped
    at the most recent 200 (`HOMEWORK_LIST_LIMIT`), with `truncated` saying so. A tutor sees their own
    classes; an admin, every class in their organization."""
    return await tutor_homework(db, user)


@router.get("/group/{group_id}", response_model=list[AssignmentOut])
async def list_group_assignments(
    group_id: int, db: DbSession, user: TutorUser
) -> list[AssignmentOut]:
    group = await db.get(Group, group_id)
    # The organization binds first, admins included (`SEC-7`).
    if (
        group is None
        or group.deleted_at is not None
        or group.organization_id != user.organization_id
        or (group.tutor_id != user.id and user.role != UserRole.admin)
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Group not found")
    assignments = (
        await db.scalars(
            select(Assignment)
            .where(Assignment.group_id == group_id)
            .order_by(Assignment.created_at.desc())
        )
    ).all()
    # Grouped once for the class's whole list, not two queries per homework: a
    # class collects about forty a year (audit DB-04).
    question_stats = {
        assignment_id: (count, total)
        for assignment_id, count, total in (
            await db.execute(
                select(
                    AssignmentQuestion.assignment_id,
                    func.count(AssignmentQuestion.id),
                    func.coalesce(func.sum(AssignmentQuestion.max_marks), 0),
                )
                .where(AssignmentQuestion.assignment_id.in_([a.id for a in assignments]))
                .group_by(AssignmentQuestion.assignment_id)
            )
        ).tuples()
    }
    submission_counts: dict[int, int] = dict(
        (
            await db.execute(
                select(Submission.work_id, func.count(Submission.id))
                .where(Submission.work_id.in_([a.work_id for a in assignments]))
                .group_by(Submission.work_id)
            )
        )
        .tuples()
        .all()
    )
    out = []
    for a in assignments:
        stats = question_stats.get(a.id, (0, 0))
        submission_count = submission_counts.get(a.work_id, 0)
        out.append(
            AssignmentOut(
                id=a.id,
                group_id=a.group_id,
                title=a.title,
                status=a.status.value,
                due_at=a.due_at,
                question_count=stats[0],
                total_marks=stats[1],
                submission_count=submission_count,
            )
        )
    return out


#: Handed-in work that waits on the tutor, whatever kind of work it is.
_WAITING_ON_TUTOR = (
    SubmissionStatus.ai_failed,
    SubmissionStatus.ai_marked,
    # Auto-marking's review queue: only the uncertain work reaches the tutor now.
    SubmissionStatus.needs_review,
)

#: A child whose data is being erased is named in no row (`is_erasing`, in SQL).
_NOT_ERASING = (User.erasure_requested_at.is_(None), User.deleted_at.is_(None))

#: The rows where something went wrong, listed before work that only waits.
_FAILURES = ("ai_failed", "extraction_failed")


@router.get("/attention", response_model=list[AssignmentAttention])
async def assignments_needing_attention(
    db: DbSession, user: TutorUser
) -> list[AssignmentAttention]:
    """Surfaces work that needs a tutor's eyes: homework or a past paper whose
    questions could not be read, failed marking, or AI-marked submissions still
    waiting to be finalized, whether homework, a past paper or a mock. Failures
    come first."""
    # An admin sees every class in their own organization, never another's
    # (`SEC-7`) — unfiltered, this listed every tenant's stuck homework.
    tutor_groups = select(Group.id).where(Group.organization_id == user.organization_id)
    if user.role != UserRole.admin:
        tutor_groups = tutor_groups.where(Group.tutor_id == user.id)
    # Extraction problems are class setup, so a deleted class's drop out of this
    # list; work already handed in still waits here to be marked (`PROD-5`).
    live_groups = tutor_groups.where(Group.deleted_at.is_(None))

    out: list[AssignmentAttention] = []
    stuck_assignments = (
        await db.scalars(
            select(Assignment).where(
                Assignment.group_id.in_(live_groups),
                Assignment.status == AssignmentStatus.extraction_failed,
            )
        )
    ).all()
    for a in stuck_assignments:
        out.append(
            AssignmentAttention(
                assignment_id=a.id,
                assignment_title=a.title,
                reason="extraction_failed",
                detail=a.extraction_error,
                submission_id=None,
                student_name=None,
            )
        )

    # A past paper the AI could not read is the tutor's to check and fix (owner
    # decision, 2026-10-02), and it stays on this list until it is read — a
    # retry or a clearer copy, both on the tutor's past-papers shelf. Scoped
    # like the homework above: the tutor who uploaded it, or any admin in their
    # organization. A paper taken off the shelf leaves the list with it: the
    # shelf is where it gets fixed, and removing it was the tutor's own call.
    stuck_papers = select(PastPaper).where(
        PastPaper.organization_id == user.organization_id,
        PastPaper.extraction_error.is_not(None),
        PastPaper.hidden_at.is_(None),
    )
    if user.role != UserRole.admin:
        stuck_papers = stuck_papers.where(PastPaper.tutor_id == user.id)
    for paper in (await db.scalars(stuck_papers.order_by(PastPaper.id))).all():
        out.append(
            AssignmentAttention(
                assignment_id=None,
                past_paper_id=paper.id,
                # An unread paper has no title — the AI reads the name and the
                # questions in the same pass, so failing loses both — and a list
                # of several "Untitled paper" rows names none of them. The file
                # the tutor uploaded is what they will recognise. It is their
                # own metadata (`SEC-16`), not an invented name (`PROD-2`).
                assignment_title=paper.title or paper.paper_name or paper.display_title,
                reason="extraction_failed",
                detail=paper.extraction_error,
                submission_id=None,
                student_name=None,
            )
        )

    rows = (
        await db.execute(
            select(Submission, Assignment, User)
            .join(Assignment, Assignment.work_id == Submission.work_id)
            .join(User, User.id == Submission.student_id)
            .where(
                Assignment.group_id.in_(tutor_groups),
                Submission.status.in_(_WAITING_ON_TUTOR),
                *_NOT_ERASING,
            )
        )
    ).all()
    for submission, assignment, student in rows:
        out.append(
            AssignmentAttention(
                assignment_id=assignment.id,
                assignment_title=assignment.title,
                reason=submission.status.value,
                detail=submission.ai_error,
                submission_id=submission.id,
                student_name=student.name,
            )
        )
    unread_papers = {item.past_paper_id for item in out if item.past_paper_id is not None}
    out += [
        item
        for item in await _papers_and_mocks_waiting(db, user)
        # The paper's own row is the fix. One bad scan would otherwise add a row
        # per student, each opening a page with nothing on it to mark.
        if not (item.reason == "ai_failed" and item.past_paper_id in unread_papers)
    ]
    # Stable, so each part keeps its own order. The home shows the first few
    # rows only, and waiting homework must not push a failure off it.
    out.sort(key=lambda item: item.reason not in _FAILURES)
    return out


async def _papers_and_mocks_waiting(db, user: User) -> list[AssignmentAttention]:
    """Past papers and mocks handed in and waiting on this tutor, in one query.

    Who sees a row is who may open it (`_tutor_owns` in `api/submissions.py`):
    a past paper belongs to the organization, a mock to the tutor who set it,
    and an admin sees both in their own organization. The organization is
    checked on the parent row and again on the paper or mock that supplies the
    title, so permission and title cannot come from two different tenants'
    rows. Work with neither behind it is left out, and so is a failed attempt on
    a paper that was removed with no questions read: it can be neither marked,
    retried nor returned, so its row could never be cleared.
    """
    org_id = user.organization_id
    paper = and_(
        AssessableWork.kind == WorkKind.past_paper,
        PastPaper.work_id == AssessableWork.id,
        PastPaper.organization_id == org_id,
    )
    mock = and_(
        AssessableWork.kind == WorkKind.mock,
        Mock.work_id == AssessableWork.id,
        Mock.organization_id == org_id,
    )
    if user.role != UserRole.admin:
        mock = and_(mock, Mock.tutor_id == user.id)
    has_questions = exists().where(PastPaperQuestion.past_paper_id == PastPaper.id)
    rows = await db.execute(
        select(Submission.id, Submission.status, User.name, PastPaper, Mock.id, Mock.title)
        .join(AssessableWork, AssessableWork.id == Submission.work_id)
        .outerjoin(PastPaper, paper)
        .outerjoin(Mock, mock)
        .join(User, User.id == Submission.student_id)
        .where(
            AssessableWork.organization_id == org_id,
            AssessableWork.kind.in_((WorkKind.past_paper, WorkKind.mock)),
            or_(PastPaper.id.is_not(None), Mock.id.is_not(None)),
            Submission.status.in_(_WAITING_ON_TUTOR),
            or_(
                Submission.status != SubmissionStatus.ai_failed,
                PastPaper.hidden_at.is_(None),  # also every mock, which has no paper
                has_questions,
            ),
            *_NOT_ERASING,
        )
        .order_by(Submission.id)
    )
    return [
        AssignmentAttention(
            assignment_id=None,
            past_paper_id=past_paper.id if past_paper else None,
            mock_id=mock_id,
            assignment_title=past_paper.display_title if past_paper else mock_title,
            reason=status_.value,
            # Neither screen that lists these shows it; the work's own page does.
            detail=None,
            submission_id=submission_id,
            student_name=student_name,
        )
        for submission_id, status_, student_name, past_paper, mock_id, mock_title in rows
    ]


@router.get("/{assignment_id}", response_model=AssignmentDetail)
async def assignment_detail(
    assignment_id: int, db: DbSession, user: CurrentUser
) -> AssignmentDetail:
    assignment = await _owned_assignment(db, user, assignment_id, include_deleted=True)
    group = await db.get(Group, assignment.group_id)
    assert group is not None  # `_owned_assignment` just resolved it
    return AssignmentDetail(
        id=assignment.id,
        group_id=assignment.group_id,
        lesson_id=assignment.lesson_id,
        classified_id=assignment.classified_id,
        title=assignment.title,
        instructions=assignment.instructions,
        due_at=assignment.due_at,
        question_range=assignment.question_range,
        status=assignment.status.value,
        extraction_error=assignment.extraction_error,
        questions=await _question_rows(db, assignment.id, group.subject_id),
    )


@router.put("/{assignment_id}/questions", response_model=AssignmentDetail)
async def replace_questions(
    assignment_id: int, body: list[QuestionIn], db: DbSession, user: CurrentUser
) -> AssignmentDetail:
    """Bulk-replace the question list while the tutor reviews the extraction."""
    assignment = await _owned_assignment(db, user, assignment_id)
    # Hold the assignment row for the rest of the transaction. Without it a
    # submission committed between the count below and the delete/insert would
    # leave that student's QuestionMark rows pointing at questions this request
    # then deletes — exactly what the count is there to prevent. Its status is
    # read again with it: a read of the paper may have just published this
    # homework, and it must not go back to a draft below.
    await db.refresh(assignment, attribute_names=["status"], with_for_update=True)
    if assignment.status == AssignmentStatus.closed:
        raise HTTPException(status.HTTP_409_CONFLICT, "This homework is closed")
    if not body and assignment.status == AssignmentStatus.published:
        # Published homework students can already see must never drop to zero
        # questions — publish enforces the same floor on the way in.
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Published homework must keep at least one question",
        )
    # Publishing alone no longer freezes the questions — extraction publishes
    # automatically, so that would permanently lock every assignment. The real
    # invariant is marked work: once a student has submitted, QuestionMark rows
    # may reference these questions and the list must not change under them.
    submitted = await db.scalar(
        select(func.count(Submission.id)).where(Submission.work_id == assignment.work_id)
    )
    if submitted:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Students have already submitted, so the questions can't change now",
        )
    existing = (
        await db.scalars(
            select(AssignmentQuestion).where(AssignmentQuestion.assignment_id == assignment.id)
        )
    ).all()
    for q in existing:
        await db.delete(q)
    await db.flush()
    # Only topics of the class's own subject. Topics are per subject, and a
    # subject belongs to one organization, so an id from anywhere else would
    # tag the question with another tutor's syllabus and hand its title back in
    # the response (`SR-L`, `SEC-8`). Dropped like an id that doesn't exist.
    group = await db.get(Group, assignment.group_id)
    assert group is not None  # `_owned_assignment` just resolved it
    asked = {topic_id for q in body for topic_id in q.topic_ids}
    allowed = set(
        await db.scalars(
            select(Topic.id).where(Topic.id.in_(asked), Topic.subject_id == group.subject_id)
        )
    )
    for position, q in enumerate(body):
        question = AssignmentQuestion(
            assignment_id=assignment.id,
            position=position,
            number=q.number,
            text_summary=q.text_summary,
            max_marks=q.max_marks,
            has_mark_scheme=q.has_mark_scheme,
        )
        db.add(question)
        await db.flush()
        for topic_id in set(q.topic_ids) & allowed:
            db.add(QuestionTopic(question_id=question.id, topic_id=topic_id))
    # Saved over a read as well as after a failed one: the read finds homework in
    # review and leaves the tutor's list alone.
    if (
        assignment.status in (AssignmentStatus.extracting, AssignmentStatus.extraction_failed)
        and body
    ):
        assignment.status = AssignmentStatus.review
    await db.commit()
    return await assignment_detail(assignment_id, db, user)


@router.post("/{assignment_id}/publish", response_model=AssignmentDetail)
async def publish_assignment(
    assignment_id: int, db: DbSession, user: CurrentUser
) -> AssignmentDetail:
    assignment = await _owned_assignment(db, user, assignment_id)
    # Locked and re-read, so "Try reading it again" in another tab can't delete
    # the questions between the count below and the publish.
    await db.refresh(assignment, attribute_names=["status"], with_for_update=True)
    if assignment.status not in (AssignmentStatus.review, AssignmentStatus.extraction_failed):
        raise HTTPException(status.HTTP_409_CONFLICT, "Only assignments in review can be published")
    count = await db.scalar(
        select(func.count(AssignmentQuestion.id)).where(
            AssignmentQuestion.assignment_id == assignment.id
        )
    )
    if not count:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Add at least one question first")
    assignment.status = AssignmentStatus.published
    await db.flush()
    # In the same transaction as the publish, so nobody is told about homework
    # that then failed to publish. It cannot fail the publish itself.
    await announce_homework_set(db, assignment)
    await db.commit()
    return await assignment_detail(assignment_id, db, user)


@router.post("/{assignment_id}/retry-extraction", response_model=AssignmentDetail)
async def retry_extraction(
    assignment_id: int, db: DbSession, user: CurrentUser
) -> AssignmentDetail:
    assignment = await _owned_assignment(db, user, assignment_id)
    if assignment.classified_id is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "This assignment has no classified to re-extract"
        )
    # Locked and re-read, so a read that is publishing this homework right now
    # finishes first and is seen: its questions must not be deleted below.
    await db.refresh(assignment, attribute_names=["status"], with_for_update=True)
    if assignment.status not in (AssignmentStatus.extraction_failed, AssignmentStatus.review):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Extraction can only be retried before publishing"
        )
    existing = (
        await db.scalars(
            select(AssignmentQuestion).where(AssignmentQuestion.assignment_id == assignment.id)
        )
    ).all()
    for q in existing:
        await db.delete(q)
    assignment.status = AssignmentStatus.extracting
    assignment.extraction_error = None
    # Brings forward the failed read's own retry if it is still waiting, so the
    # paper is not read, and paid for, twice.
    await run_now(db, "extract_assignment", [{"assignment_id": assignment.id}])
    await db.commit()
    return await assignment_detail(assignment_id, db, user)
