from collections import defaultdict
from collections.abc import Collection, Mapping, Sequence
from datetime import datetime
from typing import Literal, NamedTuple

from sqlalchemy import Select, and_, case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    AssessableWork,
    Assignment,
    AssignmentStatus,
    AttemptRedo,
    ErasureRequest,
    ErasureRequestStatus,
    Group,
    GroupMember,
    Subject,
    Submission,
    SubmissionStatus,
    User,
    UserRole,
)
from app.models.homework import SETTLED_STATUSES
from app.schemas.tutor_lists import (
    LastHomework,
    LastHomeworkState,
    TutorHomeworkList,
    TutorHomeworkRow,
    TutorStudentClass,
    TutorStudentList,
    TutorStudentRow,
)
from app.services.averaging import (
    MarkRow,
    average_marked_work,
    fetch_marked_rows_for,
    recent_percentages,
)
from app.services.erasing import not_erasing
from app.services.groups import AWAITING_REVIEW
from app.services.invites import students_with_live_parent_code
from app.services.parent_links import linked_student_ids

#: Hard caps standing in for cursor pagination (API-13), so each list stays
#: bounded (API-12). Each query fetches one row more than the cap, so the
#: response can say `truncated` only when something really was left out, and
#: carries the cap itself so a client never has to mirror it.
HOMEWORK_LIST_LIMIT = 200
STUDENT_LIST_LIMIT = 500

#: How many recent marks a student's row draws.
RECENT_MARKS = 5


def _visible_groups(user: User) -> Select:
    """Every class in the caller's own organization when an admin, otherwise
    only their own (`SEC-7`) — the rule `assignments_needing_attention` applies.
    A deleted class is in neither list."""
    query = select(Group.id).where(
        Group.organization_id == user.organization_id, Group.deleted_at.is_(None)
    )
    if user.role != UserRole.admin:
        query = query.where(Group.tutor_id == user.id)
    return query


async def tutor_homework(db: AsyncSession, user: User) -> TutorHomeworkList:
    """Homework across the caller's classes, newest first, at most
    `HOMEWORK_LIST_LIMIT`. Three queries however many rows come back: the page
    of homework, then the class sizes and the submission tallies for exactly
    that page (PERF-1)."""
    rows = (
        await db.execute(
            select(Assignment, Group.name, Subject.name)
            .join(Group, Group.id == Assignment.group_id)
            .join(Subject, Subject.id == Group.subject_id)
            .where(Assignment.group_id.in_(_visible_groups(user)))
            .order_by(Assignment.created_at.desc(), Assignment.id.desc())
            .limit(HOMEWORK_LIST_LIMIT + 1)
        )
    ).all()
    truncated = len(rows) > HOMEWORK_LIST_LIMIT
    rows = rows[:HOMEWORK_LIST_LIMIT]
    if not rows:
        return TutorHomeworkList(items=[], truncated=False, limit=HOMEWORK_LIST_LIMIT)

    group_ids = {a.group_id for a, _, _ in rows}
    enrolled = {
        row.group_id: row.members
        for row in (
            await db.execute(
                select(GroupMember.group_id, func.count(GroupMember.id).label("members"))
                .where(GroupMember.group_id.in_(group_ids), not_erasing(GroupMember.student_id))
                .group_by(GroupMember.group_id)
            )
        ).all()
    }
    # Joined through `work_id`, never `assignment_id`: a submission is
    # polymorphic (`API-20`). One attempt per student per work, so a count of
    # rows is a count of students. Only students who are in the class now are
    # tallied, the same set `enrolled_count` counts, so "5 of 3 handed in" cannot
    # happen after someone leaves; the membership join goes through each
    # assignment's own class, since two pieces of work have different members.
    tallies = {
        work_id: (submitted, int(marked))
        for work_id, submitted, marked in (
            await db.execute(
                select(
                    Submission.work_id,
                    func.count(Submission.id),
                    func.coalesce(
                        func.sum(case((Submission.status.in_(SETTLED_STATUSES), 1), else_=0)), 0
                    ),
                )
                .join(Assignment, Assignment.work_id == Submission.work_id)
                .join(
                    GroupMember,
                    (GroupMember.group_id == Assignment.group_id)
                    & (GroupMember.student_id == Submission.student_id),
                )
                .where(
                    Submission.work_id.in_({a.work_id for a, _, _ in rows}),
                    not_erasing(Submission.student_id),
                )
                .group_by(Submission.work_id)
            )
        ).all()
    }
    items = [
        TutorHomeworkRow(
            id=a.id,
            title=a.title,
            status=a.status.value,
            due_at=a.due_at,
            created_at=a.created_at,
            group_id=a.group_id,
            group_name=group_name,
            subject_name=subject_name,
            enrolled_count=enrolled.get(a.group_id, 0),
            submitted_count=tallies.get(a.work_id, (0, 0))[0],
            marked_count=tallies.get(a.work_id, (0, 0))[1],
        )
        for a, group_name, subject_name in rows
    ]
    return TutorHomeworkList(items=items, truncated=truncated, limit=HOMEWORK_LIST_LIMIT)


