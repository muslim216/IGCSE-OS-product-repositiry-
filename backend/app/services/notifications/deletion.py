"""A parent asked to delete their child's data: which tutors that concerns (T-131).

Asked in four places that must agree: when the message is queued (`triggers`),
again when it is sent (`service`), for the line in the bell (`services/activity`)
and by the wipe, which removes the messages (`services/erasure`). This module
never imports `services/erasure`, which imports `triggers`.
"""

from collections.abc import Sequence
from typing import Any

from sqlalchemy import ColumnElement, exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    ErasureRequest,
    ErasureRequesterRole,
    ErasureRequestStatus,
    Group,
    GroupMember,
    User,
    UserRole,
)
from app.services.groups import live_classes_taught_by

_PREFIX = "deletion_requested"


def message_key(request_id: int, tutor_id: int) -> str:
    """Names the request, not the day: asked, undone and asked again is a second
    message, however soon."""
    return f"{_PREFIX}:{request_id}:{tutor_id}"


def request_id_of(key: str) -> int | None:
    prefix, _, rest = key.partition(":")
    request_id = rest.partition(":")[0]
    return int(request_id) if prefix == _PREFIX and request_id.isdigit() else None


def undo_path(student_id: int) -> str:
    """The child's page, open where the undo is. `#delete-data` is the id in
    `AboutTab.tsx`: without it the undo is a long way down the page."""
    return f"/tutor/students/{student_id}?tab=about#delete-data"


def waiting_and_asked_by_a_parent() -> tuple[ColumnElement[bool], ...]:
    """Conditions on `ErasureRequest`. A tutor's or an admin's own request is not
    news to the people who would be told."""
    return (
        ErasureRequest.status == ErasureRequestStatus.pending,
        ErasureRequest.requested_role == ErasureRequesterRole.parent,
    )


def child_is_taught_by(tutor_id: Any) -> ColumnElement[bool]:
    """Whether this tutor (an id, or a column of them) has a live class, in the
    child's own organization, that the request's child is in. EXISTS, not a join:
    a child in two of the tutor's classes is one request, not two."""
    return exists().where(
        GroupMember.student_id == ErasureRequest.student_id,
        Group.id == GroupMember.group_id,
        Group.organization_id == ErasureRequest.organization_id,
        *live_classes_taught_by(tutor_id),
    )


async def tutors_to_tell(session: AsyncSession, request_id: int) -> Sequence[User]:
    """The tutors who could undo this request, or nobody once it is not waiting."""
    return (
        await session.scalars(
            select(User)
            .join(ErasureRequest, ErasureRequest.organization_id == User.organization_id)
            .where(
                ErasureRequest.id == request_id,
                *waiting_and_asked_by_a_parent(),
                # An admin can own a class; the bell is where they see it.
                User.role == UserRole.tutor,
                child_is_taught_by(User.id),
            )
            .order_by(User.id)
        )
    ).all()


async def still_wanted(session: AsyncSession, key: str, recipient: User) -> bool:
    """Asked again as the message goes out: the request may have been undone, or
    the tutor may have stopped teaching the child, since it was queued."""
    request_id = request_id_of(key)
    if request_id is None:
        return False
    return recipient.id in {t.id for t in await tutors_to_tell(session, request_id)}
