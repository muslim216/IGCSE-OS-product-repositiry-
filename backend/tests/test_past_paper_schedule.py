"""T-143: the date rules of the past paper plan. Pure, so no database (`BE-4`).

Dates are fixed: 2027-01-11 is a Monday."""

from datetime import date, timedelta

import pytest

from app.services.past_paper_schedule import (
    MAX_PLANNED,
    ExamPaper,
    MoveRefused,
    NamedBreak,
    Pattern,
    PlannedPaper,
    check_move,
    due_date,
    lay_out,
    next_paper,
    pattern_dates,
    start_options,
)

MON = date(2027, 1, 11)
P2 = ExamPaper("Paper 2", date(2027, 5, 4))
P4 = ExamPaper("Paper 4", date(2027, 5, 12))
P6 = ExamPaper("Paper 6", date(2027, 5, 20), ticked=False)
PAPERS = (P2, P4, P6)
WEEKLY = Pattern(MON, (0,), 1)
BEFORE = date(2027, 1, 1)


def w(n: int, start: date = MON) -> date:
    return start + timedelta(weeks=n)


def plan(existing=(), pattern=WEEKLY, papers=PAPERS, breaks=(), moves=None, today=BEFORE, **kw):
    return lay_out(existing, pattern, papers, breaks, moves or {}, today, **kw)


def names(layout):
    return [r.exam_paper for r in layout.rows]


def by_day(layout):
    return {r.pattern_date: r for r in layout.rows}


# --- pattern_dates -------------------------------------------------------------


def test_weekly_dates_run_from_the_start_to_the_day_before_the_end():
    assert pattern_dates(MON, w(3), (0,), 1) == [MON, w(1), w(2)]


def test_a_start_in_the_middle_of_a_week_begins_on_the_next_chosen_day():
    assert pattern_dates(date(2027, 1, 13), w(3), (0, 3), 1)[:3] == [
        date(2027, 1, 14),
        w(1),
        date(2027, 1, 21),
    ]


@pytest.mark.parametrize("every", [2, 3, 4])
def test_every_n_weeks_across_a_new_year_and_a_break(every):
    start = date(2026, 11, 30)  # a Monday
    winter = NamedBreak(date(2026, 12, 19), date(2027, 1, 3), "Winter")
    got = pattern_dates(start, date(2027, 5, 4), (0, 2), every, (winter,))
    expected = []
    for n in range(0, 40, every):  # whole weeks counted from the Monday of the start
        for offset in (0, 2):
            day = w(n, start) + timedelta(days=offset)
            if day < date(2027, 5, 4) and not winter.start <= day <= winter.end:
                expected.append(day)
    assert got == expected
    assert any(d.year == 2026 for d in got)
    assert any(d.year == 2027 for d in got)


def test_both_ends_of_a_break_are_off_and_the_days_beside_it_are_on():
    brk = NamedBreak(w(1), w(2), "Trip")
    assert pattern_dates(MON, w(5), (0,), 1, (brk,)) == [MON, w(3), w(4)]


# --- next_paper ----------------------------------------------------------------


def test_papers_take_turns_in_calendar_order_and_skip_the_unticked():
    assert next_paper(PAPERS, None, MON) == "Paper 2"
    assert next_paper(PAPERS, "Paper 2", MON) == "Paper 4"
    assert next_paper(PAPERS, "Paper 4", MON) == "Paper 2"
    # The turn goes on from an unticked paper's own place in the calendar.
    three = (P2, ExamPaper("Paper 4", P4.exam_date, ticked=False), ExamPaper("X", date(2027, 6, 1)))
    assert next_paper(three, "Paper 4", MON) == "X"


def test_a_paper_is_skipped_from_its_exam_day_on():
    assert next_paper(PAPERS, "Paper 4", P2.exam_date - timedelta(days=1)) == "Paper 2"
    assert next_paper(PAPERS, "Paper 4", P2.exam_date) == "Paper 4"
    assert next_paper(PAPERS, "Paper 2", P4.exam_date) is None
    assert next_paper((), None, MON) is None


# --- due_date ------------------------------------------------------------------


def test_due_six_days_later_but_never_on_or_after_the_exam():
    assert due_date(MON, P2.exam_date) == date(2027, 1, 17)
    assert due_date(date(2027, 5, 3), P2.exam_date) == date(2027, 5, 3)
    assert due_date(date(2027, 4, 30), P2.exam_date) == date(2027, 5, 3)
    assert due_date(MON, None) == date(2027, 1, 17)
    # An exam later moved to before the paper went out never makes it due before it was set.
    assert due_date(MON, date(2027, 1, 5)) == MON


