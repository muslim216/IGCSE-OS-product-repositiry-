"""`services/work_version`: the short name for one exact state of a piece of work."""

from datetime import datetime, timedelta, timezone

import pytest

from app.services.work_version import MarkState, work_version

AT = datetime(2026, 12, 1, 9, 30, 0, 123456, tzinfo=timezone.utc)
FIRST = MarkState(1, 2, "Correct.", None, None, None)
SECOND = MarkState(2, None, None, 3, "Good.", None)


def test_it_is_sixteen_hex_characters_and_repeatable():
    version = work_version(7, AT, [FIRST, SECOND])
    assert len(version) == 16
    int(version, 16)
    assert version == work_version(7, AT, [FIRST, SECOND])


def test_the_order_of_the_rows_does_not_matter():
    assert work_version(7, AT, [FIRST, SECOND]) == work_version(7, AT, [SECOND, FIRST])


def test_the_same_moment_in_another_zone_is_the_same_version():
    """Postgres answers with a zone and SQLite without one; both mean UTC."""
    expected = work_version(7, AT, [FIRST])
    assert work_version(7, AT.replace(tzinfo=None), [FIRST]) == expected
    assert work_version(7, AT.astimezone(timezone(timedelta(hours=3))), [FIRST]) == expected


@pytest.mark.parametrize(
    "changed",
    [
        {"question_id": 9},
        {"ai_marks": 1},
        {"ai_marks": 0},
        {"ai_marks": None},
        {"ai_feedback": "Look again."},
        {"final_marks": 0},
        {"final_marks": 2},
        {"final_feedback": ""},
        {"open_remark_id": 4},
    ],
)
def test_every_part_of_a_mark_counts(changed):
    """0 and nothing are different marks, and so are "" and nothing (`PROD-2`)."""
    assert work_version(7, AT, [FIRST._replace(**changed)]) != work_version(7, AT, [FIRST])


def test_the_work_the_hand_in_and_a_new_row_count():
    version = work_version(7, AT, [FIRST])
    assert work_version(8, AT, [FIRST]) != version
    assert work_version(7, AT + timedelta(microseconds=1), [FIRST]) != version
    assert work_version(7, AT, [FIRST, MarkState(2, None, None, None, None, None)]) != version
    assert work_version(7, AT, []) != version


def test_feedback_cannot_be_moved_between_fields():
    one = MarkState(1, None, "a", None, None, None)
    other = MarkState(1, None, None, None, "a", None)
    assert work_version(7, AT, [one]) != work_version(7, AT, [other])
