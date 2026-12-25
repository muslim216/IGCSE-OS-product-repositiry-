"""How the questions in a list are told apart.

A question's number is only a label: homework made from several papers can print
the same one twice, and a mock can start each section at 1. So a question is
known by its item, its place in the list from 1, and the printed label is the
check that an answer is about the question it names.

Pure: text in, values out, no session (`BE-4`).
"""

import re
import unicodedata
from collections.abc import Sequence
from typing import Protocol, TypeVar

#: The width of the `number` column on every question table.
LABEL_LENGTH = 16

_LEADING_Q = re.compile(r"q(?:uestion|ues|u)?[\s.:]*")
_RUNS = re.compile(r"\d+|[^\W\d_]+")
#: The ending `distinct_labels` adds to a repeat. Never " (1)", which only a
#: paper prints.
_REPEAT = re.compile(r"(.*) \((?:[2-9]|[1-9][0-9]+)\)", re.DOTALL)


class _Answer(Protocol):
    item: int
    number: str


AnswerT = TypeVar("AnswerT", bound=_Answer)


def one_line(text: str) -> str:
    return " ".join(text.split())


def quoted(text: str) -> str:
    """Text we did not write, for a line of a prompt we did. Fencing it in
    quotation marks holds only while it cannot contain one or end the line."""
    return '"' + one_line(text).replace('"', "'") + '"'


def label_key(label: str) -> str:
    """A label with its punctuation, case and leading "Q" set aside, so that
    "Q3(a)(i)" and "3ai" compare equal. The "." kept between two numbers is what
    keeps 3.1 apart from 31."""
    text = unicodedata.normalize("NFKC", label).strip().casefold()
    runs = _RUNS.findall(_LEADING_Q.sub("", text, count=1)) if text.startswith("q") else []
    key = ""
    for run in runs or _RUNS.findall(text):
        if run[0].isdecimal():
            if key and key[-1].isdecimal():
                key += "."
            run = run.lstrip("0") or "0"
        key += run
    return key or one_line(label)


def _printed(label: str) -> str:
    """The label without the ending that sets a repeat apart."""
    repeat = _REPEAT.fullmatch(label)
    return repeat.group(1) if repeat else label


def _keys(label: str) -> set[str]:
    return {label_key(label), label_key(_printed(label))}


def label_agrees(listed: str, answered: str) -> bool:
    """Whether an answer labelled `answered` can be about the question listed as
    `listed`. Our own "(2)" may be left off, since the page does not carry it."""
    return label_key(answered) in _keys(listed)


def match_to_questions(labels: Sequence[str], answers: Sequence[AnswerT]) -> list[AnswerT | None]:
    """The answer for each question in the list, or None where there is not
    exactly one that names its item and carries its label. Never a best guess:
    a question without an answer waits for the tutor."""
    by_item: dict[int, list[AnswerT]] = {}
    for answer in answers:
        by_item.setdefault(answer.item, []).append(answer)
    matched: list[AnswerT | None] = []
    for item, label in enumerate(labels, start=1):
        claims = by_item.get(item, [])
        agreed = len(claims) == 1 and label_agrees(label, claims[0].number)
        matched.append(claims[0] if agreed else None)
    return matched


def look_alikes(labels: Sequence[str]) -> set[int]:
    """The positions, from 0, of questions whose label could be read as another
    question's in the same list. For these the label is no check on the item, so
    a mark on one is a suggestion for the tutor and never counts by itself.

    A label as wide as the column may have been cut there, so it is alike to
    anything that starts the same way."""
    keys = [_keys(label) for label in labels]
    starts = [label_key(_printed(label)) for label in labels]
    cut = [len(label) >= LABEL_LENGTH for label in labels]

    def alike(a: int, b: int) -> bool:
        return (
            not keys[a].isdisjoint(keys[b])
            or (cut[a] and starts[b].startswith(starts[a]))
            or (cut[b] and starts[a].startswith(starts[b]))
        )

    positions = range(len(labels))
    return {a for a in positions if any(a != b and alike(a, b) for b in positions)}


def distinct_labels(printed: Sequence[str]) -> list[str]:
    """The labels to store where a list may not hold the same one twice: as
    printed, cut to the column, with " (2)", " (3)" on a repeat. An ending that
    would give the repeat a label the paper prints elsewhere is passed over."""
    labels = [label[:LABEL_LENGTH] for label in printed]
    taken = set(labels)
    used: set[str] = set()
    stored: list[str] = []
    for label in labels:
        name, n = label, 1
        while name in used or (n > 1 and name in taken):
            n += 1
            ending = f" ({n})"
            name = label[: LABEL_LENGTH - len(ending)] + ending
        used.add(name)
        stored.append(name)
    return stored
