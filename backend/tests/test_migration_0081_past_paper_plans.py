"""Migration 0081 (T-143): `past_paper_plans` and `planned_past_papers`.

Runs on SQLite, which cannot prove Postgres behaviour; CI's up -> down -> up on
Postgres 16 is the check for that (`RISK-3`)."""

import importlib.util
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.operations import Operations
from alembic.runtime.migration import MigrationContext

from app.models import Base
from tests.test_migration_0060_teaching_plans import _shape

PATH = Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0081_past_paper_plans.py"
TABLES = ("past_paper_plans", "planned_past_papers")


@pytest.fixture
def world():
    spec = importlib.util.spec_from_file_location("migration_0081", PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    db = sa.create_engine("sqlite://")
    with db.connect() as conn:
        for table in ("organizations", "groups"):
            conn.execute(sa.text(f"CREATE TABLE {table} (id INTEGER PRIMARY KEY)"))
        module.op = Operations(MigrationContext.configure(conn))
        yield conn, module
    db.dispose()


def _insert_plan(conn, *, group_id=1, every_weeks=1):
    conn.execute(
        sa.text(
            "INSERT INTO past_paper_plans (organization_id, group_id, weekdays, every_weeks, "
            "exam_papers, created_at) VALUES (1, :g, '[0]', :e, '[]', CURRENT_TIMESTAMP)"
        ),
        {"g": group_id, "e": every_weeks},
    )


def test_it_chains_from_0080(world):
    _, module = world
    assert (module.revision, module.down_revision) == ("0081", "0080")


def test_up_down_up(world):
    conn, module = world
    module.upgrade()
    module.downgrade()
    assert not set(TABLES) & set(sa.inspect(conn).get_table_names())
    module.upgrade()
    assert set(TABLES) <= set(sa.inspect(conn).get_table_names())


@pytest.mark.parametrize("table", TABLES)
def test_the_migration_matches_the_model(world, table):
    conn, module = world
    module.upgrade()
    model_db = sa.create_engine("sqlite://")
    with model_db.connect() as model_conn:
        Base.metadata.create_all(model_conn)
        expected = _shape(sa.inspect(model_conn), table)
        # `_shape` leaves foreign key names out; the downgrade of a later change needs them.
        names = {fk["name"] for fk in sa.inspect(model_conn).get_foreign_keys(table)}
    model_db.dispose()
    assert _shape(sa.inspect(conn), table) == expected
    assert {fk["name"] for fk in sa.inspect(conn).get_foreign_keys(table)} == names
    assert None not in names


def test_one_plan_per_class_and_one_to_four_weeks(world):
    conn, module = world
    module.upgrade()
    _insert_plan(conn, every_weeks=4)
    conn.commit()
    for bad in (
        {"group_id": 1},
        {"group_id": 2, "every_weeks": 5},
        {"group_id": 2, "every_weeks": 0},
    ):
        with pytest.raises(sa.exc.IntegrityError):
            _insert_plan(conn, **bad)
        conn.rollback()


def test_one_paper_per_pattern_date(world):
    conn, module = world
    module.upgrade()
    insert = sa.text(
        "INSERT INTO planned_past_papers (plan_id, pattern_date, scheduled_date, exam_paper, "
        "created_at) VALUES (:p, '2027-01-11', '2027-01-12', 'Paper 2', CURRENT_TIMESTAMP)"
    )
    conn.execute(insert, {"p": 1})
    conn.execute(insert, {"p": 2})
    with pytest.raises(sa.exc.IntegrityError):
        conn.execute(insert, {"p": 1})
