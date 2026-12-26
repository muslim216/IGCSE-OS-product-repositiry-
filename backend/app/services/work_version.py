"""A short name for one exact state of a piece of work, as the tutor sees it.

The review page is given it with the work and sends it back with the marks, so
marks go on the work the tutor opened: if the pages were replaced, or a mark
arrived, or the student asked for a question to be looked at again, the name is
a different one and the tutor is asked to look first.

Pure on purpose (`BE-4`): the caller passes the rows it is about to show, so the
name can never describe anything but those rows.
"""

import hashlib
import json
from collections.abc import Iterable
from datetime import datetime, timezone
from typing import NamedTuple


class MarkState(NamedTuple):
    """What of one mark row changes the version. A mistake tag is deliberately
    not here: retagging one is the tutor's own note and changes no mark."""

    question_id: int
    ai_marks: int | None
    ai_feedback: str | None
    final_marks: int | None
    final_feedback: str | None
    open_remark_id: int | None


def work_version(submission_id: int, submitted_at: datetime, marks: Iterable[MarkState]) -> str:
    """Sixteen hex characters. The same rows give the same version whatever
    order they come in and whichever time zone the database handed back."""
    if submitted_at.tzinfo is None:  # SQLite drops the zone; what is stored is UTC
        submitted_at = submitted_at.replace(tzinfo=timezone.utc)
    seen = [
        submission_id,
        submitted_at.astimezone(timezone.utc).isoformat(),
        sorted(marks, key=lambda mark: mark.question_id),
    ]
    return hashlib.sha256(json.dumps(seen).encode()).hexdigest()[:16]
