"""A class's past paper plan: its settings and its dates (T-143).

Tutor-only, like the teaching plan its exam dates come from (AV-19).
"""

from collections.abc import Iterator
from contextlib import contextmanager

from fastapi import APIRouter, HTTPException, status

from app.api.deps import DbSession, TutorUser
from app.api.groups import _owned_group
from app.schemas.past_paper_plan import (
    PastPaperPlanIn,
    PastPaperPlanOut,
    PastPaperPlanPreviewOut,
    PlannedPastPaperUpdate,
)
from app.services import past_paper_plan as service
from app.services.teaching_plan import PlanInputError, PlanStateError

router = APIRouter(prefix="/groups/{group_id}/past-paper-plan", tags=["past-paper-plan"])


@contextmanager
def _refusals() -> Iterator[None]:
    try:
        yield
    except service.PlannedPaperNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Past paper not found") from exc
    except PlanInputError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
    except PlanStateError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc


@router.get("", response_model=PastPaperPlanOut)
async def get_past_paper_plan(group_id: int, db: DbSession, user: TutorUser) -> PastPaperPlanOut:
    group = await _owned_group(db, user, group_id)
    return await service.view(db, group)


@router.put("", response_model=PastPaperPlanOut)
async def save_past_paper_plan(
    group_id: int, body: PastPaperPlanIn, db: DbSession, user: TutorUser
) -> PastPaperPlanOut:
    group = await _owned_group(db, user, group_id)
    with _refusals():
        await service.save(db, group, body)
    return await service.view(db, group)


@router.post("/preview", response_model=PastPaperPlanPreviewOut)
async def preview_past_paper_plan(
    group_id: int, body: PastPaperPlanIn, db: DbSession, user: TutorUser
) -> PastPaperPlanPreviewOut:
    """The dates this body would give, for the setup screen to show as the tutor
    changes it. Stores nothing."""
    group = await _owned_group(db, user, group_id)
    with _refusals():
        return await service.preview(db, group, body)


@router.patch("/items/{item_id}", response_model=PastPaperPlanOut)
async def move_planned_past_paper(
    group_id: int, item_id: int, body: PlannedPastPaperUpdate, db: DbSession, user: TutorUser
) -> PastPaperPlanOut:
    """Move one past paper to another day. No other date changes."""
    group = await _owned_group(db, user, group_id)
    with _refusals():
        await service.move(db, group, item_id, body.scheduled_date)
    return await service.view(db, group)
