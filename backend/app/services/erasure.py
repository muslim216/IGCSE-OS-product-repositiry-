"""Erasing a child's data (launch audit P-3, part 3 of 3).

A request starts a 14-day undo window: the child at once cannot sign in and drops
out of class lists and messages. When the window ends and nothing cancelled it,
the daily retention sweep wipes the child (`erase_due`). The `users` row stays as
a blank "Deleted student", so rows that must outlive the child keep a valid key.

What is wiped is a list, not a scan (as in `data_export`): `ERASE_ORDER` is the
steps, top to bottom, and `ERASED` / `ANONYMISED` / `KEPT` / `STAFF_ONLY` name
every table that holds a key to a user, with the reason it is where it is.
`tests/test_erasure.py` fails on a table in none of them, which is how the next
one gets noticed. Postgres enforces every foreign key and the test database does
not, so the order is part of the contract; the CI migrations job is the only
place a wrong one is proved, and a test here checks it against the schema.

Who may undo: any party who may ask may cancel, not only the one who asked. That
is deliberate: the undo exists for a mistaken or malicious click, and the person
best placed to stop one (the child's tutor, a parent) is often not the person who
made it. Every cancel is logged with who cancelled and who had requested.
"""

import logging
import unicodedata
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import ColumnElement, delete, exists, func, null, or_, select, union, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    AiUsageEvent,
    Assignment,
    AttemptRedo,
    ContactPoint,
    CustomCriterionScoreAudit,
    DataExport,
    ErasureRequest,
    ErasureRequesterRole,
    ErasureRequestStatus,
    Group,
    GroupMember,
    GroupRemoval,
    Invite,
    Job,
    JobStatus,
    Lesson,
    LessonAttendance,
    MarkOverrideAudit,
    MeetingParticipant,
    Mistake,
    MistakeTopic,
    Mock,
    Narrative,
    NarrativeAudience,
    Notification,
    NotificationKind,
    ParentLink,
    ParentLinkRemoval,
    QuestionMark,
    RefreshSession,
    RemarkRequest,
    Submission,
    SubmissionFile,
    User,
    UserRole,
    WeeklySend,
    WeeklySendAudience,
)
from app.services import storage
from app.services.data_export import _BY_STUDENT, _KEY, ID_CHUNK
from app.services.narrative import enqueue_class_narratives
from app.services.notifications.deletion import request_id_of
from app.services.notifications.triggers import announce_deletion_requested

log = logging.getLogger(__name__)

UNDO_WINDOW = timedelta(days=14)

#: Requests wiped per daily pass. A backlog carries on tomorrow rather than
#: holding one job past its time limit (`workers/jobs.py`).
# ponytail: a request that keeps failing stays pending and is picked first (oldest
# first), so MAX_PER_PASS of them starve everything behind; the job fails loudly
# every day meanwhile. Add a retry count or back-off if that ever happens.
MAX_PER_PASS = 50

#: Wipes finished before this may have left the child's name in a class paragraph,
#: with nothing left to say which class (`clear_old_class_paragraphs`). Later than
#: the release that taught the wipe to clear them, on purpose, because the opposite
#: mistake leaves a name behind. The price is that a wipe by the new code before this
#: date also clears that organization's other class paragraphs, and their copies in
#: past sends, the next day; only each live class's latest one is written again.
#: Move it later if the release slips past it.
OLD_WIPES_BEFORE = datetime(2027, 2, 1, tzinfo=timezone.utc)

PLACEHOLDER_NAME = "Deleted student"
#: Not a bcrypt hash, so `verify_password` (which answers False on ValueError)
#: can never accept anything against it.
NEVER_MATCHING_HASH = "!erased"

NAME_MISMATCH = "The name you typed doesn't match this student's name."


class NameMismatch(Exception):
    """The typed name is not the child's; the router answers 422."""


def _fold(name: str) -> str:
    # NFC first, so "é" typed as one character or as e + accent is the same name.
    return " ".join(unicodedata.normalize("NFC", name).casefold().split())


