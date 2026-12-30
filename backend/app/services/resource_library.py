from collections import defaultdict
from typing import NamedTuple

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Assignment,
    AssignmentStatus,
    Classified,
    Group,
    GroupResource,
    ResourceKind,
)

#: A hard cap standing in for cursor pagination (API-13): the Library lists the
#: most recent rows and no more, so the response stays bounded (API-12). The order
#: `(created_at desc, id desc)` is already the cursor a later version would page
#: on. The gap, that older material is reachable only through each class's
#: Resources tab, is recorded as a Known Gap.
LIBRARY_RESOURCE_LIMIT = 200


class ClassUse(NamedTuple):
    """One class that has homework set from a classified, and how many times."""

    group_id: int
    group_name: str
    homework_count: int


async def classified_uses(
    db: AsyncSession, *, tutor_id: int, organization_id: int, subject_id: int | None = None
) -> dict[int, list[ClassUse]]:
    """Which of the tutor's own classes set homework from each of their classifieds.

    One grouped query for the whole list, so the cost does not grow with it
    (PERF-1). Homework still being prepared is not a use, and a deleted class is
    not one of theirs to name. The organization binds alongside ownership (SEC-7).
    """
    query = (
        select(Assignment.classified_id, Group.id, Group.name, func.count(Assignment.id))
        .join(Group, Group.id == Assignment.group_id)
        .join(Classified, Classified.id == Assignment.classified_id)
        .where(
            Classified.tutor_id == tutor_id,
            Group.tutor_id == tutor_id,
            Group.organization_id == organization_id,
            Group.deleted_at.is_(None),
            Assignment.status.in_((AssignmentStatus.published, AssignmentStatus.closed)),
        )
        .group_by(Assignment.classified_id, Group.id, Group.name)
        .order_by(Group.name, Group.id)
    )
    if subject_id is not None:
        query = query.where(Classified.subject_id == subject_id)
    uses: defaultdict[int, list[ClassUse]] = defaultdict(list)
    for classified_id, group_id, name, count in (await db.execute(query)).all():
        uses[classified_id].append(ClassUse(group_id, name, count))
    return uses


async def tutor_shared_resources(
    db: AsyncSession, *, tutor_id: int, organization_id: int, kind: ResourceKind | None = None
) -> list[tuple[GroupResource, Group]]:
    """Every file and recording shared with the tutor's own classes, newest first,
    at most `LIBRARY_RESOURCE_LIMIT` of them, each with its class.

    One joined query rather than a per-class loop, so the cost does not grow with
    the number of classes (PERF-1). The organization binds alongside ownership
    (SEC-7), as it does on the per-class routes. `id` breaks a created_at tie so
    the order is stable.
    """
    query = (
        select(GroupResource, Group)
        .join(Group, Group.id == GroupResource.group_id)
        .where(
            Group.tutor_id == tutor_id,
            Group.organization_id == organization_id,
            Group.deleted_at.is_(None),
        )
        .order_by(GroupResource.created_at.desc(), GroupResource.id.desc())
        .limit(LIBRARY_RESOURCE_LIMIT)
    )
    if kind is not None:
        query = query.where(GroupResource.kind == kind)
    return [(r, group) for r, group in (await db.execute(query)).all()]
