from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.groups import TopicOut

#: Hard cap on a classified's chapter notes.
#:
#: These notes go into the marking prompt for every submission made against
#: this classified (task 3.2's context assembler), so their length is a cost paid
#: per mark, and an unbounded field sitting in an instruction position is an
#: unbounded attack surface — the plan's own security criterion for `AV-76`.
#: Shorter than the subject's rules (`MAX_MARKING_RULES`, 8000) because this is
#: the narrow layer: what is unusual about *this classified*, not the tutor's whole
#: marking policy. Enforced server-side; a frontend limit is a courtesy.
MAX_CLASSIFIED_NOTES = 4000

#: Hard cap on a typed answer (`AV-73`, task 3.3).
#:
#: Handwriting is self-limiting; typing is not, and the whole text goes into the
#: marking prompt. 20,000 characters is roughly five thousand tokens — several
#: pages of genuine exam answers, and far short of a payload written to bury the
#: system prompt under length. Enforced server-side; the editor's own limit is a
#: courtesy.
MAX_TYPED_ANSWER = 20000


def clean_notes(value: str | None) -> str | None:
    """Whitespace-only notes are no notes at all — stored as NULL.

    "   " would make `notes` truthy, so the assembler would paste an empty
    instruction block into every marking prompt for this classified, and a surface
    would report notes that say nothing. Used by the multipart upload route as
    well as by the schema below, so the two entry points cannot disagree.
    """
    return (value or "").strip() or None


class ClassifiedOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    subject_id: int
    title: str
    file_name: str
    mark_scheme_name: str | None
    #: The chapter this classified belongs to (`AV-20`). Null for anything
    #: uploaded before task 3.1, and for a subject with no extracted chapters.
    chapter_id: int | None = None
    #: Chapter-specific marking notes (`AV-21`). Empty string rather than null:
    #: an editor binds a textarea to it and "no notes" is a finished state.
    notes: str = ""
    #: When it was added, for the Library's record of the tutor's material.
    created_at: datetime

    @field_validator("notes", mode="before")
    @classmethod
    def _notes_never_null(cls, value: object) -> object:
        return value or ""


class ClassifiedUpdate(BaseModel):
    """A full replacement of the pair the chapter-notes editor owns.

    Not a partial patch: the form holds both fields, so sending both is honest
    about what is being written and needs no unset-versus-null machinery.

    **Both fields are required**, with no defaults. A default would materialize
    for an omitted field and the handler would write it, so `{"notes": "..."}`
    would silently clear the chapter — a full replacement that reads like a
    partial one is the worst of both (cubic). Omitting either is a 422.
    """

    chapter_id: int | None
    notes: str = Field(max_length=MAX_CLASSIFIED_NOTES)

    @field_validator("notes", mode="before")
    @classmethod
    def _trimmed(cls, value: object) -> object:
        """`mode="before"`, so the cap above measures the *trimmed* text.

        Trimming only ever shortens, so the cap cannot be bypassed — but
        measuring the raw value rejects a full-length body with a trailing
        newline, which is a confusing 422 for something that would store fine.
        """
        return value.strip() if isinstance(value, str) else value


class AssignmentCreate(BaseModel):
    group_id: int
    # The lesson this homework was assigned from, if any.
    lesson_id: int | None = None
    # Omit to create an assignment without a classified; the tutor
    # types the question list directly instead.
    classified_id: int | None = None
    title: str = Field(min_length=1, max_length=255)
    instructions: str | None = None
    due_at: datetime | None = None
    question_range: str | None = Field(default=None, max_length=128)


class QuestionIn(BaseModel):
    number: str = Field(min_length=1, max_length=16)
    text_summary: str
    max_marks: int = Field(ge=1, le=200)
    has_mark_scheme: bool
    topic_ids: list[int] = []


class QuestionOut(BaseModel):
    id: int
    number: str
    text_summary: str
    max_marks: int
    has_mark_scheme: bool
    topics: list[TopicOut]


class AssignmentOut(BaseModel):
    id: int
    group_id: int
    title: str
    status: str
    due_at: datetime | None
    question_count: int
    total_marks: int
    submission_count: int = 0


class AssignmentDetail(BaseModel):
    id: int
    group_id: int
    lesson_id: int | None
    classified_id: int | None
    title: str
    instructions: str | None
    due_at: datetime | None
    question_range: str | None
    status: str
    extraction_error: str | None
    questions: list[QuestionOut]


class AssignmentAttention(BaseModel):
    """One thing on the tutor's to-do list.

    Exactly one of the three ids is set: homework, a past paper or a mock, the
    same shape `ReviewQueueItem` uses. With a `submission_id` it is a student's
    work on it; without one, the AI could not read the homework or the past
    paper itself (owner decision, 2026-10-02: an unreadable paper is the tutor's
    to check and fix). Work with reason `needs_review` is in the review queue
    too, under the same `submission_id`.
    """

    assignment_id: int | None
    past_paper_id: int | None = None
    mock_id: int | None = None
    assignment_title: str
    reason: str
    detail: str | None
    submission_id: int | None
    student_name: str | None


