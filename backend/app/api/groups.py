from datetime import date, datetime, timezone

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload

from app.api.analytics import group_analytics
from app.api.deps import CurrentUser, DbSession, TutorUser, assert_tutor, owned_subject
from app.db import release_connection
from app.models import (
    AiFeature,
    Group,
    GroupMember,
    GroupRemoval,
    Invite,
    InviteKind,
    ScheduleSlot,
    User,
    UserRole,
)
from app.schemas.auth import UserOut
from app.schemas.class_report import ClassReport
from app.schemas.groups import (
    ClassBrief,
    GroupCreate,
    GroupDetail,
    GroupOut,
    GroupUpdate,
    InviteOut,
    MemberAdd,
    RemovedStudentOut,
    ScheduleSlotCreate,
    ScheduleSlotOut,
    StudentCreate,
    StudentPasswordReset,
    SubjectOut,
    TaughtBeforeOut,
    TaughtBeforeUpdate,
)
from app.security import hash_password_async
from app.services import taught_before
from app.services.ai import (
    AICallFailedError,
    AIUnavailableError,
    record_usage,
    text_complete,
)
from app.services.class_report import FutureSince, build_class_report
from app.services.groups import summaries as group_summaries
from app.services.invites import build_invite, revoke_live_join_links
from app.services.narrative import enqueue_narratives_for_group
from app.services.teaching_plan import PlanInputError

router = APIRouter(prefix="/groups", tags=["groups"])


async def _owned_group(db, user: User, group_id: int) -> Group:
    assert_tutor(user)
    group = await db.get(Group, group_id, options=[selectinload(Group.subject)])
    # The organization check binds first and applies to admins too: an admin has
    # wider reach inside their organization, not across organizations (`SEC-7`).
    if (
        group is None
        or group.deleted_at is not None
        or group.organization_id != user.organization_id
        or (group.tutor_id != user.id and user.role != UserRole.admin)
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Group not found")
    return group


@router.get("/{group_id}/report", response_model=ClassReport)
async def class_report(
    group_id: int, db: DbSession, user: TutorUser, since: date | None = None
) -> ClassReport:
    """The tutor's class report (task 8.6). `since` opens the mistake-pattern
    window only; the default is the last four weeks."""
    group = await _owned_group(db, user, group_id)
    try:
        return await build_class_report(db, group, now=datetime.now(timezone.utc), since=since)
    except FutureSince:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "since cannot be in the future"
        ) from None


@router.get("/{group_id}/taught-before", response_model=TaughtBeforeOut)
async def get_taught_before(group_id: int, db: DbSession, user: TutorUser) -> TaughtBeforeOut:
    """Where the class was up to before Avora (task 9.1b)."""
    group = await _owned_group(db, user, group_id)
    result = await taught_before.get_taught_before(db, group)
    coverage = await taught_before.class_coverage(db, group)
    return TaughtBeforeOut(
        answered=result.answered,
        answered_at=result.answered_at,
        topic_ids=result.topic_ids,
        taught_in_lessons=sorted(coverage.from_lessons),
    )


@router.put("/{group_id}/taught-before", response_model=TaughtBeforeOut)
async def set_taught_before(
    group_id: int, body: TaughtBeforeUpdate, db: DbSession, user: TutorUser
) -> TaughtBeforeOut:
    """Replace the class's taught-before topics. An empty list is an answer too:
    "starting fresh"."""
    group = await _owned_group(db, user, group_id)
    try:
        result = await taught_before.replace_taught_before(
            db, group=group, user=user, topic_ids=body.topic_ids
        )
    except PlanInputError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
    coverage = await taught_before.class_coverage(db, group)
    return TaughtBeforeOut(
        answered=result.answered,
        answered_at=result.answered_at,
        topic_ids=result.topic_ids,
        taught_in_lessons=sorted(coverage.from_lessons),
    )


@router.post("", response_model=GroupOut, status_code=status.HTTP_201_CREATED)
async def create_group(body: GroupCreate, db: DbSession, user: TutorUser) -> GroupOut:
    subject = await owned_subject(db, body.subject_id, user)
    group = Group(
        organization_id=user.organization_id,
        tutor_id=user.id,
        subject_id=subject.id,
        name=body.name,
    )
    db.add(group)
    await db.commit()
    return GroupOut(id=group.id, name=group.name, subject=SubjectOut.model_validate(subject))