class _Membership(NamedTuple):
    student_id: int
    group_id: int
    group_name: str
    subject_id: int
    subject_name: str
    joined_at: datetime


class _Homework(NamedTuple):
    group_id: int
    work_id: int
    due_at: datetime | None


def _state(status: SubmissionStatus) -> LastHomeworkState:
    if status in SETTLED_STATUSES:
        return "returned"
    return "to_check" if status in AWAITING_REVIEW else "marking"


async def _newest_homework(
    db: AsyncSession, user: User, memberships: Sequence[_Membership]
) -> dict[int, list[_Homework]]:
    """Each class's homework, newest first, no further back than its first piece
    that is everybody's: one with no due date, or due after the last of them
    joined. Usually that is the newest one, and nobody's last homework is older."""
    last_joined: dict[int, datetime] = {}
    for m in memberships:
        last_joined[m.group_id] = max(m.joined_at, last_joined.get(m.group_id, m.joined_at))
    rows = await db.execute(
        select(Assignment.group_id, Assignment.work_id, Assignment.due_at)
        .join(AssessableWork, AssessableWork.id == Assignment.work_id)
        .where(
            Assignment.group_id.in_(last_joined),
            Assignment.status.in_((AssignmentStatus.published, AssignmentStatus.closed)),
            AssessableWork.organization_id == user.organization_id,
        )
        .order_by(Assignment.created_at.desc(), Assignment.id.desc())
    )
    newest: dict[int, list[_Homework]] = defaultdict(list)
    complete: set[int] = set()
    for homework in map(_Homework._make, rows):
        if homework.group_id in complete:
            continue
        newest[homework.group_id].append(homework)
        if homework.due_at is None or homework.due_at >= last_joined[homework.group_id]:
            complete.add(homework.group_id)
    return newest


async def _last_homework(
    db: AsyncSession,
    user: User,
    memberships: Sequence[_Membership],
    returned: Mapping[int, MarkRow],
) -> dict[tuple[int, int], LastHomework]:
    """The newest homework that is each student's own, by (student, class). One
    that fell due before they joined and was never handed in is not theirs, the
    rule `today_overview.missing_handins` counts by. `returned` holds the marks of
    returned work by submission id."""
    newest = await _newest_homework(db, user, memberships)
    student_ids = {m.student_id for m in memberships}
    work_ids = {homework.work_id for pieces in newest.values() for homework in pieces}
    # Columns, not `Submission` objects, which would load each one's work as well.
    handed_in = {
        (row.work_id, row.student_id): row
        for row in await db.execute(
            select(
                Submission.work_id, Submission.student_id, Submission.id, Submission.status
            ).where(Submission.work_id.in_(work_ids), Submission.student_id.in_(student_ids))
        )
    }
    # A redo deletes the hand-in, so without this the student would read as late.
    redone = {
        (row.work_id, row.student_id)
        for row in await db.execute(
            select(AttemptRedo.work_id, AttemptRedo.student_id).where(
                AttemptRedo.work_id.in_(work_ids),
                AttemptRedo.student_id.in_(student_ids),
                AttemptRedo.organization_id == user.organization_id,
            )
        )
    }

    def about(homework: _Homework, m: _Membership) -> LastHomework | None:
        key = (homework.work_id, m.student_id)
        marks = None
        state: LastHomeworkState
        if (submission := handed_in.get(key)) is not None:
            state = _state(submission.status)
            marks = returned.get(submission.id)
        elif key in redone:
            state = "redo"
        elif homework.due_at is not None and homework.due_at < m.joined_at:
            return None
        else:
            state = "not_handed_in"
        return LastHomework(
            state=state,
            due_at=homework.due_at,
            awarded=marks.final_marks if marks else None,
            available=marks.max_marks if marks else None,
        )

    last: dict[tuple[int, int], LastHomework] = {}
    for m in memberships:
        theirs = (about(homework, m) for homework in newest.get(m.group_id, []))
        if (found := next((h for h in theirs if h is not None), None)) is not None:
            last[(m.student_id, m.group_id)] = found
    return last