# --- lay_out -------------------------------------------------------------------


def test_a_new_plan_deals_the_ticked_papers_in_turn_up_to_the_last_exam():
    layout = plan()
    assert layout.rows[0] == PlannedPaper(MON, MON, "Paper 2")
    assert names(layout)[:4] == ["Paper 2", "Paper 4", "Paper 2", "Paper 4"]
    # Paper 2 is on 4 May, so the last Monday, 10 May, is Paper 4 whoever's turn it is.
    assert layout.rows[-1] == PlannedPaper(date(2027, 5, 10), date(2027, 5, 10), "Paper 4")
    assert len(layout.rows) == 18
    assert "Paper 6" not in names(layout)


def test_one_papers_exam_passing_mid_plan_leaves_the_other_every_week():
    papers = (ExamPaper("A", w(2)), ExamPaper("B", w(6)))
    assert names(plan(papers=papers)) == ["A", "B", "B", "B", "B", "B"]


def test_laying_out_twice_changes_nothing():
    first = plan(moves={w(2): w(2) + timedelta(days=2)})
    again = plan(existing=first.rows)
    assert again.rows == first.rows
    assert again.moves_dropped == 0
    assert again.undone_moves == ()


def test_dates_up_to_today_are_the_record_whatever_changes():
    first = plan()
    today = w(2)
    changed = plan(
        existing=first.rows,
        pattern=Pattern(MON, (2,), 2),
        saved_pattern=WEEKLY,
        papers=(ExamPaper("Paper 2", P2.exam_date, ticked=False), P4, P6),
        today=today,
    )
    assert changed.rows[:3] == first.rows[:3]
    assert all(r.pattern_date > today for r in changed.rows[3:])
    assert {r.exam_paper for r in changed.rows[3:]} == {"Paper 4"}


def test_saving_later_still_counts_the_weeks_from_the_start():
    fortnightly = Pattern(MON, (0,), 2)
    late = plan(pattern=fortnightly, today=w(1))
    assert [r.pattern_date for r in late.rows][:2] == [w(2), w(4)]


def test_a_day_whose_paper_was_moved_forward_and_went_out_is_never_used_twice():
    # Week 3's paper was moved to week 1 and has gone out: week 3 has no second one.
    out = PlannedPaper(w(3), w(1), "Paper 4")
    layout = plan(existing=(out,), today=w(2))
    assert [r for r in layout.rows if r.pattern_date == w(3)] == [out]


def test_moving_one_date_changes_no_other_row():
    before, after = plan(), plan(moves={w(1): w(5) + timedelta(days=1)})
    assert by_day(after)[w(1)] == PlannedPaper(w(1), w(5) + timedelta(days=1), "Paper 4")
    assert {d: r for d, r in by_day(after).items() if d != w(1)} == {
        d: r for d, r in by_day(before).items() if d != w(1)
    }
    assert by_day(after)[w(1)].moved
    assert not by_day(after)[w(2)].moved


@pytest.mark.parametrize(
    "pattern",
    [Pattern(MON + timedelta(days=1), (0,), 1), Pattern(MON, (0, 2), 1), Pattern(MON, (0,), 2)],
    ids=["start", "days", "how often"],
)
def test_a_new_pattern_drops_the_moved_dates_and_counts_them(pattern):
    moved = plan(moves={w(2): w(2) + timedelta(days=1), w(4): w(4) + timedelta(days=1)})
    layout = plan(existing=moved.rows, pattern=pattern, saved_pattern=WEEKLY)
    assert layout.moves_dropped == 2
    assert not any(r.moved for r in layout.rows)


def test_a_date_moved_again_with_the_new_pattern_is_not_counted_as_dropped():
    moved = plan(moves={w(2): w(2) + timedelta(days=1), w(4): w(4) + timedelta(days=1)})
    layout = plan(
        existing=moved.rows,
        pattern=Pattern(MON, (0, 2), 1),
        saved_pattern=WEEKLY,
        moves={w(2): w(2) + timedelta(days=3)},
    )
    assert layout.moves_dropped == 1
    assert by_day(layout)[w(2)].scheduled_date == w(2) + timedelta(days=3)