@router.get("", response_model=list[GroupOut])
async def list_groups(db: DbSession, user: TutorUser) -> list[GroupOut]:
    groups = (
        await db.scalars(
            select(Group)
            .where(Group.tutor_id == user.id, Group.deleted_at.is_(None))
            .options(selectinload(Group.subject))
            .order_by(Group.created_at)
        )
    ).all()
    summaries = await group_summaries(db, [g.id for g in groups])
    return [
        GroupOut(
            id=g.id,
            name=g.name,
            subject=SubjectOut.model_validate(g.subject),
            **summaries[g.id].model_dump(),
        )
        for g in groups
    ]


@router.get("/{group_id}", response_model=GroupDetail)
async def group_detail(group_id: int, db: DbSession, user: CurrentUser) -> GroupDetail:
    group = await _owned_group(db, user, group_id)
    members = (
        await db.scalars(
            select(User)
            .join(GroupMember, GroupMember.student_id == User.id)
            # A child waiting to be erased drops out of the class at once (P-3).
            .where(
                GroupMember.group_id == group.id,
                User.erasure_requested_at.is_(None),
                User.deleted_at.is_(None),
            )
            .order_by(User.name)
        )
    ).all()
    summaries = await group_summaries(db, [group.id])
    return GroupDetail(
        id=group.id,
        name=group.name,
        subject=SubjectOut.model_validate(group.subject),
        members=[UserOut.model_validate(m) for m in members],
        **summaries[group.id].model_dump(),
    )


@router.patch("/{group_id}", response_model=GroupOut)
async def update_group(
    group_id: int, body: GroupUpdate, db: DbSession, user: CurrentUser
) -> GroupOut:
    group = await _owned_group(db, user, group_id)
    group.name = body.name
    await db.commit()
    return GroupOut(id=group.id, name=group.name, subject=SubjectOut.model_validate(group.subject))


