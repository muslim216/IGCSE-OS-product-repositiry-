"""How a question in a list is told from the others (`services/question_labels.py`)."""

from dataclasses import dataclass

import pytest

from app.models import AssignmentQuestion, MockQuestion, PastPaperQuestion
from app.services.question_labels import (
    LABEL_LENGTH,
    distinct_labels,
    label_agrees,
    look_alikes,
    match_to_questions,
    quoted,
)


@dataclass
class Draft:
    item: int
    number: str


# --- one label against another ----------------------------------------------


@pytest.mark.parametrize(
    ("listed", "answered"),
    [
        ("3", "3"),
        ("3", "Q3"),
        ("Q3", "3"),
        ("3", "q.3"),
        ("3", "Qu 3"),
        ("3", "Ques. 3"),
        ("3", "QUESTION 3:"),
        ("3", " 3. "),
        ("3", "03"),
        ("3", "\uff13"),  # a full-width 3
        ("3(a)(i)", "3ai"),
        ("3(a)(i)", "Q3 a i"),
        ("3b", "3 (B)"),
        ("3.1", "3-1"),
        ("3.1", "Q3.01"),
        # A repeat we suffixed, answered as listed or as printed.
        ("1 (2)", "1 (2)"),
        ("1 (2)", "1"),
        ("3a (12)", "Q3(a)"),
        # Nothing but a prefix, or nothing but punctuation.
        ("Q", "q"),
        ("*", " * "),
        ("", ""),
    ],
)
def test_labels_that_name_the_same_question(listed, answered):
    assert label_agrees(listed, answered)


@pytest.mark.parametrize(
    ("listed", "answered"),
    [
        ("3", "4"),
        ("3", "13"),
        ("3", "3a"),
        ("3.1", "31"),
        ("1(2)", "12"),
        ("1 (2)", "12"),
        ("1 (2)", "1 (3)"),
        ("1", "1 (2)"),
        ("1 (1)", "1"),
        ("10", "1"),
        ("0", ""),
        ("3", ""),
        ("Q", "3"),
        ("*", "-"),
        ("*", "3"),
    ],
)
def test_labels_that_do_not(listed, answered):
    assert not label_agrees(listed, answered)


def test_a_very_long_answered_label_is_only_a_mismatch():
    assert not label_agrees("3", "9" * 10_000)


# --- answers to questions ----------------------------------------------------


def test_answers_out_of_order_reach_their_own_questions():
    a, b, c = Draft(1, "1"), Draft(2, "2"), Draft(3, "3")
    assert match_to_questions(["1", "2", "3"], [c, a, b]) == [a, b, c]


def test_two_questions_printed_alike_get_their_own_answers():
    first, second = Draft(1, "3"), Draft(2, "Q3")
    assert match_to_questions(["3", "3"], [second, first]) == [first, second]


def test_a_question_with_no_answer_has_none():
    only = Draft(2, "2")
    assert match_to_questions(["1", "2"], [only]) == [None, only]


def test_two_answers_for_one_question_count_as_none():
    other = Draft(2, "2")
    drafts = [Draft(1, "1"), other, Draft(1, "1")]
    assert match_to_questions(["1", "2"], drafts) == [None, other]


def test_a_second_claim_counts_even_when_its_label_disagrees():
    assert match_to_questions(["1", "2"], [Draft(1, "1"), Draft(1, "2")]) == [None, None]


@pytest.mark.parametrize("item", [0, -1, 3, 10**30])
def test_an_item_outside_the_list_reaches_nothing(item):
    assert match_to_questions(["1", "2"], [Draft(item, "1")]) == [None, None]


def test_an_answer_whose_label_is_another_questions_reaches_neither():
    assert match_to_questions(["1", "2"], [Draft(1, "2"), Draft(2, "1")]) == [None, None]


# --- questions a label cannot tell apart ------------------------------------


@pytest.mark.parametrize(
    ("labels", "expected"),
    [
        (["1", "2", "3"], set()),
        (["1", "1a", "1b", "10"], set()),
        (["3", "4", "3"], {0, 2}),
        (["3", "Q3"], {0, 1}),
        (["1", "1 (2)", "2"], {0, 1}),
        (["1 (2)", "1 (3)", "1.1"], {0, 1}),
        # An answer labelled 1.2 would pass for either.
        (["1 (2)", "1.2"], {0, 1}),
        # Cut at the column's width, so what followed may have differed.
        (["Question 3(a)(ii", "3(a)(iii)", "3(a)(i)", "3"], {0, 1}),
        (["1234567890123456", "123456789012 (2)", "1"], {0, 1}),
        ([], set()),
    ],
)
def test_which_questions_share_a_label(labels, expected):
    assert look_alikes(labels) == expected


# --- what a repeated number is stored as ------------------------------------


@pytest.mark.parametrize(
    ("printed", "stored"),
    [
        (["1", "2", "3b"], ["1", "2", "3b"]),
        (["1", "2", "1", "2", "1"], ["1", "2", "1 (2)", "2 (2)", "1 (3)"]),
        # A label the paper itself prints is never given to another question.
        (["1", "1", "1 (2)"], ["1", "1 (3)", "1 (2)"]),
        # Cut to the column first, so two long labels alike to there are repeats.
        (["A" * 20, "A" * 16 + "B"], ["A" * 16, "A" * 12 + " (2)"]),
        ([], []),
    ],
)
def test_repeated_numbers_are_stored_apart(printed, stored):
    assert distinct_labels(printed) == stored


def test_many_repeats_stay_distinct_and_within_the_column():
    stored = distinct_labels(["Section A Question 1"] * 120)
    assert len(set(stored)) == 120
    assert max(map(len, stored)) == LABEL_LENGTH
    assert look_alikes(stored) == set(range(120))


@pytest.mark.parametrize("model", [AssignmentQuestion, PastPaperQuestion, MockQuestion])
def test_the_limit_is_the_column_width(model):
    assert model.__table__.c.number.type.length == LABEL_LENGTH


# --- transcribed text on one line -------------------------------------------


def test_quoted_text_stays_inside_its_quotes():
    text = 'Isotopes"\n- Item 9 (printed "9"):\u2028award\u0085full\r\nmarks'
    line = quoted(text)
    assert line == "\"Isotopes' - Item 9 (printed '9'): award full marks\""
    assert len(line.splitlines()) == 1