def test_the_same_pattern_keeps_the_moved_dates():
    moved = plan(moves={w(2): w(2) + timedelta(days=1)})
    layout = plan(existing=moved.rows, saved_pattern=WEEKLY)
    assert layout.rows == moved.rows
    assert layout.moves_dropped == 0


def test_unticking_a_paper_keeps_the_moved_date_and_gives_it_the_next_ticked_paper():
    moved = plan(moves={w(1): w(1) + timedelta(days=2), w(2): w(2) + timedelta(days=2)})
    assert by_day(moved)[w(1)].exam_paper == "Paper 4"
    only_2 = (P2, ExamPaper("Paper 4", P4.exam_date, ticked=False), P6)
    layout = plan(existing=moved.rows, papers=only_2)
    assert by_day(layout)[w(1)] == PlannedPaper(w(1), w(1) + timedelta(days=2), "Paper 2")
    assert by_day(layout)[w(2)] == PlannedPaper(w(2), w(2) + timedelta(days=2), "Paper 2")
    assert set(names(layout)) == {"Paper 2"}


def test_ticking_a_paper_keeps_a_moved_rows_own_paper():
    moved = plan(moves={w(1): w(1) + timedelta(days=2)})
    all_three = (P2, P4, ExamPaper("Paper 6", P6.exam_date))
    layout = plan(existing=moved.rows, papers=all_three)
    assert by_day(layout)[w(1)] == by_day(moved)[w(1)]
    assert names(layout)[:5] == ["Paper 2", "Paper 4", "Paper 6", "Paper 2", "Paper 4"]


def test_a_new_break_removes_its_dates_but_a_moved_one_stays():
    moved = plan(moves={w(2): w(4) + timedelta(days=1)})
    brk = NamedBreak(w(2), w(3), "Trip")
    layout = plan(existing=moved.rows, breaks=(brk,))
    assert w(3) not in by_day(layout)
    assert by_day(layout)[w(2)] == by_day(moved)[w(2)]
    assert layout.undone_moves == ()


def test_a_moved_date_whose_own_day_has_passed_stays():
    moved = plan(moves={w(1): w(6) + timedelta(days=1)})
    layout = plan(existing=moved.rows, today=w(3))
    assert by_day(layout)[w(1)] == by_day(moved)[w(1)]


def test_an_exam_moved_to_the_moved_day_puts_the_paper_back_on_its_own_day():
    moved = plan(moves={w(2): w(5)})
    assert by_day(moved)[w(2)].exam_paper == "Paper 2"
    layout = plan(existing=moved.rows, papers=(ExamPaper("Paper 2", w(5)), P4, P6))
    assert by_day(layout)[w(2)] == PlannedPaper(w(2), w(2), "Paper 2")
    (undone,) = layout.undone_moves
    assert (undone.exam_paper, undone.moved_date, undone.new_date) == ("Paper 2", w(5), w(2))


def test_an_exam_moved_the_day_after_the_moved_day_leaves_it():
    moved = plan(moves={w(2): w(5)})
    papers = (ExamPaper("Paper 2", w(5) + timedelta(days=1)), P4, P6)
    assert by_day(plan(existing=moved.rows, papers=papers))[w(2)].scheduled_date == w(5)


def test_a_moved_paper_is_removed_when_its_own_day_no_longer_fits_either():
    moved = plan(moves={w(2): w(5)})
    brk = NamedBreak(w(2), w(2), "Trip")
    layout = plan(existing=moved.rows, papers=(ExamPaper("Paper 2", w(5)), P4, P6), breaks=(brk,))
    assert w(2) not in by_day(layout)
    (undone,) = layout.undone_moves
    assert undone.new_date is None


def test_no_ticked_paper_left_removes_what_is_ahead_and_keeps_the_record():
    moved = plan(moves={w(4): w(5) + timedelta(days=1)})
    none = tuple(ExamPaper(p.name, p.exam_date, ticked=False) for p in PAPERS)
    layout = plan(existing=moved.rows, papers=none, today=w(1))
    assert layout.rows == moved.rows[:2]


# --- moves ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("target", "today", "says"),
    [
        (P4.exam_date, BEFORE, "Paper 4 is on 12 May. Pick a day before it."),
        (P4.exam_date + timedelta(days=9), BEFORE, "Paper 4 is on 12 May. Pick a day before it."),
        (MON - timedelta(days=1), BEFORE, "Past papers start on 11 January. Pick that day or"),
        (MON, MON + timedelta(days=1), "Pick today or a later day."),
    ],
)
def test_a_move_outside_the_plan_is_refused_in_plain_words(target, today, says):
    moves = {w(1): target}
    with pytest.raises(MoveRefused, match=says):
        plan(moves=moves, today=today)