async def _parent_states(
    db: AsyncSession, student_ids: Collection[int], organization_id: int
) -> dict[int, Literal["linked", "invited", "none"]]:
    linked = await linked_student_ids(db, student_ids, organization_id)
    invited = await students_with_live_parent_code(db, student_ids, organization_id)
    return {
        i: "linked" if i in linked else "invited" if i in invited else "none" for i in student_ids
    }


async def tutor_students(db: AsyncSession, user: User) -> TutorStudentList:
    """Every student in the caller's classes, once each, by name, at most
    `STUDENT_LIST_LIMIT`, each with the visible classes they sit in and how they
    are doing in each. The cap applies to students, not memberships, so a student
    in two classes is one row and never half a row. Eight queries however many
    students there are (PERF-1).

    A child waiting to be erased stays, unlike everywhere else (`services/erasing`):
    this list is the tutor's only way to the page with the undo on it. Nothing
    about their work or their parent is read, let alone shown."""
    visible = _visible_groups(user)
    students = (
        await db.execute(
            select(
                User.id,
                User.name,
                User.organization_id,
                ErasureRequest.scheduled_for,
                not_erasing(User.id).label("shown"),
            )
            .join(GroupMember, GroupMember.student_id == User.id)
            # At most one is pending per student, so this adds no rows.
            .outerjoin(
                ErasureRequest,
                and_(
                    ErasureRequest.student_id == User.id,
                    ErasureRequest.status == ErasureRequestStatus.pending,
                ),
            )
            .where(GroupMember.group_id.in_(visible), User.role == UserRole.student)
            .group_by(User.id, User.name, User.organization_id, ErasureRequest.scheduled_for)
            .order_by(func.lower(User.name), User.id)
            .limit(STUDENT_LIST_LIMIT + 1)
        )
    ).all()
    truncated = len(students) > STUDENT_LIST_LIMIT
    students = students[:STUDENT_LIST_LIMIT]
    if not students:
        return TutorStudentList(items=[], truncated=False, limit=STUDENT_LIST_LIMIT)

    memberships = [
        _Membership._make(row)
        for row in await db.execute(
            select(
                GroupMember.student_id,
                Group.id,
                Group.name,
                Subject.id,
                Subject.name,
                GroupMember.created_at,
            )
            .join(Group, Group.id == GroupMember.group_id)
            .join(Subject, Subject.id == Group.subject_id)
            .where(
                GroupMember.student_id.in_([s.id for s in students]),
                GroupMember.group_id.in_(visible),
            )
            .order_by(Group.name, Group.id)
        )
    ]
    shown = {s.id for s in students if s.shown}
    theirs = [m for m in memberships if m.student_id in shown]
    marks = await fetch_marked_rows_for(db, {(m.student_id, m.subject_id) for m in theirs})
    returned = {row.submission_id: row for rows in marks.values() for row in rows}
    last = await _last_homework(db, user, theirs, returned)
    # A student of another organization has a page that refuses this caller their
    # parents (`api/students._tutor_student`), so the list does not say either.
    parents = await _parent_states(
        db,
        {s.id for s in students if s.shown and s.organization_id == user.organization_id},
        user.organization_id,
    )

    classes: dict[int, list[TutorStudentClass]] = defaultdict(list)
    for m in memberships:
        rows = marks.get((m.student_id, m.subject_id), [])
        classes[m.student_id].append(
            TutorStudentClass(
                group_id=m.group_id,
                group_name=m.group_name,
                subject_id=m.subject_id,
                subject_name=m.subject_name,
                last_homework=last.get((m.student_id, m.group_id)),
                average=average_marked_work(rows).score,
                recent=recent_percentages(rows, RECENT_MARKS),
            )
        )
    items = [
        TutorStudentRow(
            id=s.id,
            name=s.name,
            classes=classes[s.id],
            parent=parents.get(s.id),
            erasure_scheduled_for=s.scheduled_for,
        )
        for s in students
    ]
    return TutorStudentList(items=items, truncated=truncated, limit=STUDENT_LIST_LIMIT)