def names_match(typed: str, actual: str) -> bool:
    return _fold(typed) == _fold(actual)


# --------------------------------------------------------------- the request


async def pending_request(session: AsyncSession, student_id: int) -> ErasureRequest | None:
    return await session.scalar(
        select(ErasureRequest).where(
            ErasureRequest.student_id == student_id,
            ErasureRequest.status == ErasureRequestStatus.pending,
        )
    )


async def request_erasure(
    session: AsyncSession, student: User, requester: User, typed_name: str
) -> ErasureRequest:
    """Schedule the child's deletion, or return the one already waiting.

    The caller has already established that `requester` may act for `student`
    (`SEC-7`). Bumping `token_version` ends every access and refresh token at
    once (`SEC-1`); the child's sign-in is refused separately (`api/auth.py`), so
    an undo that forgot the bump could not let an old token back in.

    When a parent asked, the child's tutors are told in the same transaction."""
    if not names_match(typed_name, student.name):
        raise NameMismatch(NAME_MISMATCH)
    existing = await pending_request(session, student.id)
    if existing is not None:
        return existing
    now = datetime.now(timezone.utc)
    request = ErasureRequest(
        organization_id=student.organization_id,
        student_id=student.id,
        requested_by_id=requester.id,
        requested_role=ErasureRequesterRole(requester.role.value),
        scheduled_for=now + UNDO_WINDOW,
    )
    student.erasure_requested_at = now
    student.token_version += 1
    session.add(request)
    student_id = student.id
    try:
        # Flushed first, so a second request at the same moment fails here and not
        # inside the announcement, which swallows what goes wrong in it.
        await session.flush()
        await announce_deletion_requested(session, request)
        await session.commit()
    except IntegrityError:
        # Two requests at once: the partial unique index let one through.
        await session.rollback()
        found = await pending_request(session, student_id)
        if found is None:
            raise
        return found
    return request