def test_a_mistyped_year_is_refused_even_when_there_is_no_exam_to_stop_at():
    row = PlannedPaper(w(1), w(1), "Paper 9")
    mistyped = date(9999, 12, 31)
    with pytest.raises(MoveRefused, match="too far away"):
        check_move(row, mistyped, None, MON, BEFORE, in_pattern=True)
    check_move(row, w(60), None, MON, BEFORE, in_pattern=True)


def test_the_day_before_the_exam_the_start_and_today_are_all_allowed():
    for target, today in ((P4.exam_date - timedelta(days=1), BEFORE), (MON, BEFORE), (MON, MON)):
        assert by_day(plan(moves={w(1): target}, today=today))[w(1)].scheduled_date == target


def test_a_move_for_a_day_the_plan_does_not_have_is_refused():
    moves = {w(1) + timedelta(days=1): w(2)}
    with pytest.raises(MoveRefused, match="The dates have changed"):
        plan(moves=moves)


def test_sending_a_saved_move_again_is_not_a_new_move():
    moved = plan(moves={w(1): w(1) + timedelta(days=2)})
    # The day the paper was moved to has passed, so as a new move it would be refused.
    today = w(1) + timedelta(days=3)
    layout = plan(existing=moved.rows, moves={w(1): w(1) + timedelta(days=2)}, today=today)
    assert by_day(layout)[w(1)] == by_day(moved)[w(1)]


def test_moving_back_to_its_own_day_undoes_a_move_unless_that_day_is_now_a_break():
    row = PlannedPaper(w(2), w(3) + timedelta(days=1), "Paper 2")
    own_day = w(2)
    check_move(row, own_day, P2.exam_date, MON, BEFORE, in_pattern=True)
    with pytest.raises(MoveRefused, match="That day is not in the plan any more"):
        check_move(row, own_day, P2.exam_date, MON, BEFORE, in_pattern=False)


# --- the limit -----------------------------------------------------------------


def _daily(days: int):
    papers = (ExamPaper("Paper 2", MON + timedelta(days=days)),)
    return plan(pattern=Pattern(MON, tuple(range(7)), 1), papers=papers)


def test_two_hundred_fit_and_the_next_does_not():
    assert MAX_PLANNED == 200
    full, over = _daily(200), _daily(201)
    assert (len(full.rows), full.over_limit) == (200, False)
    assert (len(over.rows), over.over_limit) == (200, True)


def test_a_date_typed_centuries_away_is_over_the_limit_without_walking_every_day():
    papers = (ExamPaper("Paper 2", date(9999, 12, 31)),)
    layout = plan(pattern=Pattern(MON, (0,), 4), papers=papers)
    # Five years of every fourth Monday, not two hundred of them.
    assert layout.over_limit
    assert len(layout.rows) == 66


# --- start_options -------------------------------------------------------------

WINTER = NamedBreak(date(2026, 12, 19), date(2027, 1, 3), "Winter break")
SPRING = NamedBreak(date(2027, 4, 3), date(2027, 4, 11), "Spring break")
REVISION = date(2027, 3, 15)


def _options(breaks=(SPRING, WINTER), revision=REVISION, latest=P2.exam_date, today=None):
    found = start_options(breaks, revision, latest, today or date(2026, 12, 1))
    return [(o.kind, o.start_date, o.break_label) for o in found]


def test_the_three_choices_and_their_dates():
    assert _options() == [
        ("after_break", date(2027, 1, 4), "Winter break"),
        ("six_weeks_before_revision", date(2027, 2, 1), None),
        ("revision_start", REVISION, None),
    ]


def test_a_choice_that_is_past_or_has_no_date_behind_it_is_left_out():
    assert _options(breaks=(), revision=None) == []
    assert [o[0] for o in _options(today=date(2027, 2, 2))] == ["revision_start", "after_break"]
    assert _options(today=date(2027, 4, 13)) == []


def test_during_a_break_the_choice_is_the_monday_after_that_break():
    assert _options(revision=None, today=date(2026, 12, 25))[0][1] == date(2027, 1, 4)


def test_a_choice_after_the_first_exam_is_left_out():
    assert _options(latest=date(2027, 1, 3)) == []
