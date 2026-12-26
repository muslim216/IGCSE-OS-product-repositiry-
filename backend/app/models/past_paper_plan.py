"""A class's past paper plan: which exam paper is practised on which day (T-143).

It belongs to the class (`Group`), not to its `TeachingPlan`: accepting a new
teaching plan deletes the old `TeachingPlan` row, and anything hung on it would
go at every re-plan. The exam papers, breaks and start date are read from the
*accepted* teaching plan and never copied here. The start date in particular
lives only in `teaching_plans.past_paper_start_date`, where the readiness gate
reads it.

There is no status column on a planned paper. "Set", "due" and "planned" are
worked out from its date, so no job can fail to flip one.
"""

from datetime import date

from sqlalchemy import (
    JSON,
    CheckConstraint,
    Date,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin


class PastPaperPlan(TimestampMixin, Base):
    """One class's settings: the days, how often, and which exam papers."""

    __tablename__ = "past_paper_plans"
    # Declared here as well as in migration 0081 (`DB-12`).
    __table_args__ = (
        UniqueConstraint("group_id", name="uq_past_paper_plans_group_id"),
        CheckConstraint(
            "every_weeks >= 1 AND every_weeks <= 4", name="ck_past_paper_plans_every_weeks_range"
        ),
        Index("ix_past_paper_plans_organization_id", "organization_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int] = mapped_column(
        ForeignKey("organizations.id", name="fk_past_paper_plans_organization_id"), nullable=False
    )
    group_id: Mapped[int] = mapped_column(
        ForeignKey("groups.id", ondelete="CASCADE", name="fk_past_paper_plans_group_id"),
        nullable=False,
    )
    # 0 = Monday .. 6 = Sunday, as in `services/plan_scheduler.py`. Sorted, no repeats.
    weekdays: Mapped[list[int]] = mapped_column(JSON, nullable=False)
    every_weeks: Mapped[int] = mapped_column(Integer, nullable=False)
    # Names from the accepted plan's `teaching_plan_papers`. Empty means none of
    # the papers the tutor ticked is left, and they have to choose again.
    exam_papers: Mapped[list[str]] = mapped_column(JSON, nullable=False)
    # What accepting a new teaching plan last did to these dates, for the tutor to
    # read (`PROD-1`). NULL means nothing to tell. Generic JSON (`DB-7`). Shape:
    #   {"at": ISO-8601 UTC, "dates_added": int, "dates_removed": int,
    #    "undone_moves": [{"exam_paper", "moved_date", "new_date": str | None}],
    #    "papers_gone": [str], "capped": bool}
    last_change: Mapped[dict | None] = mapped_column(JSON, nullable=True)

    # Loaded with the plan: an async session cannot lazy-load.
    items: Mapped[list["PlannedPastPaper"]] = relationship(
        back_populates="plan",
        order_by="PlannedPastPaper.pattern_date",
        cascade="all, delete-orphan",
        lazy="selectin",
    )


class PlannedPastPaper(TimestampMixin, Base):
    """One date in the plan. Tenancy is scoped through its plan (`DB-2`)."""

    __tablename__ = "planned_past_papers"
    # Declared here as well as in migration 0081 (`DB-12`).
    __table_args__ = (
        UniqueConstraint(
            "plan_id", "pattern_date", name="uq_planned_past_papers_plan_id_pattern_date"
        ),
        Index("ix_planned_past_papers_plan_id_scheduled_date", "plan_id", "scheduled_date"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    plan_id: Mapped[int] = mapped_column(
        ForeignKey(
            "past_paper_plans.id", ondelete="CASCADE", name="fk_planned_past_papers_plan_id"
        ),
        nullable=False,
    )
    # The day the tutor's days and "how often" gave. The row's identity: it never
    # changes, and the tutor moved the paper exactly when the two dates differ.
    pattern_date: Mapped[date] = mapped_column(Date, nullable=False)
    scheduled_date: Mapped[date] = mapped_column(Date, nullable=False)
    exam_paper: Mapped[str] = mapped_column(String(80), nullable=False)

    plan: Mapped[PastPaperPlan] = relationship(back_populates="items")