async def cancel_erasure(session: AsyncSession, student: User, cancelled_by: User) -> bool:
    """Undo a waiting deletion. False when none is waiting.

    The row is locked first, so a cancel and the sweep cannot both win: the sweep
    takes the same lock and re-reads the status. `token_version` is not wound
    back; the child simply signs in again."""
    request = await session.scalar(
        select(ErasureRequest)
        .where(
            ErasureRequest.student_id == student.id,
            ErasureRequest.status == ErasureRequestStatus.pending,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if request is None:
        return False
    log.info(
        "erasure %s of student %s cancelled by user %s (%s); it was requested by user %s (%s)",
        request.id,
        student.id,
        cancelled_by.id,
        cancelled_by.role.value,
        request.requested_by_id,
        request.requested_role.value,
    )
    request.status = ErasureRequestStatus.cancelled
    request.cancelled_at = datetime.now(timezone.utc)
    student.erasure_requested_at = None
    await session.commit()
    return True


# --------------------------------------------------------------- the sweep


@dataclass
class Scope:
    """What one erasure is about, read before anything is deleted."""

    session: AsyncSession
    student_id: int
    name: str
    email: str | None
    now: datetime
    organization_id: int
    parent_ids: list[int] = field(default_factory=list)
    submission_ids: list[int] = field(default_factory=list)
    #: Submissions the child's replaced attempts used to be (kept only inside a
    #: redo record): notifications about them name the child too.
    old_submission_ids: list[int] = field(default_factory=list)
    mark_ids: list[int] = field(default_factory=list)
    mistake_ids: list[int] = field(default_factory=list)
    #: Every class the child was ever in, left or deleted ones included.
    group_ids: list[int] = field(default_factory=list)


def _chunks(ids: Sequence[int]) -> list[Sequence[int]]:
    return [ids[i : i + ID_CHUNK] for i in range(0, len(ids), ID_CHUNK)] if ids else []


async def _ids(session: AsyncSession, query) -> list[Any]:
    return list((await session.scalars(query)).all())


async def _delete_in(session: AsyncSession, model: type, column: str, ids: Sequence[int]) -> None:
    col = getattr(model, column)
    for chunk in _chunks(ids):
        await session.execute(delete(model).where(col.in_(chunk)))


async def _null_in(
    session: AsyncSession, model: type, column: str, ids: Sequence[int], target: str | None = None
) -> None:
    col = getattr(model, column)
    for chunk in _chunks(ids):
        await session.execute(update(model).where(col.in_(chunk)).values({target or column: None}))


async def storage_keys(scope: Scope) -> list[str]:
    """Every stored file that belongs to the child: their pages, their data
    exports, and the replaced pages kept inside a redo record."""
    session, sid = scope.session, scope.student_id
    keys: list[str] = []
    for chunk in _chunks(scope.submission_ids):
        keys += await _ids(
            session, select(SubmissionFile.path).where(SubmissionFile.submission_id.in_(chunk))
        )
    keys += await _ids(
        session,
        select(DataExport.storage_key).where(
            DataExport.student_id == sid, DataExport.storage_key.is_not(None)
        ),
    )
    for redo_id, record in (
        await session.execute(
            select(AttemptRedo.id, AttemptRedo.record).where(AttemptRedo.student_id == sid)
        )
    ).all():
        keys += _listed_paths(sid, redo_id, record)
    return sorted(set(keys))


def _listed_paths(student_id: int, redo_id: int, record: Any) -> list[str]:
    # Only a redo record's listed file paths are deleted; other text in the
    # record is never treated as a file address.
    files = record.get("files") if isinstance(record, dict) else None
    if not isinstance(files, list):
        log.error("erasure: student %s redo %s: record has no file list", student_id, redo_id)
        return []
    paths: list[str] = []
    for entry in files:
        path = entry.get("path") if isinstance(entry, dict) else None
        if isinstance(path, str) and _KEY.fullmatch(path):
            paths.append(path)
        else:
            log.error("erasure: student %s redo %s: a file entry was skipped", student_id, redo_id)
    return paths


# Each step below is one numbered item of the order; see ERASE_ORDER.


async def _unlink_audits(scope: Scope) -> None:
    """The tutor's own record of what they decided stays (`PROD-7`); only its
    pointer to the child goes. Nullable for exactly this."""
    s, sid = scope.session, scope.student_id
    await _null_in(s, MarkOverrideAudit, "question_mark_id", scope.mark_ids)
    await s.execute(
        update(CustomCriterionScoreAudit)
        .where(CustomCriterionScoreAudit.student_id == sid)
        .values(student_id=None)
    )
    # The tutor's AI cost record survives (`AI-17`).
    await s.execute(
        update(AiUsageEvent).where(AiUsageEvent.student_id == sid).values(student_id=None)
    )


async def _meeting_rows(scope: Scope) -> None:
    s, sid = scope.session, scope.student_id
    await s.execute(
        update(MeetingParticipant)
        .where(MeetingParticipant.suggested_student_id == sid)
        .values(suggested_student_id=None)
    )
    # The display name and email on these rows are the child's own. A row the
    # provider listed under the child's address but the tutor never matched still
    # holds them, so the address is matched too, but only inside the child's own
    # organization: the same address in another tenant is somebody else's row.
    match = MeetingParticipant.matched_student_id == sid
    if scope.email:
        match = or_(
            match,
            (func.lower(MeetingParticipant.email) == scope.email.lower())
            & (MeetingParticipant.organization_id == scope.organization_id),
        )
    await s.execute(delete(MeetingParticipant).where(match))


async def _marks_and_mistakes(scope: Scope) -> None:
    """Mistakes point at question marks, so they go first."""
    s, sid = scope.session, scope.student_id
    for chunk in _chunks(scope.mark_ids):
        await s.execute(delete(RemarkRequest).where(RemarkRequest.question_mark_id.in_(chunk)))
    await s.execute(delete(RemarkRequest).where(RemarkRequest.requested_by_id == sid))
    await _delete_in(s, MistakeTopic, "mistake_id", scope.mistake_ids)
    await s.execute(delete(Mistake).where(Mistake.student_id == sid))


async def _submissions(scope: Scope) -> None:
    s = scope.session
    await _delete_in(s, QuestionMark, "submission_id", scope.submission_ids)
    await _delete_in(s, SubmissionFile, "submission_id", scope.submission_ids)
    await s.execute(delete(Submission).where(Submission.student_id == scope.student_id))


#: Handled by their own steps; every other `_BY_STUDENT` table is deleted by its
#: student column in `_the_rest`.
_OWN_STEP = frozenset({"submissions", "mistakes", "meeting_participants", "ai_usage_events"})
_UNLINKED = frozenset({"custom_criterion_score_audit"})


async def _the_rest(scope: Scope) -> None:
    s, sid = scope.session, scope.student_id
    for model, column in _BY_STUDENT:
        name = model.__tablename__  # type: ignore[attr-defined]
        if name in _OWN_STEP or name in _UNLINKED:
            continue
        await s.execute(delete(model).where(getattr(model, column) == sid))
    # An address the tutor confirmed as the child's own is the child's too.
    await s.execute(
        update(ContactPoint).where(ContactPoint.confirmed_by_id == sid).values(confirmed_by_id=None)
    )


async def _drop_class_paragraphs(
    session: AsyncSession, organization_id: int, which: ColumnElement[bool]
) -> int:
    """Delete one organization's stored class paragraphs matching `which` and the
    copies in its tutors' weekly sends, then ask for one fresh paragraph per live
    class that lost its own. The figures in a tutor's send are counts and name no
    learner, so they stay. Returns how many paragraphs went."""
    rows = (
        await session.execute(
            select(Narrative.id, Narrative.group_id, Group.deleted_at)
            .join(Group, Group.id == Narrative.group_id)
            .where(
                Narrative.organization_id == organization_id,
                Narrative.audience == NarrativeAudience.tutor_class,
                which,
            )
        )
    ).all()
    if not rows:
        return 0
    gone = {row.id for row in rows}
    # The JSON is compared in Python, and only the two columns it needs are read.
    for send_id, paragraphs in (
        await session.execute(
            select(WeeklySend.id, WeeklySend.paragraphs).where(
                WeeklySend.organization_id == organization_id,
                WeeklySend.audience == WeeklySendAudience.tutor,
            )
        )
    ).all():
        kept = [p for p in paragraphs if p.get("narrative_id") not in gone]
        if len(kept) != len(paragraphs):
            await session.execute(
                update(WeeklySend).where(WeeklySend.id == send_id).values(paragraphs=kept)
            )
    await _delete_in(session, Narrative, "id", sorted(gone))
    await enqueue_class_narratives(
        session, sorted({row.group_id for row in rows if row.deleted_at is None})
    )
    return len(rows)


async def _class_paragraphs(scope: Scope) -> None:
    """A class paragraph is written from the learners' names but holds no key to
    any of them, so it is found by class, not by child."""
    await _drop_class_paragraphs(
        scope.session, scope.organization_id, Narrative.group_id.in_(scope.group_ids)
    )


async def _credentials(scope: Scope) -> None:
    s, sid = scope.session, scope.student_id
    await s.execute(
        delete(Invite).where(or_(Invite.student_id == sid, Invite.created_by_id == sid))
    )
    await s.execute(delete(RefreshSession).where(RefreshSession.user_id == sid))
    await s.execute(delete(DataExport).where(DataExport.student_id == sid))


async def _queued_work(scope: Scope) -> None:
    """Jobs still waiting that name the child, or one of their submissions: a
    handler would find nothing, but a readiness or narrative run might write a
    fresh row about the blank placeholder. Payloads are ids only (`BE-9`)."""
    s = scope.session
    mine, theirs = scope.student_id, set(scope.submission_ids) | set(scope.old_submission_ids)
    live = (
        await s.scalars(select(Job).where(Job.status.in_((JobStatus.pending, JobStatus.running))))
    ).all()
    for job in live:
        payload = job.payload if isinstance(job.payload, dict) else {}
        # A class paragraph being written, or a week being built from them, names
        # no child in its payload but may already have read this one's name.
        writing = job.status == JobStatus.running and (
            payload.get("group_id") in scope.group_ids
            or payload.get("organization_id") == scope.organization_id
        )
        if (
            not writing
            and payload.get("student_id") != mine
            and payload.get("submission_id") not in theirs
        ):
            continue
        if job.status == JobStatus.running:
            # It may be writing a row about the child right now; wiping under it
            # would leave that row behind. Rolls the whole wipe back; the next
            # pass tries again once the job has ended.
            log.warning("erasure of student %s: child has running work (job %s)", mine, job.id)
            raise RuntimeError(f"child has running work (job {job.id})")
        await s.delete(job)


def _is_this_child_key(note: Notification, scope: Scope) -> bool | None:
    """Whether a parent's notification is about this child, by the idempotency key
    it was queued under (`notifications/triggers.py`), or None when the key
    does not say."""
    parts = note.idempotency_key.split(":")
    try:
        if note.kind == NotificationKind.homework_set and parts[0] == "homework_set":
            return int(parts[2]) == scope.student_id
        if note.kind == NotificationKind.marked_work_ready and parts[0] == "marked_work":
            return int(parts[1]) in set(scope.submission_ids) | set(scope.old_submission_ids)
    except (IndexError, ValueError):
        return None
    return None


async def _deletion_messages(scope: Scope) -> None:
    """What the child's tutors were told when a parent asked for this: it names the
    child. Found by the request in the key, for every request there ever was, so an
    undone one's message goes too and a namesake's stays. A step of its own because
    the next one stops early for a child with no parent. A send still queued finds
    its message gone and does nothing."""
    s = scope.session
    asked = set(
        await _ids(
            s, select(ErasureRequest.id).where(ErasureRequest.student_id == scope.student_id)
        )
    )
    told = await s.execute(
        select(Notification.id, Notification.idempotency_key).where(
            Notification.organization_id == scope.organization_id,
            Notification.kind == NotificationKind.deletion_requested,
        )
    )
    await _delete_in(
        s, Notification, "id", [i for i, key in told.all() if request_id_of(key) in asked]
    )


async def _readers_of_the_child(scope: Scope) -> None:
    """What the child's parents were told about them.

    A notification is attributed by the key it was queued under, which names
    the child or their submission exactly; only one whose key says nothing falls
    back to the child's name in its params. Weekly sends hold one block per
    child, so the child's block and paragraph go and a send left with no child
    is deleted with the notification that points at it."""
    if not scope.parent_ids:
        return
    await _scrub_notifications(scope)
    await _scrub_weekly_sends(scope)


async def _scrub_notifications(scope: Scope) -> None:
    s, name = scope.session, scope.name
    notes = (
        await s.scalars(
            select(Notification).where(Notification.recipient_user_id.in_(scope.parent_ids))
        )
    ).all()
    for note in notes:
        verdict = _is_this_child_key(note, scope)
        if verdict is None and note.kind in (
            NotificationKind.homework_set,
            NotificationKind.marked_work_ready,
        ):
            verdict = isinstance(note.params, dict) and note.params.get("student_name") == name
        if verdict:
            await s.delete(note)


async def _scrub_weekly_sends(scope: Scope) -> None:
    s = scope.session
    sends = (
        await s.scalars(
            select(WeeklySend).where(WeeklySend.recipient_user_id.in_(scope.parent_ids))
        )
    ).all()
    for send in sends:
        facts = dict(send.facts) if isinstance(send.facts, dict) else {}
        children = facts.get("children")
        if not isinstance(children, list):
            continue
        kept = [c for c in children if not _block_is_child(c, scope)]
        if len(kept) == len(children):
            continue
        if not kept:
            await s.execute(
                delete(Notification).where(
                    Notification.recipient_user_id == send.recipient_user_id,
                    Notification.link_path == f"/weekly/{send.id}",
                )
            )
            await s.delete(send)
            continue
        # Reassigned, not edited in place: the JSON column does not see a mutation.
        send.facts = {**facts, "children": kept}
        send.paragraphs = [p for p in send.paragraphs if not _block_is_child(p, scope, "about")]


def _block_is_child(block: object, scope: Scope, name_key: str = "child_name") -> bool:
    """Matched by id; by name only for a block stored before ids existed."""
    if not isinstance(block, dict):
        return False
    if block.get("child_id") is not None:
        return block["child_id"] == scope.student_id
    return block.get(name_key) == scope.name


async def _anonymise_user(scope: Scope) -> None:
    student = await scope.session.get(User, scope.student_id)
    if student is None:
        return
    student.name = PLACEHOLDER_NAME
    student.email = None
    student.username = None
    student.password_hash = NEVER_MATCHING_HASH
    student.time_zone = None
    student.token_version += 1
    student.deleted_at = scope.now


#: The order a child is wiped in, top to bottom; Postgres enforces every foreign
#: key, so a step may only run once nothing later still points at what it deletes.
#: `tests/test_erasure.py` checks this against the schema.
ERASE_ORDER: tuple[Callable[[Scope], Awaitable[None]], ...] = (
    _unlink_audits,
    _meeting_rows,
    _marks_and_mistakes,
    _submissions,
    _the_rest,
    _credentials,
    _deletion_messages,
    # Reads the child's name and submissions, so before the users row is blanked.
    _readers_of_the_child,
    # Before the class paragraphs: one that finished being written by the time this
    # looks for running work is there to be deleted.
    _queued_work,
    _class_paragraphs,
    _anonymise_user,
)

#: Tables that are wiped, anonymised, kept, or can never hold a student, each
#: with the reason. The guard test makes this list total.
ERASED: frozenset[str] = frozenset(
    {model.__tablename__ for model, _ in _BY_STUDENT}  # type: ignore[attr-defined]
    - {"ai_usage_events", "custom_criterion_score_audit"}
    | {
        "submission_files",
        "question_marks",
        "remark_requests",
        "mistake_topics",
        "invites",
        "refresh_sessions",
        "data_exports",
    }
)
ANONYMISED: dict[str, str] = {
    "users": "the row stays as a blank 'Deleted student' so keys that must outlive the child stay valid",
    "mark_override_audit": "the tutor's decision stays (PROD-7); its link to the mark is cut",
    "custom_criterion_score_audit": "the tutor's decision stays (PROD-7); its student id is cut",
    "ai_usage_events": "the tutor's AI cost record stays (AI-17); its student id is cut",
}
KEPT: dict[str, str] = {
    "erasure_requests": "the audit row: who asked, when, and that it was done",
    "mistake_revision_audit": "plain-integer mistake_id, no personal data; the tutor's decision (PROD-7)",
    "jobs": "ids only; pending ones naming the child are removed, finished ones hold nothing personal",
}
_AUTHOR = "tutor_id: the author"
_UPLOADER = "tutor_id: the uploader"
STAFF_ONLY: dict[str, str] = {
    "assessments": "tutor_id: the author, always a tutor",
    "booklets": _AUTHOR,
    "classifieds": _UPLOADER,
    "custom_criteria": "created_by_id: a tutor",
    "google_accounts": "tutor_id: a tutor's own integration",
    "groups": "tutor_id, deleted_by_id: staff",
    "group_resources": _UPLOADER,
    "knowledge_entries": _AUTHOR,
    "lesson_meeting_imports": "requested_by_id: a tutor",
    "meeting_connections": "tutor_id: a tutor's own integration",
    "mocks": _AUTHOR,
    "past_papers": _UPLOADER,
    "plan_slots": "cancelled_by_id: a tutor",
    "readiness_weights": "tutor_id: a tutor's own settings",
    "setup_acknowledgements": "acknowledged_by_id: a tutor",
    "syllabus_uploads": _UPLOADER,
    "taught_before_topics": "created_by_id: a tutor",
    "teaching_plans": "accepted_by_id: a tutor",
}


async def _scope(session: AsyncSession, request: ErasureRequest, now: datetime) -> Scope | None:
    student = await session.get(User, request.student_id)
    if student is None or student.role != UserRole.student:
        return None
    sid = student.id
    scope = Scope(session, sid, student.name, student.email, now, student.organization_id)
    removed = await _ids(
        session, select(ParentLinkRemoval.parent_id).where(ParentLinkRemoval.student_id == sid)
    )
    linked = await _ids(session, select(ParentLink.parent_id).where(ParentLink.student_id == sid))
    scope.parent_ids = sorted({*linked, *(p for p in removed if p is not None)})
    scope.submission_ids = await _ids(
        session, select(Submission.id).where(Submission.student_id == sid)
    )
    scope.old_submission_ids = [
        i
        for i in await _ids(
            session, select(AttemptRedo.previous_submission_id).where(AttemptRedo.student_id == sid)
        )
        if i is not None
    ]
    for chunk in _chunks(scope.submission_ids):
        scope.mark_ids += await _ids(
            session, select(QuestionMark.id).where(QuestionMark.submission_id.in_(chunk))
        )
    scope.mistake_ids = await _ids(session, select(Mistake.id).where(Mistake.student_id == sid))
    scope.group_ids = await _ids(
        session,
        union(
            select(GroupMember.group_id).where(GroupMember.student_id == sid),
            select(GroupRemoval.group_id).where(GroupRemoval.user_id == sid),
            # A child removed from a class before removals were recorded (0076) shows
            # there only in the homework and mocks they handed in and the register.
            select(Assignment.group_id)
            .join(Submission, Submission.work_id == Assignment.work_id)
            .where(Submission.student_id == sid),
            select(Mock.group_id)
            .join(Submission, Submission.work_id == Mock.work_id)
            .where(Submission.student_id == sid, Mock.group_id.is_not(None)),
            select(Lesson.group_id)
            .join(LessonAttendance, LessonAttendance.lesson_id == Lesson.id)
            .where(LessonAttendance.student_id == sid),
        ),
    )
    return scope


async def erase_student(session: AsyncSession, request: ErasureRequest, now: datetime) -> bool:
    """Wipe one child in the caller's transaction. Does not commit: either all of
    it happens or none, and the files are deleted only after the commit, from the
    list stored on the request (`erase_due`). False when the request names no
    student (the account is gone, or was never one): there is nothing to wipe and
    retrying cannot change that, so it is cancelled rather than failed daily."""
    scope = await _scope(session, request, now)
    if scope is None:
        log.error("erasure %s names no student; cancelling it", request.id)
        request.status = ErasureRequestStatus.cancelled
        request.cancelled_at = now
        return False
    # SQL NULL, not JSON null, when there is nothing to delete: see `_delete_pending_files`.
    request.pending_paths = await storage_keys(scope) or null()  # type: ignore[assignment]
    for step in ERASE_ORDER:
        await step(scope)
    request.status = ErasureRequestStatus.done
    request.completed_at = now
    return True


async def _due_ids(session: AsyncSession, now: datetime) -> list[int]:
    return await _ids(
        session,
        select(ErasureRequest.id)
        .where(
            ErasureRequest.status == ErasureRequestStatus.pending,
            ErasureRequest.scheduled_for <= now,
        )
        .order_by(ErasureRequest.scheduled_for, ErasureRequest.id)
        .limit(MAX_PER_PASS),
    )


async def _delete_pending_files(session: AsyncSession) -> tuple[int, list[int]]:
    """Finish the file half of every erasure that is done. A crash between the
    row commit and the deletes leaves the keys on the request, so this is what
    makes the sweep safe to re-run (`BE-6`). A file already gone is not an
    error; one that will not delete stays listed for tomorrow. Returns how many
    files went and the ids of the requests still owed files.

    Only rows with a real SQL NULL are skipped: the column is JSON, and an ORM
    `None` is stored as the JSON value `null` (SQLite and Postgres alike), which
    `IS NOT NULL` would match. So "nothing owed" is written as `null()`."""
    done = (
        await session.scalars(
            select(ErasureRequest).where(
                ErasureRequest.status == ErasureRequestStatus.done,
                ErasureRequest.pending_paths.is_not(None),
            )
        )
    ).all()
    removed = 0
    owed: list[int] = []
    for request in done:
        if not request.pending_paths:
            continue
        left = []
        for key in request.pending_paths:
            try:
                await storage.delete_file(key)
                removed += 1
            # Kept for the next pass.
            except Exception:  # noqa: BLE001
                log.warning("erasure %s: could not delete %s", request.id, key, exc_info=True)
                left.append(key)
        request.pending_paths = left or null()  # type: ignore[assignment]
        if left:
            owed.append(request.id)
        await session.commit()
    return removed, owed


async def erase_due(session: AsyncSession, now: datetime) -> int:
    """The retention step: wipe every child whose undo window has passed, then
    finish any file deletes still owed. Returns how many children were wiped.

    Each request is its own transaction and takes the row lock before re-reading
    its status, so a cancel that committed first wins. One failing does not stop
    the rest; it is re-raised at the end so the job counts as failed, and so is a
    file that would not delete: a child's pages still on disk after the row is
    gone is the one thing this must not do quietly."""
    erased = 0
    failed: list[int] = []
    for request_id in await _due_ids(session, now):
        try:
            request = await session.scalar(
                select(ErasureRequest)
                .where(ErasureRequest.id == request_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            if request is None or request.status != ErasureRequestStatus.pending:
                await session.rollback()
                continue
            wiped = await erase_student(session, request, now)
            await session.commit()
            erased += 1 if wiped else 0
        # Re-raised below, after the others.
        except Exception:  # noqa: BLE001
            await session.rollback()
            log.exception("erasure %s failed", request_id)
            failed.append(request_id)
    owed: list[int] = []
    files_broke = False
    try:
        _, owed = await _delete_pending_files(session)
    # Must not hide the failures above.
    except Exception:  # noqa: BLE001
        await session.rollback()
        log.exception("erasure: deleting owed files failed")
        files_broke = True
    if owed:
        log.error("erasure: %d finished request(s) still owe files: %s", len(owed), owed)
    if failed or owed or files_broke:
        raise RuntimeError(
            f"erasure failed for {failed}; files still owed for requests {owed}"
            f"{'; deleting owed files broke' if files_broke else ''}; see the log"
        )
    return erased


async def clear_old_class_paragraphs(session: AsyncSession, _now: datetime) -> int:
    """For children wiped before the wipe cleared class paragraphs. Their
    memberships went with them, so nothing says which class to look in: every class
    paragraph the organization had when its latest such wipe finished goes, with the
    copies tutors were sent. One written after it could not have named the child.

    Safe to re-run: what is left is newer than the wipe, so the next pass finds no
    organization to do. Each organization is its own transaction, and one failing
    does not stop the rest. Returns how many paragraphs went."""
    wiped = (
        select(
            ErasureRequest.organization_id, func.max(ErasureRequest.completed_at).label("last_wipe")
        )
        .where(
            ErasureRequest.status == ErasureRequestStatus.done,
            ErasureRequest.completed_at < OLD_WIPES_BEFORE,
        )
        .group_by(ErasureRequest.organization_id)
        .subquery()
    )
    due = (
        await session.execute(
            select(wiped.c.organization_id, wiped.c.last_wipe)
            .where(
                exists().where(
                    Narrative.organization_id == wiped.c.organization_id,
                    Narrative.audience == NarrativeAudience.tutor_class,
                    Narrative.generated_at <= wiped.c.last_wipe,
                )
            )
            .order_by(wiped.c.organization_id)
            .limit(MAX_PER_PASS)
        )
    ).all()
    cleared = 0
    failed: list[int] = []
    for organization_id, last_wipe in due:
        try:
            cleared += await _drop_class_paragraphs(
                session, organization_id, Narrative.generated_at <= last_wipe
            )
            await session.commit()
        # Re-raised below, after the others.
        except Exception:  # noqa: BLE001
            await session.rollback()
            log.exception(
                "clearing old class paragraphs of organization %s failed", organization_id
            )
            failed.append(organization_id)
    if failed:
        raise RuntimeError(f"old class paragraphs not cleared for organizations {failed}")
    return cleared
