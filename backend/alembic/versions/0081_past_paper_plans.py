"""past paper plans: which exam paper a class practises on which day

T-143. Two new tables and nothing else, so a failed deploy cannot strand the
previous code. No backfill: a class that only has a past-paper start date keeps
it in `teaching_plans.past_paper_start_date`, and setup opens with it filled in.

Revision ID: 0081
Revises: 0080
Create Date: 2026-12-26

"""

import sqlalchemy as sa

from alembic import op

revision = "0081"
down_revision = "0080"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "past_paper_plans",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "organization_id",
            sa.Integer(),
            sa.ForeignKey("organizations.id", name="fk_past_paper_plans_organization_id"),
            nullable=False,
        ),
        sa.Column(
            "group_id",
            sa.Integer(),
            sa.ForeignKey("groups.id", ondelete="CASCADE", name="fk_past_paper_plans_group_id"),
            nullable=False,
        ),
        sa.Column("weekdays", sa.JSON(), nullable=False),
        sa.Column("every_weeks", sa.Integer(), nullable=False),
        sa.Column("exam_papers", sa.JSON(), nullable=False),
        sa.Column("last_change", sa.JSON(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("group_id", name="uq_past_paper_plans_group_id"),
        sa.CheckConstraint(
            "every_weeks >= 1 AND every_weeks <= 4", name="ck_past_paper_plans_every_weeks_range"
        ),
    )
    op.create_index("ix_past_paper_plans_organization_id", "past_paper_plans", ["organization_id"])

    op.create_table(
        "planned_past_papers",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "plan_id",
            sa.Integer(),
            sa.ForeignKey(
                "past_paper_plans.id", ondelete="CASCADE", name="fk_planned_past_papers_plan_id"
            ),
            nullable=False,
        ),
        sa.Column("pattern_date", sa.Date(), nullable=False),
        sa.Column("scheduled_date", sa.Date(), nullable=False),
        sa.Column("exam_paper", sa.String(length=80), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "plan_id", "pattern_date", name="uq_planned_past_papers_plan_id_pattern_date"
        ),
    )
    op.create_index(
        "ix_planned_past_papers_plan_id_scheduled_date",
        "planned_past_papers",
        ["plan_id", "scheduled_date"],
    )


def downgrade() -> None:
    op.drop_index("ix_planned_past_papers_plan_id_scheduled_date", table_name="planned_past_papers")
    op.drop_table("planned_past_papers")
    op.drop_index("ix_past_paper_plans_organization_id", table_name="past_paper_plans")
    op.drop_table("past_paper_plans")
