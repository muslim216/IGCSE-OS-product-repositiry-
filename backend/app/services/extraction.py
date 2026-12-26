"""AI extraction: read a classified PDF (and optional mark scheme) and produce
the assignment's question list for the tutor to review."""

import logging
from collections.abc import Sequence
from datetime import datetime, timedelta, timezone

from pydantic import BaseModel, Field
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import release_connection
from app.models import (
    AiFeature,
    AssessableWork,
    Assignment,
    AssignmentQuestion,
    AssignmentStatus,
    Booklet,
    BookletStatus,
    Classified,
    Group,
    Job,
    JobStatus,
    Mock,
    MockQuestion,
    MockQuestionTopic,
    MockStatus,
    PastPaper,
    PastPaperQuestion,
    PastPaperQuestionTopic,
    QuestionMark,
    QuestionTopic,
    Submission,
    SubmissionStatus,
    Topic,
)
from app.services import pdf_sandbox, storage
from app.services.ai import file_block, record_usage, require_parsed, structured_complete
from app.services.job_errors import DocumentProblem, safe_job_error
from app.services.knowledge import build_tutor_context
from app.services.notifications.triggers import announce_homework_set
from app.services.question_labels import LABEL_LENGTH, distinct_labels, quoted
from app.workers.jobs import enqueue, job_timeout_seconds

log = logging.getLogger(__name__)


class ExtractedQuestion(BaseModel):
    number: str = Field(description="Question number/label exactly as printed, e.g. '1', '3b'")
    text_summary: str = Field(description="One-line summary of what the question asks")
    max_marks: int = Field(description="Maximum marks for this question")
    topic_codes: list[str] = Field(description="Syllabus topic codes this question tests")
    has_mark_scheme: bool = Field(
        description="True only if an official mark scheme / answer for this question is present in the provided documents"
    )


class ExtractionResult(BaseModel):
    questions: list[ExtractedQuestion]


class PastPaperExtractionResult(ExtractionResult):
    """Extraction result for a full past paper — same question list, plus the
    paper's own identity read off the document (the tutor no longer types it,
    task S3a)."""

    title: str = Field(
        description="The paper's full name exactly as printed on the document, e.g. "
        "'Cambridge IGCSE Physics 0625/41 Paper 4 Theory (Extended) October/November 2026'"
    )
    session_label: str = Field(
        description="The exam session printed on the paper, e.g. 'October/November 2026'"
    )
    paper_number: str = Field(
        description="The paper/component number printed on the paper, e.g. 'Paper 4'"
    )


class ExtractedPaper(BaseModel):
    """One whole exam paper found inside an uploaded booklet."""

    title: str = Field(description="The paper's full name exactly as printed on its front page")
    session_label: str = Field(
        description="The exam session printed on the paper, e.g. 'November 2026'"
    )
    paper_number: str = Field(
        description="The paper/component number printed on it, e.g. 'Paper 2'"
    )
    first_page: int = Field(
        description="1-based page of the uploaded document this paper starts on"
    )
    last_page: int = Field(
        description="1-based page of the uploaded document this paper ends on, inclusive"
    )


class BookletExtractionResult(BaseModel):
    papers: list[ExtractedPaper]


async def _clear_questions(session: AsyncSession, assignment_id: int) -> None:
    existing = (
        await session.scalars(
            select(AssignmentQuestion).where(AssignmentQuestion.assignment_id == assignment_id)
        )
    ).all()
    if not existing:
        return
    await session.execute(
        delete(QuestionTopic).where(QuestionTopic.question_id.in_([q.id for q in existing]))
    )
    await session.execute(
        delete(AssignmentQuestion).where(AssignmentQuestion.assignment_id == assignment_id)
    )


