import enum
from datetime import date, datetime
from typing import TYPE_CHECKING

from sqlalchemy import (
    JSON,
    Boolean,
    Date,
    DateTime,
    Enum,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, utcnow

if TYPE_CHECKING:
    from app.models.work import AssessableWork


class Classified(TimestampMixin, Base):
    """A topic-compiled past-paper question document a tutor uploads and reuses."""

    __tablename__ = "classifieds"
    __table_args__ = (
        # Composite, not a plain FK on chapter_id: the chapter a classified
        # names must belong to the classified's own subject. `topics` carries
        # the identical key for the identical reason (see its __table_args__) —
        # a single-column FK proves only that the chapter exists, so nothing
        # would stop a classified being filed under another subject's chapter and
        # its notes then being fed into a mark for a different syllabus.
        #
        # chapter_id is nullable and default MATCH SIMPLE skips the check while
        # it is NULL — every classified uploaded before task 3.1.
        ForeignKeyConstraint(
            ["subject_id", "chapter_id"],
            ["chapters.subject_id", "chapters.id"],
            name="fk_classifieds_subject_id_chapter_id_chapters",
        ),
        # "the classifieds of this chapter" is the read every chapter-scoped
        # surface makes, from the upload flow on. Declared here as well as in
        # migration 0034, per DB-12.
        Index("ix_classifieds_chapter_id", "chapter_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), nullable=False)
    tutor_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    subject_id: Mapped[int] = mapped_column(ForeignKey("subjects.id"), nullable=False)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    file_path: Mapped[str] = mapped_column(String(255), nullable=False)
    file_name: Mapped[str] = mapped_column(String(255), nullable=False)
    file_mime: Mapped[str] = mapped_column(String(128), nullable=False)
    # Optional separate mark-scheme file; some classifieds include answers inline.
    mark_scheme_path: Mapped[str | None] = mapped_column(String(255), nullable=True)
    mark_scheme_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    mark_scheme_mime: Mapped[str | None] = mapped_column(String(128), nullable=True)
    # The chapter this classified belongs to (AV-20). Nullable: every classified
    # that predates task 3.1 has none, and a subject whose syllabus was never
    # extracted has no chapters to point at. The foreign key is composite with
    # subject_id and lives in __table_args__.
    chapter_id: Mapped[int | None] = mapped_column(nullable=True)
    # Chapter-specific marking notes (AV-21) — free text the tutor writes about
    # how work from this classified should be marked. This is AV-76's "chapter
    # notes" layer: below the official mark scheme, which it can never relax,
    # and above the subject's own rules. Nothing reads it until task 3.2's
    # context assembler.
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)


class AssignmentStatus(str, enum.Enum):
    extracting = "extracting"
    extraction_failed = "extraction_failed"
    review = "review"
    published = "published"
    closed = "closed"


class Assignment(TimestampMixin, Base):
    __tablename__ = "assignments"

    id: Mapped[int] = mapped_column(primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id"), nullable=False)
    # The lesson this homework was assigned from, if any — direct
    # (lesson-less) assignments remain possible.
    lesson_id: Mapped[int | None] = mapped_column(ForeignKey("lessons.id"), nullable=True)
    # Optional: assignments can be created without a classified — the
    # tutor types questions directly instead of uploading/extracting a PDF.
    classified_id: Mapped[int | None] = mapped_column(ForeignKey("classifieds.id"), nullable=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    instructions: Mapped[str | None] = mapped_column(Text, nullable=True)
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Free-text range like "Q1-15" or "pages 3-10"; passed to the AI extractor.
    question_range: Mapped[str | None] = mapped_column(String(128), nullable=True)
    status: Mapped[AssignmentStatus] = mapped_column(
        Enum(AssignmentStatus, native_enum=False, length=20),
        default=AssignmentStatus.extracting,
        nullable=False,
    )
    extraction_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Required since 0047: every piece of work has a parent row carrying its
    # organization, subject and title, so the cross-kind queries filter one
    # column instead of ORing three. Create both through
    # `services/work.create_work` — never an Assignment on its own.
    work_id: Mapped[int] = mapped_column(
        ForeignKey("assessable_work.id"), nullable=False, unique=True
    )

    classified: Mapped[Classified | None] = relationship()
    questions: Mapped[list["AssignmentQuestion"]] = relationship(
        back_populates="assignment",
        cascade="all, delete-orphan",
        order_by="AssignmentQuestion.position",
    )


class QuestionDifficulty(str, enum.Enum):
    easy = "easy"
    medium = "medium"
    hard = "hard"


class AssignmentQuestion(Base):
    __tablename__ = "assignment_questions"
    # A class's homework list counts each one's questions (audit DB-04).
    __table_args__ = (Index("ix_assignment_questions_assignment_id", "assignment_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    assignment_id: Mapped[int] = mapped_column(ForeignKey("assignments.id"), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    number: Mapped[str] = mapped_column(String(16), nullable=False)
    text_summary: Mapped[str] = mapped_column(Text, nullable=False)
    max_marks: Mapped[int] = mapped_column(Integer, nullable=False)
    has_mark_scheme: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Never set today: extraction does not write it and no screen edits it, so
    # it is always NULL and readiness treats NULL as unrated (weight 1.0). If a
    # change starts setting it, it must also show it to the tutor (`PROD-1`).
    difficulty: Mapped[QuestionDifficulty | None] = mapped_column(
        Enum(QuestionDifficulty, native_enum=False, length=8), nullable=True
    )
    unseen: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    assignment: Mapped[Assignment] = relationship(back_populates="questions")
    topics: Mapped[list["QuestionTopic"]] = relationship(
        back_populates="question", cascade="all, delete-orphan"
    )


class QuestionTopic(Base):
    __tablename__ = "question_topics"
    __table_args__ = (UniqueConstraint("question_id", "topic_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    question_id: Mapped[int] = mapped_column(ForeignKey("assignment_questions.id"), nullable=False)
    topic_id: Mapped[int] = mapped_column(ForeignKey("topics.id"), nullable=False)

    question: Mapped[AssignmentQuestion] = relationship(back_populates="topics")


class SubmissionStatus(str, enum.Enum):
    submitted = "submitted"
    marking = "marking"
    ai_marked = "ai_marked"
    ai_failed = "ai_failed"
    # The AI marked every question confidently against an official mark
    # scheme: the marks count immediately and no tutor action is needed.
    auto_finalized = "auto_finalized"
    # At least one question the AI wasn't sure about (or a student has asked
    # for a remark) is waiting in the tutor's review queue.
    needs_review = "needs_review"
    # A tutor worked through the review queue and signed the submission off.
    finalized = "finalized"


# The one definition of "this submission's marks count" (AV-29). A mark is an
# outcome only once it has settled — either a tutor signed it off (finalized)
# or the AI marked every question confidently against an official scheme
# (auto_finalized). Anything earlier is a draft and must not move a grade
# shown to anyone (PROD-5). Restating this tuple locally is how three sites
# silently dropped auto_finalized work from readiness; import it instead.
SETTLED_STATUSES = (SubmissionStatus.finalized, SubmissionStatus.auto_finalized)

# What a student is told about a submission's state. Lifecycle only: they never
# see the AI's drafts or its uncertainty, so `needs_review` — which is a queue
# position for the tutor, not a fact about the work — reads as "being marked"
# like every other in-flight state.
#
# Here because three readers map it: one piece of work's page and the student
# home (`api/submissions.py`, where the home reads the whole list at once and
# derives the same values in bulk), and a parent's copy of their child's data
# (`services/data_export.py`). One table rather than a second copy of it.
PUBLIC_STATUS: dict[SubmissionStatus, str] = {
    SubmissionStatus.submitted: "submitted",
    SubmissionStatus.marking: "being_marked",
    SubmissionStatus.ai_marked: "being_marked",
    SubmissionStatus.ai_failed: "being_marked",
    SubmissionStatus.needs_review: "being_marked",
    SubmissionStatus.auto_finalized: "marked",
    SubmissionStatus.finalized: "marked",
}


class Submission(TimestampMixin, Base):
    """A student's uploaded answers to one piece of work, named by `work_id` —
    a homework assignment, a past paper or a mock, whichever its parent says.

    Making this polymorphic rather than giving each kind its own table means
    SubmissionFile, QuestionMark, marking, the review queue, the override
    audit, remark requests and evidence-building all apply to every kind with
    no extra code. Which kind it is, and whose work it is, both come off the
    parent row `work_id` points at — `kind_of()` in
    `services/submission_kind.py` names the arm, `services/work.parent_of`
    loads the assignment, past paper or mock itself (`API-20`)."""

    __tablename__ = "submissions"
    # One attempt per student per piece of work. This replaced three
    # constraints, one per arm (D6), which between them could not stop the same
    # student holding two submissions against one piece of work through two
    # different keys. One column, one rule.
    # Named, not left to the database to name. The constraint this replaced was
    # written without one in `0003`, so Postgres called it something the
    # migration that came to drop it could not guess — and SQLite, which
    # fabricates whatever name is asked for, could not show the difference
    # (`RISK-3`). A name here is what the migration can rely on later.
    __table_args__ = (
        UniqueConstraint("work_id", "student_id", name="uq_submissions_work_id_student_id"),
        # A student's own work across every piece of work — readiness,
        # averaging, mistakes and the activity poll all filter on student and
        # status without `work_id`, which the constraint above cannot serve.
        Index("ix_submissions_student_id_status", "student_id", "status"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # Which piece of work this answers — the whole of it. Until D6 there were
    # three nullable keys here instead, one per kind, with exactly one of them
    # set: reading the wrong one raised inside an authorization check, and
    # every query that spanned kinds had to join all three and OR three
    # organization columns. Adding a fourth kind meant finding every one of
    # those places, and missing one failed silently rather than loudly. The
    # parent row says both whose work it is and what kind it is, so a new kind
    # of work needs no new column here and no edit to those queries.
    work_id: Mapped[int] = mapped_column(ForeignKey("assessable_work.id"), nullable=False)
    student_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    # Past papers only, and self-declared: the platform can't measure how long
    # a student took or whether they really sat it under timed conditions. A
    # mock is the opposite — see `measured_minutes` below — and the two must
    # never be shown under the same label (`PROD-8`, `UX-20`).
    timed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    time_taken_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Mocks only, and **measured**: minutes from the server's own record of when
    # this student first opened the paper to when they handed it in. Not the
    # student's word for it, so it is never labelled self-declared. Null on a
    # mock nobody opened through the API — an older submission, or a tutor
    # entering a sitting after the fact — because a number invented to fill the
    # gap is exactly what `PROD-2` forbids.
    measured_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Whether it arrived after the mock's time was up. **Recorded, never
    # enforced** (`AV-116`): a late submission is accepted in full and flagged
    # for the tutor, because refusing it loses a student's work to punish
    # something the tutor is better placed to judge.
    submitted_late: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    attempted_at: Mapped[date | None] = mapped_column(Date, nullable=True)
    status: Mapped[SubmissionStatus] = mapped_column(
        Enum(SubmissionStatus, native_enum=False, length=16),
        default=SubmissionStatus.submitted,
        nullable=False,
    )
    ai_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The student's answers as text rather than photographed pages (AV-73, task
    # 3.3). Both may be present: a student can type most of it and photograph
    # the working. Untrusted input to the marking prompt exactly as page content
    # is — more so, because typed text is perfect-fidelity and unbounded in a
    # way handwriting is not.
    typed_answer: Mapped[str | None] = mapped_column(Text, nullable=True)
    # What the deterministic pre-marking scan found (AV-93, services/
    # injection_scan.py). Null means the scan found nothing — *or* that there
    # was no typed answer to scan; `typed_answer` is what tells those apart.
    #
    # A hit sets needs_review on every mark in the submission and the AI's
    # confidence is not consulted, so the cheapest attacks cost a tutor's glance
    # rather than a mark that counts.
    typed_flag_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    submitted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    finalized_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Set by the tag_mistakes job (4.2) when a submission has been examined
    # for mistakes. This is what separates "no mistakes were found" from
    # "nobody has looked yet" — without it the Mistake Analysis factor scored
    # a confident 100.0 for every student, because an empty mistakes table
    # looks exactly like a clean record (PROD-2).
    mistakes_analysed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    finalized_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)

    # `lazy="selectin"` — the only eager relationship in this file, and
    # deliberately so. `kind_of()` reads `work.kind` to decide which question
    # table, mark column and evidence source a submission uses, and it is
    # called from seven places that each load a submission differently. A
    # default lazy load raises `MissingGreenlet` under async, so the loading
    # would have to be remembered at every one of those sites — and forgetting
    # it would fail at runtime, not in review. Eager here cannot be forgotten.
    #
    # The price, paid knowingly: it is mapper-wide, so every query that loads
    # submissions runs one extra `WHERE work_id IN (...)` — one per query, not
    # per row — including the review queue and the activity feed, which never
    # read `work`. One batched query in exchange for removing a whole class of
    # runtime crash. If a profile ever shows it mattering, the unwind is to
    # move `selectinload(Submission.work)` to `kind_of`'s callers, and the cost
    # of that unwind is exactly the risk described above.
    work: Mapped["AssessableWork"] = relationship(lazy="selectin")
    files: Mapped[list["SubmissionFile"]] = relationship(
        back_populates="submission",
        cascade="all, delete-orphan",
        order_by="SubmissionFile.position",
    )
    marks: Mapped[list["QuestionMark"]] = relationship(
        back_populates="submission", cascade="all, delete-orphan"
    )


class SubmissionFile(Base):
    __tablename__ = "submission_files"
    # Every load of a submission's pages (`selectinload(Submission.files)`).
    __table_args__ = (Index("ix_submission_files_submission_id", "submission_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    submission_id: Mapped[int] = mapped_column(ForeignKey("submissions.id"), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    path: Mapped[str] = mapped_column(String(255), nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    mime: Mapped[str] = mapped_column(String(128), nullable=False)

    submission: Mapped[Submission] = relationship(back_populates="files")


class MarkConfidence(str, enum.Enum):
    high = "high"
    medium = "medium"
    low = "low"
    # No official mark scheme covered the question, so the AI marked it from
    # the syllabus and comparable questions. Always routed to a tutor.
    unsure = "unsure"
    # Legacy: what "unsure" was called when the AI refused to mark
    # scheme-less questions at all. Kept so old rows still read back.
    tutor_only = "tutor_only"


class QuestionMark(Base):
    """One question's mark within a submission. Exactly one of question_id
    (homework) / past_paper_question_id (past paper) / mock_question_id (mock)
    is set, matching whichever kind of work the submission is for. The matching
    column name is `kind_of(submission).mark_fk`."""

    __tablename__ = "question_marks"
    __table_args__ = (
        UniqueConstraint("submission_id", "question_id"),
        UniqueConstraint("submission_id", "past_paper_question_id"),
        UniqueConstraint("submission_id", "mock_question_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    submission_id: Mapped[int] = mapped_column(ForeignKey("submissions.id"), nullable=False)
    question_id: Mapped[int | None] = mapped_column(
        ForeignKey("assignment_questions.id"), nullable=True
    )
    mock_question_id: Mapped[int | None] = mapped_column(
        ForeignKey("mock_questions.id"), nullable=True
    )
    past_paper_question_id: Mapped[int | None] = mapped_column(
        ForeignKey("past_paper_questions.id"), nullable=True
    )
    # Set for homework marks; null for past-paper marks (which use
    # past_paper_question_id instead). Exactly one is set.
    ai_transcription: Mapped[str | None] = mapped_column(Text, nullable=True)
    ai_marks: Mapped[int | None] = mapped_column(Integer, nullable=True)
    ai_feedback: Mapped[str | None] = mapped_column(Text, nullable=True)
    ai_confidence: Mapped[MarkConfidence | None] = mapped_column(
        Enum(MarkConfidence, native_enum=False, length=16), nullable=True
    )
    # Which model and system-prompt version drafted this mark, so a bad mark
    # traces back to exactly what produced it (see services/prompts.py). Null
    # for marks drafted before AI output versioning.
    ai_model: Mapped[str | None] = mapped_column(String(64), nullable=True)
    ai_prompt_version: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # Where a tutor's rule changed this mark away from what the official mark
    # scheme alone would give, one sentence naming what the scheme required and
    # which rule was followed instead (task 3.2, AV-76 as the owner revised it).
    #
    # Null is the ordinary case — no tutor rule changed this mark — and must not
    # be read as "not checked" (PROD-2). Free text, not a flag: a boolean tells
    # a tutor that something happened and nothing about what, and the whole
    # point of recording it is that they can see the effect of what they wrote.
    #
    # This does NOT set needs_review. A mark that followed the tutor's rule
    # still auto-finalizes if it is otherwise scheme-backed and confident — the
    # tutor's rule is the authority, so nothing waits for a human (owner's
    # decision, 9 Sep 2026). AV-25's other half is untouched.
    scheme_conflict: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The AI wasn't confident enough for its mark to stand on its own (no
    # official mark-scheme coverage, or low confidence) — a tutor must look.
    needs_review: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # The AI's mark was accepted as final without a tutor touching it.
    auto_finalized: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    final_marks: Mapped[int | None] = mapped_column(Integer, nullable=True)
    final_feedback: Mapped[str | None] = mapped_column(Text, nullable=True)
    overridden: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    submission: Mapped[Submission] = relationship(back_populates="marks")
    question: Mapped[AssignmentQuestion | None] = relationship()


class MarkOverrideAudit(Base):
    """Append-only record of a tutor changing a mark that had already been
    set — whether overriding an auto-finalized AI mark or revising their own
    earlier decision. There is no API to edit or delete these: a mark dispute
    has to be answerable from the record months later.

    The one exception: a tutor's redo of an attempt (`services/attempt_redo`)
    carries every row verbatim into the append-only `attempt_redos.record` and
    removes them with the marks they point at — this key has no cascade, so
    they cannot outlive those marks. See `models/attempt_redo.py`."""

    __tablename__ = "mark_override_audit"

    # Declared here as well as in migration 0019_auto_marking_review_queue.py — the test schema is built
    # from `Base.metadata`, so an index that lives only in a migration makes the
    # suite run against a different shape than production (`DB-12`).
    __table_args__ = (Index("ix_mark_override_audit_question_mark_id", "question_mark_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    # NULL once the child's erasure has removed the mark this row pointed at; the
    # tutor's decision (old/new marks, who, when) stays without the child. No
    # ondelete here: the erasure sweep must null this key BEFORE deleting
    # question_marks, or Postgres refuses the delete.
    question_mark_id: Mapped[int | None] = mapped_column(
        ForeignKey("question_marks.id"), nullable=True
    )
    old_marks: Mapped[int | None] = mapped_column(Integer, nullable=True)
    new_marks: Mapped[int | None] = mapped_column(Integer, nullable=True)
    changed_by_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    # Free text; set to "remark_request" when the change resolves one.
    reason: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class RemarkRequestStatus(str, enum.Enum):
    open = "open"
    resolved = "resolved"


class RemarkRequest(Base):
    """A student contesting a finalized mark. Never resolved by AI — it only
    routes the question into the tutor's review queue, with the AI's original
    reasoning shown for context. The unique constraint on question_mark_id
    enforces the one-open-request-per-question cap at the database level, so a
    resolved question cannot be re-contested."""

    __tablename__ = "remark_requests"
    __table_args__ = (UniqueConstraint("question_mark_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    question_mark_id: Mapped[int] = mapped_column(ForeignKey("question_marks.id"), nullable=False)
    requested_by_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[RemarkRequestStatus] = mapped_column(
        Enum(RemarkRequestStatus, native_enum=False, length=16),
        default=RemarkRequestStatus.open,
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class JobStatus(str, enum.Enum):
    pending = "pending"
    running = "running"
    done = "done"
    failed = "failed"


class Job(TimestampMixin, Base):
    __tablename__ = "jobs"
    __table_args__ = (
        # The worker's claim query filters on exactly these two columns.
        Index("ix_jobs_status_run_after", "status", "run_after"),
        # The orphan sweep's: running rows claimed before a cutoff (task 1.5,
        # AV-84). Declared here as well as in the migration, per DB-12 — four of
        # the five older indexes exist only in migrations, so the test schema
        # differs from production, and this one is not joining them.
        Index("ix_jobs_status_claimed_at", "status", "claimed_at"),
        # The retention sweep's: finished rows created before a cutoff
        # (`services/retention.py`). Migration 0072.
        Index("ix_jobs_status_created_at", "status", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    type: Mapped[str] = mapped_column(String(32), nullable=False)
    payload: Mapped[dict] = mapped_column(JSON, nullable=False)
    status: Mapped[JobStatus] = mapped_column(
        Enum(JobStatus, native_enum=False, length=12), default=JobStatus.pending, nullable=False
    )
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Earliest time the worker may claim this job; NULL means "as soon as
    # possible". Lets a caller schedule work into the future — used to
    # coalesce bursts of readiness recomputations into one run (see
    # readiness_v2_ai.enqueue_readiness_v2_debounced).
    run_after: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Which worker holds this job, and since when (task 1.5, AV-84). Set on
    # claim, cleared on every terminal outcome, so a non-NULL pair on a
    # `running` row names the process that owes an answer for it. Without this
    # a worker killed mid-job left a row stuck in `running` forever, invisible
    # to every retry path — the queue's one unrecoverable state.
    #
    # `claimed_by` matches worker_heartbeats.worker_id but is deliberately NOT a
    # foreign key: heartbeat rows are reaped, and the orphan sweep's whole
    # signal is a claim whose worker row is *gone*. A FK would either forbid
    # that reap or cascade the evidence away.
    claimed_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )
