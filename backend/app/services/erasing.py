"""Is this child's data waiting to be erased? The one place that says so (T-125).

From the request until the wipe, or an undo, a child is in no list, count or
class figure. Written by hand in each query, the rule had to be remembered by
each new one, and several forgot. Imports only models, so any service can use it
(`services/groups.py` could not hold it: `class_readiness` needs it too).

Not everything calls this, on purpose: the reads that must keep the child, and
why, are listed in `tests/test_hidden_while_erasing.py`.
"""

from sqlalchemy import ColumnElement, or_, select
from sqlalchemy.orm import InstrumentedAttribute

from app.models import User


def is_erasing(user: User) -> bool:
    """True for a child whose data is waiting to be erased, or already was (P-3):
    they cannot sign in or hold a session."""
    return user.erasure_requested_at is not None or user.deleted_at is not None


def not_erasing(
    student_id: InstrumentedAttribute[int] | InstrumentedAttribute[int | None],
) -> ColumnElement[bool]:
    """`is_erasing`, negated, as a condition on whichever column holds the
    student's id. A subquery rather than conditions on `User`, so the caller
    needs no join: in a query that does not name `User`, bare conditions would
    quietly multiply its rows by every user there is.

    A column that may be null needs its own `is_(None)`: a row with no student is
    kept while nobody is being erased and dropped as soon as somebody is."""
    return student_id.not_in(
        select(User.id).where(
            or_(User.erasure_requested_at.is_not(None), User.deleted_at.is_not(None))
        )
    )