@router.delete("/{group_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_group(group_id: int, db: DbSession, user: TutorUser) -> None:
    """Delete a class: it disappears and stops sending, the students' record stays.

    Soft, never `db.delete(group)`: see the note on `models.groups.Group`. A second
    call is a 404 because `_owned_group` no longer finds it.
    """
    group = await _owned_group(db, user, group_id)
    group.deleted_at = datetime.now(timezone.utc)
    group.deleted_by_id = user.id
    await db.commit()


@router.get("/{group_id}/invites")
async def list_live_invites(group_id: int, db: DbSession, user: TutorUser) -> list[InviteOut]:
    """The class's live join links (at most one, since a new link revokes the old)."""
    group = await _owned_group(db, user, group_id)
    invites = (
        await db.scalars(
            select(Invite)
            .where(
                Invite.group_id == group.id,
                Invite.kind == InviteKind.student_join,
                Invite.expires_at > datetime.now(timezone.utc),
            )
            .order_by(Invite.id.desc())
        )
    ).all()
    return [InviteOut(code=i.code, kind=i.kind.value, expires_at=i.expires_at) for i in invites]


@router.post("/{group_id}/invites", response_model=InviteOut, status_code=status.HTTP_201_CREATED)
async def create_invite(group_id: int, db: DbSession, user: TutorUser) -> InviteOut:
    group = await _owned_group(db, user, group_id)
    # One live link per class: making a new one switches the old one off.
    await revoke_live_join_links(db, group.id)
    invite = build_invite(InviteKind.student_join, created_by_id=user.id, group_id=group.id)
    db.add(invite)
    await db.commit()
    return InviteOut(code=invite.code, kind=invite.kind.value, expires_at=invite.expires_at)


@router.delete("/{group_id}/invites", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_invites(group_id: int, db: DbSession, user: TutorUser) -> None:
    """Switch the class's join link off. Safe to repeat."""
    group = await _owned_group(db, user, group_id)
    await revoke_live_join_links(db, group.id)
    await db.commit()


async def _clear_removal(db, group_id: int, student_id: int) -> None:
    """Every path that puts a student into a class clears a stale removal (GH-1)."""
    await db.execute(
        delete(GroupRemoval).where(
            GroupRemoval.group_id == group_id, GroupRemoval.user_id == student_id
        )
    )


@router.get("/{group_id}/removals")
async def list_removals(group_id: int, db: DbSession, user: TutorUser) -> list[RemovedStudentOut]:
    """Students removed from this class who cannot rejoin by link."""
    group = await _owned_group(db, user, group_id)
    rows = (
        await db.execute(
            select(User.id, User.name, GroupRemoval.removed_at)
            .join(GroupRemoval, GroupRemoval.user_id == User.id)
            .where(
                GroupRemoval.group_id == group.id,
                GroupRemoval.organization_id == group.organization_id,
            )
            .order_by(GroupRemoval.removed_at.desc(), GroupRemoval.id.desc())
        )
    ).all()
    return [RemovedStudentOut(id=r.id, name=r.name, removed_at=r.removed_at) for r in rows]


@router.post("/{group_id}/members", status_code=status.HTTP_204_NO_CONTENT)
async def add_member(group_id: int, body: MemberAdd, db: DbSession, user: TutorUser) -> None:
    """Add an existing student of this organization to the class. This is the only
    way back in after a removal, and it clears the removal."""
    group = await _owned_group(db, user, group_id)
    student = await db.get(User, body.student_id)
    if (
        student is None
        or student.role != UserRole.student
        or student.organization_id != user.organization_id
        # Not back into a class while waiting to be erased, or once wiped (P-3).
        or student.erasure_requested_at is not None
        or student.deleted_at is not None
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Student not found")
    await _clear_removal(db, group.id, student.id)
    already = await db.scalar(
        select(GroupMember.id).where(
            GroupMember.group_id == group.id, GroupMember.student_id == student.id
        )
    )
    if already is None:
        db.add(GroupMember(group_id=group.id, student_id=student.id))
    try:
        await db.commit()
    except IntegrityError:
        # A concurrent add won the unique pair: the student is in, which is the goal.
        await db.rollback()
        await _clear_removal(db, group.id, student.id)
        await db.commit()


@router.delete("/{group_id}/members/{student_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_member(group_id: int, student_id: int, db: DbSession, user: TutorUser) -> None:
    group = await _owned_group(db, user, group_id)
    member = await db.scalar(
        select(GroupMember).where(
            GroupMember.group_id == group.id, GroupMember.student_id == student_id
        )
    )
    if member is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Student is not in this group")
    await db.delete(member)
    already_removed = await db.scalar(
        select(GroupRemoval.id).where(
            GroupRemoval.group_id == group.id, GroupRemoval.user_id == student_id
        )
    )
    if already_removed is None:
        db.add(
            GroupRemoval(
                organization_id=group.organization_id,
                group_id=group.id,
                user_id=student_id,
                removed_at=datetime.now(timezone.utc),
            )
        )
    try:
        await db.commit()
    except IntegrityError:
        # A concurrent removal recorded it first: the removal stands.
        await db.rollback()


@router.post("/{group_id}/students", response_model=UserOut, status_code=status.HTTP_201_CREATED)
async def create_student_account(
    group_id: int, body: StudentCreate, db: DbSession, user: TutorUser
) -> UserOut:
    """Create a username-only account for a student without email, and add them to the group."""
    group = await _owned_group(db, user, group_id)
    username = body.username.lower()
    existing = await db.scalar(select(User).where(func.lower(User.username) == username))
    if existing is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "This username is already taken")
    student = User(
        username=username,
        password_hash=await hash_password_async(body.password),
        role=UserRole.student,
        name=body.name,
        created_by_id=user.id,
        organization_id=user.organization_id,
    )
    db.add(student)
    await db.flush()
    await _clear_removal(db, group.id, student.id)
    db.add(GroupMember(group_id=group.id, student_id=student.id))
    await db.commit()
    return UserOut.model_validate(student)


@router.post(
    "/{group_id}/students/{student_id}/reset-password", status_code=status.HTTP_204_NO_CONTENT
)
async def reset_student_password(
    group_id: int, student_id: int, body: StudentPasswordReset, db: DbSession, user: CurrentUser
) -> None:
    """Tutors can reset passwords for username-only accounts of students in their groups.

    A reset is how a tutor evicts whoever else has been using a shared or stolen
    account, so it revokes every token that account already holds — otherwise the
    old refresh token keeps minting access tokens for its full 30 days and the
    new password changes nothing for the attacker.
    """
    group = await _owned_group(db, user, group_id)
    member = await db.scalar(
        select(GroupMember).where(
            GroupMember.group_id == group.id, GroupMember.student_id == student_id
        )
    )
    student = await db.get(User, student_id) if member is not None else None
    # Only the organization the account belongs to may take it over: a class
    # elsewhere is not enough, or another workspace's tutor could reset a child's
    # password and lock out the tutor who made the account. 404 like a stranger,
    # so the id says nothing (`API-7`).
    if member is None or student is None or student.organization_id != user.organization_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Student is not in this group")
    if student.email is not None:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Password resets are only available for accounts without an email address",
        )
    student.password_hash = await hash_password_async(body.password)
    student.token_version += 1
    await db.commit()


@router.post(
    "/{group_id}/lessons", response_model=ScheduleSlotOut, status_code=status.HTTP_201_CREATED
)
async def create_schedule_slot(
    group_id: int, body: ScheduleSlotCreate, db: DbSession, user: CurrentUser
) -> ScheduleSlotOut:
    group = await _owned_group(db, user, group_id)
    slot = ScheduleSlot(
        group_id=group.id,
        weekday=body.weekday,
        start_time=body.start_time,
        duration_min=body.duration_min,
        title=body.title,
    )
    db.add(slot)
    await db.commit()
    return ScheduleSlotOut.model_validate(slot)


@router.get("/{group_id}/lessons", response_model=list[ScheduleSlotOut])
async def list_schedule_slots(
    group_id: int, db: DbSession, user: CurrentUser
) -> list[ScheduleSlotOut]:
    group = await _owned_group(db, user, group_id)
    slots = (
        await db.scalars(
            select(ScheduleSlot)
            .where(ScheduleSlot.group_id == group.id)
            .order_by(ScheduleSlot.weekday, ScheduleSlot.start_time)
        )
    ).all()
    return [ScheduleSlotOut.model_validate(slot) for slot in slots]


@router.post("/{group_id}/brief", response_model=ClassBrief)
async def class_brief(group_id: int, db: DbSession, user: CurrentUser) -> ClassBrief:
    """A short AI-written note to jog the tutor's memory before a lesson,
    grounded in the group's weakest topics. Basic version: no learning-style
    detection or multi-year trends yet."""
    group = await _owned_group(db, user, group_id)
    analytics = await group_analytics(group_id, db, user)

    if not analytics.weak_topics and not analytics.weak_students:
        return ClassBrief(
            brief="Not enough evidence yet to write a brief for this class — "
            "once homework or mocks are marked, a summary will appear here."
        )

    # The handler contributes only grounding data. Every instruction — including
    # the D3 rule on naming a learner and the data-not-instructions posture —
    # lives in the class_brief system prompt (services/prompts.py), so a wording
    # change is one versioned edit there, not a scatter across call sites (AI-6).
    weak_topics_text = "\n".join(
        f"- {t.topic_title} ({t.topic_code}): avg {t.avg_score}% across {t.student_count} students"
        + (
            " (includes the tutor's starting estimate, not marked work)"
            if t.includes_tutor_estimate
            else ""
        )
        for t in analytics.weak_topics[:5]
    )
    weak_students_text = "\n".join(
        f"- {s.student_name}: {s.score}% overall" for s in analytics.weak_students[:5]
    )

    prompt = (
        f"Class: {group.name} ({group.subject.name if group.subject else ''})\n\n"
        f"Weakest topics across the class:\n{weak_topics_text or '(none yet)'}\n\n"
        f"Learners with the lowest overall readiness:\n{weak_students_text or '(none yet)'}"
    )
    # A request handler too: the class brief's model call must not hold one of
    # the pool's connections for its whole length.
    await release_connection(db)
    try:
        response = await text_complete(
            organization_id=group.organization_id,
            surface="class_brief",
            prompt=prompt,
            max_tokens=400,
        )
    except (AIUnavailableError, AICallFailedError) as exc:
        # Two different things with one answer for the tutor: the AI is not
        # configured, or it was asked and gave nothing usable (timed out, cut
        # off, declined). Both are "try again later", with the plain message.
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(exc)) from exc
    await record_usage(
        db,
        response,
        organization_id=group.organization_id,
        tutor_id=group.tutor_id,
        student_id=None,
        feature=AiFeature.report,
    )
    # "Prepare again" also refreshes the stored narratives for this class — the
    # tutor's own paragraph and the parent paragraph for each learner in it. Per
    # D2 there is no approval step, so a tutor who reads something wrong
    # regenerates it rather than approving it: a correction after the fact, not a
    # gate. It adds no state to the row and no obligation on the tutor.
    await enqueue_narratives_for_group(db, group.id)
    await db.commit()
    return ClassBrief(brief=response.text.strip())


@router.delete("/{group_id}/lessons/{slot_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_schedule_slot(
    group_id: int, slot_id: int, db: DbSession, user: CurrentUser
) -> None:
    group = await _owned_group(db, user, group_id)
    slot = await db.scalar(
        select(ScheduleSlot).where(ScheduleSlot.id == slot_id, ScheduleSlot.group_id == group.id)
    )
    if slot is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Lesson not found")
    await db.delete(slot)
    await db.commit()