async def _awaiting_read(session: AsyncSession, assignment_id: int) -> bool:
    """Whether this homework still wants the list a read would give it, holding
    its row for the rest of the transaction.

    A failed read leaves a retry waiting a minute (`RETRY_BACKOFF_SECONDS`). By
    the time it runs, or its model call answers, the tutor may have typed the
    questions, published them, or had a later read succeed. The list is then
    theirs, and students may be working from it. The loaded row is brought up to
    date, because its copy is as old as the start of the job, and writing back a
    status it wrongly believes is already there would save nothing."""
    assignment = await session.scalar(
        select(Assignment)
        .where(Assignment.id == assignment_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return assignment is not None and assignment.status in (
        AssignmentStatus.extracting,
        AssignmentStatus.extraction_failed,
    )


async def extract_assignment(session: AsyncSession, payload: dict) -> None:
    assignment_id = payload["assignment_id"]
    assignment = await session.get(Assignment, assignment_id)
    if assignment is None:
        return
    # The class was deleted after this was queued: nothing will ever show it, so
    # no model call is made. Leaving the row untouched keeps a re-run harmless.
    if await session.scalar(select(Group.deleted_at).where(Group.id == assignment.group_id)):
        return
    if assignment.classified_id is None:
        assignment.status = AssignmentStatus.review
        return
    if not await _awaiting_read(session, assignment.id):
        return
    # Idempotency: extraction replaces the assignment's question list rather
    # than appending to it, so a worker retry (or a tutor-triggered
    # re-extraction) can't leave the assignment with two copies of every
    # question. The check above keeps this to an unpublished assignment, so no
    # QuestionMark rows reference these questions yet.
    await _clear_questions(session, assignment.id)
    try:
        await _run_extraction(session, assignment)
        if not await _awaiting_read(session, assignment.id):
            return
        # Publish straight away so students aren't blocked on the tutor coming
        # back for a second pass. _run_extraction raises when no questions were
        # found, so a published assignment always has at least one question —
        # and the tutor can still edit the list until someone submits.
        assignment.status = AssignmentStatus.published
        assignment.extraction_error = None
    except Exception as exc:
        if not session.is_active:
            await session.rollback()  # as in `_record_read_failure`
        # Homework that moved on while the model was reading keeps its state:
        # this read's failure is no longer about anything the tutor can see.
        if await _awaiting_read(session, assignment_id):
            unread = await session.get(Assignment, assignment_id)
            if unread is not None:
                unread.status = AssignmentStatus.extraction_failed
                unread.extraction_error = safe_job_error(exc)
        await session.commit()
        raise
    # Reached only when the assignment was published just above: this is the
    # usual way homework goes out, so it is where the class is told. The key is
    # the assignment, so a tutor publishing by hand afterwards does not repeat it.
    await session.flush()
    await announce_homework_set(session, assignment)


async def _run_extraction(session: AsyncSession, assignment: Assignment) -> None:
    classified = await session.get(Classified, assignment.classified_id)
    group = await session.get(Group, assignment.group_id)
    assert classified is not None
    assert group is not None
    topics = (
        await session.scalars(select(Topic).where(Topic.subject_id == group.subject_id))
    ).all()
    topic_list = "\n".join(f"- {t.code}: {t.title}" for t in topics)

    content: list[dict] = [
        file_block(await storage.read_file(classified.file_path), classified.file_mime)
    ]
    if classified.mark_scheme_path and classified.mark_scheme_mime:
        content.append(
            file_block(
                await storage.read_file(classified.mark_scheme_path), classified.mark_scheme_mime
            )
        )
    range_note = (
        f"Extract ONLY this part of the booklet: {assignment.question_range}."
        if assignment.question_range
        else "Extract ALL questions in the booklet."
    )
    content.append(
        {
            "type": "text",
            "text": (
                f"{range_note}\n\nSyllabus topics for this subject:\n{topic_list}\n\n"
                "Return the full question list."
            ),
        }
    )

    kb_context = await build_tutor_context(session, group.tutor_id, group.subject_id)

    # The cleared question list is committed here, ahead of the new one. A
    # failed read already saves it that way (the failure is recorded and
    # committed), and a retry clears and reads again (`BE-6`).
    await release_connection(session)
    response = await structured_complete(
        organization_id=group.organization_id,
        surface="extraction",
        content=content,
        output_format=ExtractionResult,
        max_tokens=16000,
        extra_system=[kb_context] if kb_context else [],
    )
    await record_usage(
        session,
        response,
        organization_id=group.organization_id,
        tutor_id=group.tutor_id,
        student_id=None,
        feature=AiFeature.extraction,
    )
    result = require_parsed(response)
    if not result.questions:
        raise DocumentProblem("No questions were found in the document")

    # Two reads of one assignment can be in flight together once the worker
    # runs several jobs at once (a retry queued after a failure, and a tutor's
    # retry). The assignment row is locked here, after the call, so they write
    # one at a time, and the second finds the first's published and keeps it
    # rather than adding a second copy of every question (`CAP-2`).
    if not await _awaiting_read(session, assignment.id):
        log.info("assignment %s was settled while it was being read; keeping it", assignment.id)
        return
    # What an earlier read that failed part-way through writing left behind.
    await _clear_questions(session, assignment.id)

    topic_by_code = {t.code: t for t in topics}
    for position, q in enumerate(result.questions):
        question = AssignmentQuestion(
            assignment_id=assignment.id,
            position=position,
            # As printed, repeats included: a tutor sees and can edit these, and
            # marking goes by a question's place in the list.
            number=q.number[:LABEL_LENGTH],
            text_summary=q.text_summary,
            max_marks=max(1, q.max_marks),
            has_mark_scheme=q.has_mark_scheme,
        )
        session.add(question)
        await session.flush()
        for code in dict.fromkeys(q.topic_codes):  # a code listed twice is one tag
            topic = topic_by_code.get(code)
            if topic is not None:
                session.add(QuestionTopic(question_id=question.id, topic_id=topic.id))


async def extract_past_paper(session: AsyncSession, payload: dict) -> None:
    """Job handler: pull the question list out of an uploaded past paper.

    Same shape as extract_assignment — a past paper is a full-paper classified
    with exam metadata, so it reuses the extraction prompt and the same
    replace-don't-append idempotency rule."""
    past_paper_id = payload["past_paper_id"]
    paper = await session.get(PastPaper, past_paper_id)
    if paper is None or paper.paper_path is None:
        return
    if not await _clear_past_paper_questions(session, paper.id):
        return
    try:
        await _run_past_paper_extraction(session, paper)
        paper.extraction_error = None
        # Inside the try, so a constraint the last rows break fails here and is
        # recorded below — not later, at the job's commit, with the reason
        # already cleared.
        await session.flush()
        # Inside the try as well: a failure queueing the waiting answers would
        # otherwise roll the new question list back with no reason recorded,
        # leaving a paper with no questions that no fix will accept.
        await _mark_waiting_attempts(session, paper)
    except Exception as exc:
        await _record_read_failure(session, past_paper_id, safe_job_error(exc))
        raise


async def _record_read_failure(session: AsyncSession, past_paper_id: int, error: str) -> None:
    """Write down why a read failed, whatever state the failure left behind.

    The ordinary failure commits as it always has: the cleared question list,
    the metered model call and the reason, together. A failure in the database
    itself, a value a column refuses at flush, leaves the session needing a
    rollback, and committing on top of it raised again, so no reason was ever
    written.
    That strands the paper once a tutor can fix it: a fix clears the reason
    before the read is queued, so a re-read failing this way left the paper
    "being read" for good, off the to-do list and refused by both fixes. So
    that session is rolled back and the reason written on a clean transaction,
    as `split_booklet` does; the model call's usage row goes with the rollback.
    """
    if not session.is_active:
        await session.rollback()
    paper = await session.get(PastPaper, past_paper_id)
    if paper is not None:
        paper.extraction_error = error
        await session.commit()


async def _mark_waiting_attempts(session: AsyncSession, paper: PastPaper) -> None:
    """Queue marking for answers that arrived before the paper could be read.

    A student can log an attempt as soon as a paper is on their list: before
    extraction has finished, or after it has failed, since students keep a
    paper the AI could not read (`hide_past_paper`). Marking that attempt
    raises "questions haven't been extracted yet", its one retry comes 60s
    later, and after that it sits in `ai_failed` with nothing that would ever
    try it again — however soon the tutor fixes the paper. The question list
    arriving is the event it was waiting for.

    Only `ai_failed`. A `submitted` attempt already has its marking job queued,
    and a second would mark the same pages twice and bill for both. That also
    makes a re-run harmless (`BE-6`): an attempt queued here is `submitted`.
    """
    waiting = (
        await session.scalars(
            select(Submission).where(
                Submission.work_id == paper.work_id,
                Submission.status == SubmissionStatus.ai_failed,
            )
        )
    ).all()
    for submission in waiting:
        submission.status = SubmissionStatus.submitted
        submission.ai_error = None
    await run_now(
        session, "mark_submission", [{"submission_id": submission.id} for submission in waiting]
    )


async def read_in_progress(session: AsyncSession, past_paper_id: int) -> bool:
    """Whether a read of this paper is running right now.

    A fix must wait for it rather than queue a second beside it: the running
    read already holds the old file, and two reads of one paper can each
    rewrite its question list — the older finishing last would leave a
    replacement marked against the questions of the copy it replaced.

    Only a claim younger than the read job's own time limit counts (the
    worker stops a read at that age, so nothing older is live). A worker stopped
    mid-read hands its job back, but one killed outright leaves it `running`
    until the orphan sweep requeues it, about half an hour later; counting that
    as a read in progress would refuse both fixes for the whole window. A read that
    old is the one /health already reports as stalled, so the fix queues a
    fresh read — which reads the current file, as would the requeued one.
    """
    live_since = datetime.now(timezone.utc) - timedelta(
        seconds=job_timeout_seconds("extract_past_paper")
    )
    running = await session.scalars(
        select(Job.payload).where(
            Job.type == "extract_past_paper",
            Job.status == JobStatus.running,
            Job.claimed_at >= live_since,
        )
    )
    return any(p.get("past_paper_id") == past_paper_id for p in running.all())


async def queue_past_paper_read(session: AsyncSession, past_paper_id: int) -> None:
    """Read a paper's questions again, now — the tutor's fix for a paper the AI
    could not read (owner decision, 2026-10-02)."""
    await run_now(session, "extract_past_paper", [{"past_paper_id": past_paper_id}])


async def run_now(
    session: AsyncSession,
    job_type: str,
    payloads: list[dict],
    *,
    waiting: Sequence[Job] | None = None,
) -> None:
    """Queue a job per payload to run now, bringing forward a retry already
    waiting for the same work instead of queueing a second beside it.

    A failed job is retried once, a minute later (`RETRY_BACKOFF_SECONDS`), and
    the moment a tutor presses "Try again" is usually inside that minute. Two
    jobs would do the same work twice and pay for both model calls — harmless
    by `BE-6`, but billed. The waiting retry is made a fresh job instead, due
    now with its attempts back to zero: whatever made it fail is what has just
    changed.

    The bring-forward is one conditional UPDATE, guarded on the job still being
    `pending`, for the reason `invites.consume` guards its write: the worker can
    claim a job between the read below and this write, and a job already
    running has read the old state — on a replaced paper, the old file this
    request is about to delete. A claimed job matches nothing, so its payload
    is queued afresh and the new run is the one that sees the change.

    `waiting` is the pending jobs of `job_type`, for a caller that already has
    them. Payloads are compared in Python because `payload` is JSON, which
    Postgres cannot compare for equality (as in `services/narrative.py`).
    """
    if not payloads:
        return
    if waiting is None:
        waiting = (
            await session.scalars(
                select(Job).where(Job.type == job_type, Job.status == JobStatus.pending)
            )
        ).all()
    matching = {job.id: job.payload for job in waiting if job.payload in payloads}
    brought_forward: list[dict] = []
    if matching:
        claimed = await session.scalars(
            update(Job)
            .where(Job.id.in_(matching), Job.status == JobStatus.pending)
            .values(run_after=None, attempts=0)
            .returning(Job.id)
            .execution_options(synchronize_session=False)
        )
        brought_forward = [matching[job_id] for job_id in claimed.all()]
    for payload in payloads:
        if payload not in brought_forward:
            await enqueue(session, job_type, payload)


async def _clear_past_paper_questions(session: AsyncSession, past_paper_id: int) -> bool:
    """Empty the question list so extraction can rebuild it.

    Returns False when the list is settled and must not be rebuilt — the caller
    has to abandon the whole job then, not just skip the delete. Returning None
    and letting extraction run on regardless is the bug this signature exists to
    make impossible: the delete is skipped but the insert is not, so the paper
    ends up holding two question lists.
    """
    existing = (
        await session.scalars(
            select(PastPaperQuestion).where(PastPaperQuestion.past_paper_id == past_paper_id)
        )
    ).all()
    if not existing:
        return True
    question_ids = [q.id for q in existing]
    # Once anyone has been marked against this question list it is settled: a
    # re-run (an orphan reclaim, `BE-6`) must not delete rows `question_marks`
    # points at — on Postgres that is an FK violation that fails the job for
    # good — and must not add a second list beside it either.
    if await session.scalar(
        select(QuestionMark.id)
        .where(QuestionMark.past_paper_question_id.in_(question_ids))
        .limit(1)
    ):
        return False
    await session.execute(
        delete(PastPaperQuestionTopic).where(PastPaperQuestionTopic.question_id.in_(question_ids))
    )
    await session.execute(
        delete(PastPaperQuestion).where(PastPaperQuestion.past_paper_id == past_paper_id)
    )
    return True


async def _run_past_paper_extraction(session: AsyncSession, paper: PastPaper) -> None:
    assert paper.paper_path is not None
    assert paper.paper_mime is not None
    topics = (
        await session.scalars(select(Topic).where(Topic.subject_id == paper.subject_id))
    ).all()
    topic_list = "\n".join(f"- {t.code}: {t.title}" for t in topics)

    content: list[dict] = [file_block(await storage.read_file(paper.paper_path), paper.paper_mime)]
    if paper.mark_scheme_path and paper.mark_scheme_mime:
        content.append(
            file_block(await storage.read_file(paper.mark_scheme_path), paper.mark_scheme_mime)
        )
    content.append(
        {
            "type": "text",
            "text": (
                "This is a full past paper"
                + (f" worth {paper.total_marks} marks" if paper.total_marks else "")
                + ". Extract every question in it, in order.\n\n"
                f"Syllabus topics for this subject:\n{topic_list}\n\n"
                "Return the full question list."
            ),
        }
    )

    await release_connection(session)
    response = await structured_complete(
        organization_id=paper.organization_id,
        surface="extraction",
        content=content,
        output_format=PastPaperExtractionResult,
        max_tokens=16000,
    )
    await record_usage(
        session,
        response,
        organization_id=paper.organization_id,
        tutor_id=paper.tutor_id,
        student_id=None,
        feature=AiFeature.extraction,
    )
    result = require_parsed(response)
    if not result.questions:
        raise DocumentProblem("No questions were found in the past paper")
    # Clamped to the column widths, the same way the question labels are below.
    # Nothing bounds what a model reads off a document, and an over-long value
    # does not fail cleanly: the assignment is flushed inside the question
    # loop, so Postgres raises there, the transaction aborts, and the `commit()`
    # that would have recorded `extraction_error` for the tutor raises too. The
    # paper then sits "Untitled paper" for good with nothing explaining why.
    # SQLite does not enforce VARCHAR length, so no test would ever show it
    # (`RISK-3`).
    # Written once, on the run that first names the paper, and never again.
    #
    # A plain overwrite is idempotent against the same payload, which is all
    # `BE-6` asks for — but it is not idempotent against a *tutor edit*, and
    # that is the state task 3.5 creates: an upload's papers are named by the
    # AI, corrected by the tutor, and only then do their question lists get
    # extracted. That second job would land here and overwrite the correction
    # with a fresh read of a file holding a dozen papers — frequently wrong as
    # well as unwanted, with no audit row. `PROD-7` gives the tutor final
    # authority over everything the AI produces, and `mark_submission` already
    # takes this exact posture: it never overwrites a tutor-finalized mark.
    if paper.title is None:
        paper.title = result.title[:255]
        paper.session_label = result.session_label[:64]
        paper.paper_number = result.paper_number[:32]
        # The parent carries the same title, so the cross-kind queries can name
        # a piece of work without joining down to its own table. Written here
        # rather than left to drift: this is the only place a past paper is
        # ever named.
        work = await session.get(AssessableWork, paper.work_id)
        if work is not None:
            work.title = paper.title

    topic_by_code = {t.code: t for t in topics}
    labels = distinct_labels([q.number for q in result.questions])
    for position, (q, label) in enumerate(zip(result.questions, labels, strict=True)):
        question = PastPaperQuestion(
            past_paper_id=paper.id,
            position=position,
            number=label,
            text_summary=q.text_summary,
            max_marks=max(1, q.max_marks),
            # A past paper always ships with its official scheme (enforced at
            # upload), so coverage is per-question from the extractor.
            has_mark_scheme=q.has_mark_scheme,
            ai_model=response.model,
            ai_prompt_version=response.prompt_version,
        )
        session.add(question)
        await session.flush()
        # A code listed twice is one tag. The table is unique on (question_id,
        # topic_id), and a repeat failed the whole read at flush.
        for code in dict.fromkeys(q.topic_codes):
            topic = topic_by_code.get(code)
            if topic is not None:
                session.add(PastPaperQuestionTopic(question_id=question.id, topic_id=topic.id))
    if paper.total_marks is None:
        paper.total_marks = sum(max(1, q.max_marks) for q in result.questions)


async def extract_mock(session: AsyncSession, payload: dict) -> None:
    """Job handler: pull the question list out of a mock paper (task 3.4, AV-26).

    Same shape as extract_past_paper — a mock is a tutor's own full paper, so it
    reuses the extraction prompt and the same replace-don't-append idempotency
    rule (`BE-6`). Unlike a past paper it carries a status, because a mock is not
    visible to the students it is set for until extraction has produced
    something to sit."""
    mock_id = payload["mock_id"]
    mock = await session.get(Mock, mock_id)
    if mock is None:
        return
    if not await _clear_mock_questions(session, mock.id):
        return
    try:
        await _run_mock_extraction(session, mock)
        mock.status = MockStatus.published
        mock.extraction_error = None
        # Inside the try, for the reason `extract_past_paper` gives.
        await session.flush()
    except Exception as exc:
        if not session.is_active:
            await session.rollback()  # as in `_record_read_failure`
        unread = await session.get(Mock, mock_id)
        if unread is not None:
            unread.status = MockStatus.extraction_failed
            unread.extraction_error = safe_job_error(exc)
            await session.commit()
        raise


async def _clear_mock_questions(session: AsyncSession, mock_id: int) -> bool:
    """As `_clear_past_paper_questions` — False means the list is settled and
    the caller must abandon the job rather than rebuild it."""
    existing = (
        await session.scalars(select(MockQuestion).where(MockQuestion.mock_id == mock_id))
    ).all()
    if not existing:
        return True
    question_ids = [q.id for q in existing]
    # Once anyone has been marked against this question list it is settled: a
    # re-run (an orphan reclaim, `BE-6`) must not delete rows `question_marks`
    # points at — on Postgres that is an FK violation that fails the job for
    # good — and must not add a second list beside it either.
    if await session.scalar(
        select(QuestionMark.id).where(QuestionMark.mock_question_id.in_(question_ids)).limit(1)
    ):
        return False
    await session.execute(
        delete(MockQuestionTopic).where(MockQuestionTopic.question_id.in_(question_ids))
    )
    await session.execute(delete(MockQuestion).where(MockQuestion.mock_id == mock_id))
    return True


async def _run_mock_extraction(session: AsyncSession, mock: Mock) -> None:
    topics = (await session.scalars(select(Topic).where(Topic.subject_id == mock.subject_id))).all()
    topic_list = "\n".join(f"- {t.code}: {t.title}" for t in topics)

    content: list[dict] = [file_block(await storage.read_file(mock.paper_path), mock.paper_mime)]
    if mock.mark_scheme_path and mock.mark_scheme_mime:
        content.append(
            file_block(await storage.read_file(mock.mark_scheme_path), mock.mark_scheme_mime)
        )
    content.append(
        {
            "type": "text",
            "text": (
                f"This is a mock exam paper titled {quoted(mock.title)}"
                + (f" worth {mock.total_marks} marks" if mock.total_marks else "")
                + ". Extract every question in it, in order.\n\n"
                f"Syllabus topics for this subject:\n{topic_list}\n\n"
                "Return the full question list."
            ),
        }
    )

    kb_context = await build_tutor_context(session, mock.tutor_id, mock.subject_id)
    await release_connection(session)
    response = await structured_complete(
        organization_id=mock.organization_id,
        surface="extraction",
        content=content,
        output_format=ExtractionResult,
        max_tokens=16000,
        extra_system=[kb_context] if kb_context else [],
    )
    await record_usage(
        session,
        response,
        organization_id=mock.organization_id,
        tutor_id=mock.tutor_id,
        student_id=None,
        feature=AiFeature.extraction,
    )
    result = require_parsed(response)
    if not result.questions:
        raise DocumentProblem("No questions were found in the mock paper")

    topic_by_code = {t.code: t for t in topics}
    labels = distinct_labels([q.number for q in result.questions])
    for position, (q, label) in enumerate(zip(result.questions, labels, strict=True)):
        question = MockQuestion(
            mock_id=mock.id,
            position=position,
            number=label,
            text_summary=q.text_summary,
            max_marks=max(1, q.max_marks),
            # A mock's scheme is optional, so coverage is per-question from the
            # extractor and only means anything when a scheme was attached at
            # all — _mock_source ANDs the two before a mark may auto-finalize.
            has_mark_scheme=q.has_mark_scheme,
            ai_model=response.model,
            ai_prompt_version=response.prompt_version,
        )
        session.add(question)
        await session.flush()
        for code in dict.fromkeys(q.topic_codes):
            topic = topic_by_code.get(code)
            if topic is not None:
                session.add(MockQuestionTopic(question_id=question.id, topic_id=topic.id))
    if mock.total_marks is None:
        mock.total_marks = sum(max(1, q.max_marks) for q in result.questions)


async def extract_booklet(session: AsyncSession, payload: dict) -> None:
    """Job handler: read an uploaded booklet into a draft list of the papers inside it.

    Same shape as extract_past_paper, one level up: this reads the *table of
    papers*, not the question list, and writes it to `booklet.draft` for the
    tutor to correct before it becomes PastPaper rows."""
    booklet = await session.get(Booklet, payload["booklet_id"])
    if booklet is None or booklet.file_path is None or booklet.file_mime is None:
        return
    # An applied booklet's paper list is settled — it already became PastPaper
    # rows. A re-run (an orphan reclaim, `BE-6`) must not overwrite the draft
    # those rows were created from, which is the tutor's corrected list, not the
    # AI's (`PROD-7`). A file found too complex is settled too: reading it again
    # would meet the same limit.
    if booklet.status in (BookletStatus.applied, BookletStatus.too_complex):
        return
    try:
        await _run_booklet_extraction(session, booklet)
        booklet.status = BookletStatus.review
        booklet.error = None
    except Exception as exc:
        booklet.status = (
            BookletStatus.too_complex
            if isinstance(exc, pdf_sandbox.PdfTooComplex)
            else BookletStatus.extraction_failed
        )
        booklet.error = safe_job_error(exc)
        await session.commit()
        raise


async def _read_papers(
    session: AsyncSession, booklet: Booklet, path: str, mime: str
) -> list[ExtractedPaper]:
    """One AI pass over one document, metered. The booklet file and the mark
    scheme each get their own call: page ranges are the whole point of the
    output, and a scheme's page 4 is not the paper's page 4 — one call over both
    documents returns ranges with no way to tell which document they index."""
    await release_connection(session)
    response = await structured_complete(
        organization_id=booklet.organization_id,
        surface="booklet",
        content=[file_block(await storage.read_file(path), mime)],
        output_format=BookletExtractionResult,
        max_tokens=16000,
    )
    await record_usage(
        session,
        response,
        organization_id=booklet.organization_id,
        tutor_id=booklet.tutor_id,
        student_id=None,
        feature=AiFeature.extraction,
    )
    return require_parsed(response).papers


def _paper_dict(paper: ExtractedPaper) -> dict:
    # Clamped to the widths of the PastPaper columns these become on apply, so
    # an over-long value fails now (visibly, in the draft) rather than at the
    # insert, where SQLite would never have shown it (`RISK-3`).
    return {
        "title": paper.title[:255],
        "session_label": paper.session_label[:64],
        "paper_number": paper.paper_number[:32],
        "first_page": paper.first_page,
        "last_page": paper.last_page,
    }


def _paper_key(paper: ExtractedPaper) -> tuple[str, str]:
    return (paper.session_label.strip().casefold(), paper.paper_number.strip().casefold())


def _papers(count: int) -> str:
    return f"{count} paper" if count == 1 else f"{count} papers"


def _scheme_mismatch(
    papers: list[ExtractedPaper], scheme_papers: list[ExtractedPaper]
) -> str | None:
    """One plain sentence for the tutor when the two documents do not describe
    the same papers, or None when they agree.

    Never resolves the disagreement: which document is right is a judgement
    about two files only the tutor has seen (`PROD-7`), and silently trusting
    either one would attach the wrong scheme to a paper that then auto-finalizes
    marks against it."""
    booklet_keys = [_paper_key(p) for p in papers]
    scheme_keys = [_paper_key(p) for p in scheme_papers]
    if booklet_keys == scheme_keys:
        return None
    if len(booklet_keys) != len(scheme_keys):
        return (
            f"The mark scheme lists {_papers(len(scheme_keys))} but the booklet has "
            f"{len(booklet_keys)}."
        )
    for paper, key in zip(papers, booklet_keys, strict=True):
        if key not in scheme_keys:
            return (
                f"The booklet has {paper.paper_number} ({paper.session_label}) but the "
                "mark scheme does not."
            )
    for paper, key in zip(scheme_papers, scheme_keys, strict=True):
        if key not in booklet_keys:
            return (
                f"The mark scheme has {paper.paper_number} ({paper.session_label}) but the "
                "booklet does not."
            )
    return "The booklet and the mark scheme list the same papers, but in a different order."


async def _run_booklet_extraction(session: AsyncSession, booklet: Booklet) -> None:
    assert booklet.file_path is not None
    assert booklet.file_mime is not None
    # Counted because approval needs it: a page range running past the end of
    # the document is refused there, before anything is cut. In the sandbox,
    # because counting parses the tutor's file (`services/pdf_sandbox.py`).
    #
    # Counted first, before the AI read, so a file too complex to parse fails
    # here without paying for a model call over it. That failure is final
    # (`PdfTooComplex` is not caught): it used to leave the count absent and
    # carry on, which let the same file reach approval and be cut. A file that
    # merely cannot be parsed is not hostile, and the AI may still read its
    # list, so its count is left absent rather than guessed (`PROD-2`).
    data = await storage.read_file(booklet.file_path)
    # The count can wait behind another file for the heavy-work lock, so the
    # connection goes back to the pool first (`CAP-6`).
    await release_connection(session)
    try:
        page_count: int | None = await pdf_sandbox.page_count(data)
    except pdf_sandbox.PdfTooComplex:
        raise
    except ValueError:
        page_count = None
    del data

    papers = await _read_papers(session, booklet, booklet.file_path, booklet.file_mime)
    if not papers:
        raise DocumentProblem("No papers were found in the booklet")
    booklet.page_count = page_count

    scheme_papers: list[ExtractedPaper] | None = None
    mismatch: str | None = None
    if booklet.mark_scheme_path and booklet.mark_scheme_mime:
        try:
            scheme_papers = await _read_papers(
                session, booklet, booklet.mark_scheme_path, booklet.mark_scheme_mime
            )
        except Exception as exc:  # noqa: BLE001 — a bad scheme must not fail the booklet
            # An unreadable mark scheme is not a failed extraction: the papers
            # are what the tutor is approving, and a scheme is what makes a mark
            # eligible to auto-finalize, not what makes the booklet usable. The
            # reason is surfaced in the same field the tutor already reads for
            # scheme trouble rather than swallowed.
            scheme_papers = None
            mismatch = f"The mark scheme could not be read: {exc or exc.__class__.__name__}"
        else:
            mismatch = _scheme_mismatch(papers, scheme_papers)

    # Replaced wholesale, never appended to (`BE-6`).
    booklet.draft = {
        "papers": [_paper_dict(p) for p in papers],
        "scheme_papers": (
            [_paper_dict(p) for p in scheme_papers] if scheme_papers is not None else None
        ),
        "scheme_mismatch": mismatch,
    }


# Each `*_given_up` below is the `on_give_up` hook for one handler above (see
# `register_handler` in app/workers/jobs.py). It runs once that handler's job has
# failed for good, and matters only when the handler never got to say so itself:
# the worker stopped it at its time limit, or died holding it. So each changes
# a row only while it still shows as in progress, and leaves one the handler
# already marked, or one that has moved on since, as it is.


async def assignment_read_given_up(session: AsyncSession, payload: dict, error: str) -> None:
    await session.execute(
        update(Assignment)
        .where(
            Assignment.id == payload["assignment_id"],
            Assignment.status == AssignmentStatus.extracting,
        )
        .values(status=AssignmentStatus.extraction_failed, extraction_error=error)
    )


async def past_paper_read_given_up(session: AsyncSession, payload: dict, error: str) -> None:
    # A past paper has no status. A stopped read leaves no questions and no
    # reason, and with no reason both fixes refuse it (`_require_unread` in
    # api/past_papers.py), so the tutor could never try again. A read that
    # finished always has questions: one that finds none raises.
    await session.execute(
        update(PastPaper)
        .where(
            PastPaper.id == payload["past_paper_id"],
            PastPaper.extraction_error.is_(None),
            ~select(PastPaperQuestion.id)
            .where(PastPaperQuestion.past_paper_id == PastPaper.id)
            .exists(),
        )
        .values(extraction_error=error)
    )


async def mock_read_given_up(session: AsyncSession, payload: dict, error: str) -> None:
    await session.execute(
        update(Mock)
        .where(Mock.id == payload["mock_id"], Mock.status == MockStatus.extracting)
        .values(status=MockStatus.extraction_failed, extraction_error=error)
    )


async def booklet_read_given_up(session: AsyncSession, payload: dict, error: str) -> None:
    await session.execute(
        update(Booklet)
        .where(Booklet.id == payload["booklet_id"], Booklet.status == BookletStatus.extracting)
        .values(status=BookletStatus.extraction_failed, error=error)
    )
