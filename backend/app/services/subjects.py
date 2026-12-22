"""Which subjects a caller may see (task 2.2, AV-6, SEC-7, SEC-8).

Subjects used to be global — five built-in syllabuses shared by every tenant —
so listing them needed no scoping at all. They are now owned by the tutor who
created them, and "owned" does not answer the question on its own, because the
three roles reach a subject by different routes.
"""

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Chapter,
    Group,
    GroupMember,
    Organization,
    ParentLink,
    Subject,
    SubjectLevel,
    User,
    UserRole,
)
from app.schemas.syllabus import SubjectCreate
from app.services.grade_boundaries import normalise_grade_scale

#: Far more than anyone teaches. It only stops a script filling the table.
SUBJECTS_MAX = 60


class TooManySubjects(Exception):
    """The workspace already holds `SUBJECTS_MAX` subjects."""


async def lock_workspace(db: AsyncSession, organization_id: int) -> None:
    """Hold the organization row until the caller commits, so two requests from
    one workspace take turns.

    FOR NO KEY UPDATE rather than FOR UPDATE, which is enough to make two of
    these wait for each other but does not hold up inserts into tables that
    point at the organization. That holds on Postgres; SQLite drops the clause,
    which is why the tests that send two requests at once run only there."""
    await db.execute(
        select(Organization.id)
        .where(Organization.id == organization_id)
        .with_for_update(key_share=True)
    )


async def subject_for_syllabus(
    db: AsyncSession, organization_id: int, exam_board: str, code: str, level: SubjectLevel
) -> Subject | None:
    """The workspace's own subject a syllabus belongs to, if it has one already.

    The same board and code is that subject (its identity since task 2.2), however
    it is capitalised. Failing that, the one subject with this code and level that
    has no chapters yet: the tutor named it before they had the syllabus (T-093),
    and the board's name as printed on the document is rarely word for word what
    they typed. Only when there is exactly one, since choosing between two would be
    a guess about which class it changes; and never one that has chapters.

    Call with the workspace locked (`lock_workspace`): what it finds missing, the
    caller inserts.
    """
    mine = list(
        await db.scalars(
            select(Subject)
            .where(
                Subject.organization_id == organization_id,
                func.lower(Subject.code) == code.lower(),
            )
            .order_by(Subject.id)
        )
    )
    same = [s for s in mine if s.exam_board.lower() == exam_board.lower()]
    if same:
        # Exact first: two rows may differ only by case, from before this.
        return next((s for s in same if (s.exam_board, s.code) == (exam_board, code)), same[0])
    with_chapters = set(
        await db.scalars(
            select(Chapter.subject_id).where(Chapter.subject_id.in_([s.id for s in mine]))
        )
    )
    named = [s for s in mine if s.id not in with_chapters and s.level == level]
    return named[0] if len(named) == 1 else None


async def create_subject(db: AsyncSession, user: User, body: SubjectCreate) -> tuple[Subject, bool]:
    """The tutor's subject with these details, and whether it is new.

    Asking for one they already have returns it unchanged: pressing the button
    twice, or naming a subject whose syllabus is already in, must never make a
    second one or touch the first. Commits."""
    await lock_workspace(db, user.organization_id)
    existing = await db.scalar(
        select(Subject).where(
            Subject.organization_id == user.organization_id,
            func.lower(Subject.exam_board) == body.exam_board.lower(),
            func.lower(Subject.code) == body.code.lower(),
        )
    )
    if existing is not None:
        await db.commit()
        return existing, False
    held = await db.scalar(
        select(func.count(Subject.id)).where(Subject.organization_id == user.organization_id)
    )
    if (held or 0) >= SUBJECTS_MAX:
        raise TooManySubjects
    subject = Subject(
        organization_id=user.organization_id,
        name=body.name,
        exam_board=body.exam_board,
        code=body.code,
        level=body.level,
        grade_scale=normalise_grade_scale(body.grade_scale) or body.grade_scale,
    )
    db.add(subject)
    await db.commit()
    return subject, True


async def visible_subject_ids(db, user: User) -> set[int]:
    """The subject ids this user may see, by role.

    A **tutor** sees their own organization's subjects, derived from the
    authenticated user and never from a path or body parameter (`PROD-4`,
    `SEC-7`).

    A **student** sees the subjects of the groups they are actually in, which is
    deliberately *not* the same as their own organization. Joining a second
    tutor's group with an invite does not move a student's organization, so
    filtering on `user.organization_id` would hide that tutor's subject from a
    student being taught it. This is the same reasoning `_enrolled_scope` in
    `api/past_papers.py` records for past papers (`SEC-8`); the difference is
    that a subject id is globally unique, so the id alone is enough here and the
    (organization, subject) pair is not needed.

    A **parent** sees what their linked children see, and nothing else.
    """
    if user.role in (UserRole.tutor, UserRole.admin):
        rows = await db.scalars(
            select(Subject.id).where(Subject.organization_id == user.organization_id)
        )
        return set(rows.all())

    if user.role == UserRole.student:
        student_ids: list[int] = [user.id]
    else:
        student_ids = list(
            (
                await db.scalars(
                    select(ParentLink.student_id).where(ParentLink.parent_id == user.id)
                )
            ).all()
        )
        if not student_ids:
            return set()

    rows = await db.scalars(
        select(Group.subject_id)
        .join(GroupMember, GroupMember.group_id == Group.id)
        .where(GroupMember.student_id.in_(student_ids))
    )
    return set(rows.all())
