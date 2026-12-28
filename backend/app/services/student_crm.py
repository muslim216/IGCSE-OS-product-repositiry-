"""The Student CRM aggregation — the student's continuously-updating academic
record, as `/students/{id}/crm` serves it. (It once fed the student chat's AI
grounding too; that surface was deleted in task 0.3, AV-57.)"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import Select, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    SETTLED_STATUSES,
    Assignment,
    AssignmentQuestion,
    AssignmentStatus,
    AttemptRedo,
    Group,
    GroupMember,
    ParentCommunication,
    QuestionMark,
    StudentProfile,
    StudentSubject,
    Subject,
    Submission,
    TutorNote,
    User,
    UserRole,
)
from app.schemas.readiness import SubjectReadiness
from app.services.readiness_summary_v2 import build_summary_v2


@dataclass(frozen=True)
class Enrollment:
    subject_id: int
    subject_name: str
    exam_board: str
    target_grade: str | None


@dataclass(frozen=True)
class HomeworkItem:
    assignment_id: int
    title: str
    status: str
    due_at: datetime | None
    submission_status: str | None
    #: The tutor set their work aside and asked for it again, and nothing new
    #: has come in.
    redo_asked: bool
    total_final: int | None
    total_max: int


@dataclass(frozen=True)
class StudentCrm:
    student: User
    profile: StudentProfile | None
    enrollments: list[Enrollment]
    readiness: list[SubjectReadiness]
    homework: list[HomeworkItem]
    notes: list[TutorNote]
    communications: list[ParentCommunication]


def enrolled_subjects_query(
    student_id: int, organization_id: int | None, *, live_only: bool = False
) -> Select[tuple[int]]:
    """The one definition of "which subjects does this student take": the
    subjects of the classes they sit in. `StudentSubject` only carries a
    per-subject target grade; it is not a second roster. With
    `organization_id`, only that organization's classes count; with
    `live_only`, a deleted class does not."""
    query = (
        select(Group.subject_id)
        .join(GroupMember, GroupMember.group_id == Group.id)
        .where(GroupMember.student_id == student_id)
    )
    if organization_id is not None:
        query = query.where(Group.organization_id == organization_id)
    if live_only:
        query = query.where(Group.deleted_at.is_(None))
    return query.distinct()


async def enrolled_subject_ids(
    session: AsyncSession, student_id: int, organization_id: int | None
) -> list[int]:
    """Subjects the student is enrolled in via group membership — used to
    scope the readiness summary. A deleted class still counts here: its
    evidence stays in the student's readiness."""
    return list(await session.scalars(enrolled_subjects_query(student_id, organization_id)))


async def _homework(
    session: AsyncSession, student: User, staff_org: int | None
) -> list[HomeworkItem]:
    """The student's last 20 published or closed assignments, with their marks:
    latest due date first, those with no due date last. With `staff_org`, only
    that organization's classes."""
    # A redo deletes the hand-in, so without this the work would read as missed.
    redone = exists().where(
        AttemptRedo.work_id == Assignment.work_id, AttemptRedo.student_id == student.id
    )
    homework_query = (
        select(Assignment, Submission, redone)
        .join(Group, Group.id == Assignment.group_id)
        .join(GroupMember, GroupMember.group_id == Group.id)
        .outerjoin(
            Submission,
            (Submission.work_id == Assignment.work_id) & (Submission.student_id == student.id),
        )
        .where(
            GroupMember.student_id == student.id,
            Assignment.status.in_([AssignmentStatus.published, AssignmentStatus.closed]),
            # Same rule as readiness: a deleted class's not-yet-due homework
            # was never missed, the student just can no longer hand it in.
            or_(
                Group.deleted_at.is_(None),
                Submission.id.is_not(None),
                Assignment.due_at <= Group.deleted_at,
            ),
        )
    )
    if staff_org is not None:
        homework_query = homework_query.where(Group.organization_id == staff_org)
    homework_rows = (
        await session.execute(
            homework_query.order_by(
                Assignment.due_at.desc().nulls_last(), Assignment.id.desc()
            ).limit(20)
        )
    ).all()
    homework: list[HomeworkItem] = []
    for assignment, submission, redo in homework_rows:
        total_max = (
            await session.scalar(
                select(func.coalesce(func.sum(AssignmentQuestion.max_marks), 0)).where(
                    AssignmentQuestion.assignment_id == assignment.id
                )
            )
            or 0
        )
        total_final = None
        if submission is not None and submission.status in SETTLED_STATUSES:
            total_final = await session.scalar(
                select(func.coalesce(func.sum(QuestionMark.final_marks), 0)).where(
                    QuestionMark.submission_id == submission.id
                )
            )
        homework.append(
            HomeworkItem(
                assignment_id=assignment.id,
                title=assignment.title,
                status=assignment.status.value,
                due_at=assignment.due_at,
                submission_status=submission.status.value if submission else None,
                redo_asked=redo and submission is None,
                total_final=total_final,
                total_max=total_max,
            )
        )
    return homework