class StudentAssignment(BaseModel):
    id: int
    title: str
    instructions: str | None
    due_at: datetime | None
    subject_name: str
    group_name: str
    question_count: int
    total_marks: int
    submission_status: str | None
    # Whether the assignment is still open for submission (published, not closed).
    # The list includes closed assignments so their marks remain in history, so a
    # surface offering a "start" action must gate on this, not on submission
    # status alone.
    is_open: bool = True
    my_total: int | None = None
    # When this piece was marked. The student's home groups recent results under
    # YOU DID, and without a date the only honest wording is "at some point" —
    # which is not a thing worth saying. None until the marks are settled.
    finalized_at: datetime | None = None
    # Whether this student's mark was the best in their class on this piece.
    # A boolean about the reader and nothing else: no classmate's mark, count or
    # identity is transmitted, and it is shown only to the student it is about
    # (experience-design §5.1). False whenever there is nothing to compare
    # against, so the absence of a comparison never reads as a bad result.
    highest_in_class: bool = False


class MistakeRow(BaseModel):
    """What the tagging job decided about one question, as the tutor sees it.

    4.2 wrote these rows and nothing displayed them. They appear here because
    `AV-38` puts the revision on the marked-work view, and a tag nobody can
    see is not one anybody can revise.

    **Tutor-only**, like `MarkRow.scheme_conflict` and for the same reason: the
    student's view is `StudentMarkRow`, which does not carry it. What the
    student is shown about their own mistake pattern is `AV-41`, in the
    homework tab, and is 4.5's decision to make rather than this schema's.
    """

    id: int
    category_id: int
    #: Read from the join, never branched on — these are the tutor's own words
    #: (see `MistakeCategory`), so code that reads meaning into one breaks
    #: silently the moment it is renamed.
    category_name: str
    severity: int
    #: "ai" or "tutor" — who decided this tag. Shown, because "your tagging
    #: assistant said this" and "you said this" are different claims, and a
    #: tutor revising their own earlier revision should be able to tell.
    #:
    #: The two values spelled out rather than `str`: the review page branches
    #: on the exact word, so a third `MistakeSource` member added later must
    #: fail the frontend's type check rather than fall through that branch and
    #: label the AI's decision as the tutor's.
    source: Literal["ai", "tutor", "demo"]
    #: What the tagging job flagged as reading like an instruction rather than
    #: data (`SEC-20`). Null on every ordinary tag; when set, it is the whole
    #: reason this row is worth a tutor's attention.
    note: str | None = None


class MarkRow(BaseModel):
    question_id: int
    number: str
    text_summary: str
    max_marks: int
    has_mark_scheme: bool
    ai_transcription: str | None
    ai_marks: int | None
    ai_feedback: str | None
    ai_confidence: str | None
    final_marks: int | None
    final_feedback: str | None
    overridden: bool
    #: Where a tutor rule changed this mark away from what the official mark
    #: scheme alone would give — what the scheme required, and which rule was
    #: followed instead (task 3.2, `AV-76` as the owner revised it). Null is the
    #: ordinary case: no tutor rule changed this mark.
    #:
    #: **Tutor-only.** `MarkRow` is served by two routes and both go through
    #: `_tutor_submission`; the student's own view is `StudentMarkRow`, which
    #: deliberately does not carry this. "Your tutor's rule got you a mark the
    #: exam board would not have" is not a thing to tell a student.
    scheme_conflict: str | None = None
    # Why this row is (or isn't) in the tutor's review queue.
    needs_review: bool = False
    auto_finalized: bool = False
    remark_requested: bool = False
    remark_reason: str | None = None
    #: The mistake tagged against this question, or null — which is the
    #: ordinary case for a question that lost no marks, and is also what a
    #: question nobody has examined yet looks like. Absent is shown as absent
    #: (`PROD-2`); `SubmissionDetail.mistakes_analysed` is what tells the two
    #: apart.
    #: Every tag on this question, oldest first — a list because the tagging
    #: prompt asks the model for every category that applies, not just one.
    mistakes: list[MistakeRow] = Field(default_factory=list)


class MistakeRevisionIn(BaseModel):
    """A tutor's revision of one tagged mistake (`AV-38`)."""

    category_id: int
    # Bounded here rather than in the service: 1..3 is the whole scale
    # (`AV-69`), the tutor sets categories and not severities, and a 422
    # naming the field beats a row carrying a 7 that every reader then has to
    # tolerate.
    severity: int = Field(ge=1, le=3)


class TypedAnswerOut(BaseModel):
    """A student's typed answer as the tutor sees it (`AV-73`, task 3.3)."""

    text: str
    #: What the deterministic pre-marking scan matched (`AV-93`), or null when it
    #: found nothing. Its presence is why every mark on this submission is
    #: waiting for the tutor rather than counting.
    flag_reason: str | None


class SubmissionFileOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    mime: str
    position: int