async def get_student_crm(session: AsyncSession, student: User, viewer: User) -> StudentCrm:
    # A student can sit in a second organization's class (joined before one
    # workspace per student was enforced), so a tutor or admin there can open
    # this record. Everything below is scoped to the viewer's organization:
    # the profile with the parent's contact details, enrolments, readiness,
    # homework, notes and communications are that organization's, and are not
    # handed to the other (`SEC-7`). The student and their parent read their own
    # record unscoped — except notes and communications, below.
    staff_org = viewer.organization_id if viewer.role in (UserRole.tutor, UserRole.admin) else None
    profile_query = select(StudentProfile).where(StudentProfile.student_id == student.id)
    if staff_org is not None:
        profile_query = profile_query.where(StudentProfile.organization_id == staff_org)
    profile = await session.scalar(profile_query)

    # Subjects come from the class roster; StudentSubject only contributes
    # the tutor-entered target grade where a row exists.
    target_rows = await session.execute(
        select(StudentSubject.subject_id, StudentSubject.target_grade).where(
            StudentSubject.student_id == student.id
        )
    )
    targets: dict[int, str | None] = {row.subject_id: row.target_grade for row in target_rows}
    # Live classes only, deliberately: enrolments are what the student takes now,
    # while the readiness subjects below keep a deleted class's history.
    # The student and parent see their own organization's, not every one they sit in.
    subject_org = staff_org if staff_org is not None else student.organization_id
    subject_query = select(Subject).where(
        Subject.id.in_(enrolled_subjects_query(student.id, subject_org, live_only=True)),
        Subject.organization_id == subject_org,
    )
    enrollments = [
        Enrollment(
            subject_id=subject.id,
            subject_name=subject.name,
            exam_board=subject.exam_board,
            target_grade=targets.get(subject.id),
        )
        for subject in await session.scalars(subject_query.order_by(Subject.id))
    ]

    # The same organization as the enrolments above, for the student's and parent's own
    # view too, so the two lists never disagree about where the student is taught.
    subject_ids = await enrolled_subject_ids(session, student.id, subject_org)
    readiness_summary = await build_summary_v2(session, student, subject_ids)

    homework = await _homework(session, student, staff_org)

    # A tutor's notes and their log of parent contact are the tutor's working
    # record and never reach the student or the parent (owner, 18 Oct 2026:
    # "no never"). Not filtered out after loading: never read for them at all.
    notes: Sequence[TutorNote] = []
    communications: Sequence[ParentCommunication] = []
    if staff_org is not None:
        # Neither row carries an organization; the author's is the tenant.
        authors = select(User.id).where(User.organization_id == staff_org)
        notes = (
            await session.scalars(
                select(TutorNote)
                .where(TutorNote.student_id == student.id, TutorNote.tutor_id.in_(authors))
                .order_by(TutorNote.created_at.desc())
            )
        ).all()
        communications = (
            await session.scalars(
                select(ParentCommunication)
                .where(
                    ParentCommunication.student_id == student.id,
                    ParentCommunication.tutor_id.in_(authors),
                )
                .order_by(ParentCommunication.created_at.desc())
            )
        ).all()

    return StudentCrm(
        student=student,
        profile=profile,
        enrollments=enrollments,
        readiness=readiness_summary.subjects,
        homework=homework,
        notes=list(notes),
        communications=list(communications),
    )