class SubmissionSummary(BaseModel):
    id: int
    student_id: int
    student_name: str
    status: str
    submitted_at: datetime
    total_final: int | None
    total_max: int


class SubmissionDetail(BaseModel):
    id: int
    # Exactly one is set: homework, a past paper or a mock.
    assignment_id: int | None
    past_paper_id: int | None = None
    mock_id: int | None = None
    assignment_title: str
    student_id: int
    student_name: str
    status: str
    ai_error: str | None
    submitted_at: datetime
    # Mocks only. How long the sitting took, **measured** by the server from
    # when the student first opened the paper — never their own word for it, so
    # no screen may label it the way a past paper's self-declared `timed` is
    # labelled (`PROD-8`, `UX-20`). Null on homework, on past papers, and on a
    # mock nobody timed.
    measured_minutes: int | None = None
    # Whether a mock arrived after its time was up. `AV-116` records it and
    # **shows it to the tutor** — this field is that second half. It never
    # blocked the submission.
    #
    # `None`, not `False`, on homework and past papers: lateness is not a
    # concept there, and `False` would assert "this arrived on time" about a
    # submission nothing ever timed. Absent is shown as absent (`PROD-2`), and
    # a nullable field makes that the schema's rule rather than something every
    # screen has to remember to check `mock_id` for.
    submitted_late: bool | None = None
    files: list[SubmissionFileOut]
    #: Present only when the student typed rather than (or as well as)
    #: photographing. Tutor-facing: it carries the scan's verdict, which is not
    #: something to show the student.
    typed_answer: TypedAnswerOut | None = None
    #: The subject this work belongs to, so the review screen can load this
    #: organization's mistake categories for the revision picker without
    #: re-deriving the subject from three kind-specific ids.
    subject_id: int
    marks: list[MarkRow]
    #: Questions on this submission's piece of work with no row in their
    #: kind's topic table — derived at read time from the link rows
    #: (`PROD-14`), never stored, so it can never drift from what extraction
    #: actually linked. A bare question is ordinary, not broken: extraction
    #: only links a topic when the code matches a real one.
    bare_question_count: int
    #: Whether the tagging job has examined this submission at all
    #: (`submissions.mistakes_analysed_at`). Without it, "no mistakes found"
    #: and "nobody has looked" render identically as a page of empty tags —
    #: the exact fabrication `PROD-2` exists to stop.
    mistakes_analysed: bool
    #: Whether the attempt is locked and may be set aside so the student can
    #: hand in again ("Let them redo this"). Decided on the server by the same
    #: predicate that stops a student replacing it, so the button can never
    #: offer what the endpoint would refuse.
    can_redo: bool
    #: Whether this tutor may send the work back to the AI ("Try marking
    #: again"). Decided by the rule the retry endpoint enforces, so the button
    #: is not offered to a colleague who may only open the work.
    can_retry: bool


class MarkUpdate(BaseModel):
    question_id: int
    final_marks: int | None = Field(default=None, ge=0)
    final_feedback: str | None = None


class StudentMarkRow(BaseModel):
    # Null only for the legacy no-submission shape; needed so a student can
    # ask for a specific question to be looked at again.
    question_id: int | None = None
    number: str
    text_summary: str
    max_marks: int
    final_marks: int | None
    final_feedback: str | None
    # "open" | "resolved" | None — lets the UI disable "Request remark" once
    # this question has already been contested.
    remark_status: str | None = None


class StudentSubmissionView(BaseModel):
    submission_id: int | None = None
    status: str
    submitted_at: datetime | None
    finalized_at: datetime | None
    total: int | None
    total_max: int
    marks: list[StudentMarkRow]


class SentPageOut(BaseModel):
    """One page as the student who sent it sees it. Its own model, not the
    tutor's `SubmissionFileOut`, so a field added there cannot reach a student."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    mime: str


class SentWorkOut(BaseModel):
    """What a student handed in, and nothing about how it is being marked: a
    student may read this before their tutor returns the work."""

    submission_id: int
    #: In the order they were sent.
    pages: list[SentPageOut]
    typed_answer: str | None


class ReviewQueueItem(BaseModel):
    """One submission waiting on the tutor — the whole marking workload."""

    submission_id: int
    # Exactly one is set: the work is homework, a past paper or a mock.
    assignment_id: int | None
    past_paper_id: int | None = None
    mock_id: int | None = None
    assignment_title: str
    student_id: int
    student_name: str
    submitted_at: datetime
    # Questions the AI flagged as uncertain.
    unsure_count: int
    # Questions a student has asked to have looked at again.
    remark_request_count: int


class MarkHistoryEntry(BaseModel):
    old_marks: int | None
    new_marks: int | None
    changed_by_name: str
    reason: str | None
    created_at: datetime


class RemarkRequestCreate(BaseModel):
    reason: str | None = None


class RemarkRequestOut(BaseModel):
    id: int
    question_id: int
    status: str
    reason: str | None
    created_at: datetime
