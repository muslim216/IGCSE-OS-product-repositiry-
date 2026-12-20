"""Readiness Engine v2 — Layer 1 DB-facing orchestration.

Queries the DB, builds the plain dataclasses services/readiness_factors.py's
pure functions need, and persists one FactorEvaluation row per factor for a
(student, subject) computation run — topic-level for Topic Mastery,
subject-level for the other five. This module does no AI calls and is kept
out of any HTTP request path; it's only ever invoked from the
compute_readiness_v2 background job (Layer 2, services/readiness_v2_ai.py),
per the "run out-of-band" rule for deterministic computation.
"""

from collections.abc import Sequence
from dataclasses import replace
from datetime import datetime, timezone

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    SETTLED_STATUSES,
    AssessableWork,
    Assessment,
    AssessmentScore,
    Assignment,
    AssignmentQuestion,
    AssignmentStatus,
    Chapter,
    Evidence,
    EvidenceSource,
    FactorEvaluation,
    Group,
    GroupMember,
    Lesson,
    LessonTopic,
    Mistake,
    MistakeCategory,
    PastPaper,
    PastPaperAttempt,
    QuestionMark,
    ReadinessFactor,
    Submission,
    TeachingPlan,
    TeachingPlanStatus,
    Topic,
)
from app.services.evidence import COUNTS_FOR_READINESS
from app.services.readiness_factors import (
    HALF_LIFE_DAYS,
    NO_DATA,
    AssessmentPoint,
    ClassPastPaperPlan,
    FactorResult,
    HomeworkPoint,
    MarkedQuestion,
    MistakePoint,
    PastPaperAttemptPoint,
    TopicCoverage,
    TutorEstimate,
    assessment_performance,
    chapter_mastery,
    homework_performance,
    mistake_analysis,
    past_paper_performance,
    past_paper_phase_started,
    syllabus_coverage,
    topic_mastery,
)
from app.services.submission_kind import HOMEWORK, PAST_PAPER
from app.services.taught_before import taught_before_topic_ids

# A topic's Topic Mastery score at/above this is considered "mastered" for
# the Syllabus Coverage factor. Not the tutor's weak threshold
# (readiness_config.DEFAULT_WEAK_THRESHOLD): "mastered, for coverage" and "weak,
# for surfacing" are different lines — never merge them.
MASTERY_THRESHOLD = 75.0


def _factor_row(
    evaluation_run_id: str,
    student_id: int,
    subject_id: int,
    factor: ReadinessFactor,
    result: FactorResult,
    topic_id: int | None = None,
    chapter_id: int | None = None,
    half_life_days: float | None = None,
) -> FactorEvaluation:
    # A factor that decays records the half-life it was scored with: the
    # setting is the tutor's and can change, so without it a stored score
    # cannot be traced to the decay that produced it (PROD-1). A copy — the
    # shared NO_DATA result's detail must never be written through.
    detail = result.detail
    if half_life_days is not None and result.score is not None:
        detail = {**detail, "half_life_days": half_life_days}
    return FactorEvaluation(
        evaluation_run_id=evaluation_run_id,
        student_id=student_id,
        subject_id=subject_id,
        topic_id=topic_id,
        chapter_id=chapter_id,
        factor=factor,
        score=result.score,
        confidence=result.confidence,
        evidence_count=result.evidence_count,
        detail=detail,
    )


# The kinds of work whose marked questions build a topic's mastery.
#
# Past papers joined homework on 2026-10-02, when the product owner decided
# they should feed topic scores — "they matter a lot". Before that a past-paper
# mark reached the Past Paper factor and the topic's evidence rows but never
# its mastery score, so a student's topic bar ignored the work most like the
# real exam. Mocks are not here: whether a mock's marks count is the owner's
# decision, and it has not been made.
TOPIC_MASTERY_KINDS = (HOMEWORK, PAST_PAPER)


async def _marked_questions_by_topic(
    session: AsyncSession, student_id: int, topic_ids: Sequence[int]
) -> dict[int, list[MarkedQuestion]]:
    """Every settled, marked question the student answered, under each topic
    it is tagged with: one query per kind of work, not one per topic (`PERF-5`).

    A question tagged with two topics counts towards both, as homework always
    has; a question tagged with none counts towards no topic. Every topic asked
    about gets a list, an empty one when nothing is marked against it.
    """
    by_topic: dict[int, list[MarkedQuestion]] = {topic_id: [] for topic_id in topic_ids}
    if not topic_ids:
        return by_topic
    for kind in TOPIC_MASTERY_KINDS:
        question_model = kind.question_model
        tag = kind.topic_model
        rows = (
            await session.execute(
                select(tag.topic_id, QuestionMark.final_marks, question_model, Submission)
                .select_from(QuestionMark)
                .join(question_model, question_model.id == getattr(QuestionMark, kind.mark_fk))
                .join(Submission, Submission.id == QuestionMark.submission_id)
                # The question must belong to the very work the submission
                # answers. A mark pointing elsewhere is not one this student
                # earned on that question, and evidence would disagree.
                .join(
                    kind.parent_model,
                    (kind.parent_model.id == getattr(question_model, kind.parent_fk))
                    & (kind.parent_model.work_id == Submission.work_id),
                )
                .join(tag, tag.question_id == question_model.id)
                .where(
                    tag.topic_id.in_(topic_ids),
                    Submission.student_id == student_id,
                    Submission.status.in_(SETTLED_STATUSES),
                    QuestionMark.final_marks.is_not(None),
                )
            )
        ).all()
        for topic_id, final_marks, question, submission in rows:
            # Only homework questions carry a difficulty; an unrated question
            # weighs what a medium one does.
            difficulty = getattr(question, "difficulty", None)
            by_topic[topic_id].append(
                MarkedQuestion(
                    difficulty=difficulty.value if difficulty else None,
                    pct=(final_marks / question.max_marks * 100) if question.max_marks else 0.0,
                    # When the mark settled — never a past paper's
                    # `attempted_at`. That date is self-declared (`PROD-8`),
                    # and decay keyed on it would let a student backdate a
                    # weak paper until it faded out of the score.
                    occurred_at=submission.finalized_at or submission.submitted_at,
                )
            )
    return by_topic


async def _class_past_paper_plans(
    session: AsyncSession, student_id: int, subject_id: int
) -> list[ClassPastPaperPlan | None]:
    """One entry per class of the subject the student is in: its accepted
    plan, or None. `accepted` sits in the join condition, not the WHERE, so a
    class with only a draft (or no plan) still comes back as a row — a WHERE
    would drop it and the gate would read it as "no such class". Nothing reads
    a draft plan (task 6.4)."""
    rows = (
        await session.execute(
            select(TeachingPlan.id, TeachingPlan.past_paper_start_date)
            .select_from(GroupMember)
            .join(Group, Group.id == GroupMember.group_id)
            .outerjoin(
                TeachingPlan,
                (TeachingPlan.group_id == Group.id)
                & (TeachingPlan.status == TeachingPlanStatus.accepted),
            )
            .where(GroupMember.student_id == student_id, Group.subject_id == subject_id)
        )
    ).all()
    return [ClassPastPaperPlan(start) if plan_id is not None else None for plan_id, start in rows]


async def _past_paper_attempts(
    session: AsyncSession, student_id: int, subject_id: int
) -> list[PastPaperAttemptPoint]:
    rows = (
        (
            await session.execute(
                select(PastPaperAttempt)
                .join(PastPaper, PastPaper.id == PastPaperAttempt.past_paper_id)
                .where(
                    PastPaper.subject_id == subject_id, PastPaperAttempt.student_id == student_id
                )
            )
        )
        .scalars()
        .all()
    )
    # An attempt with no usable marks is OMITTED, never scored (PROD-2, PROD-5).
    # `raw_marks` is null until the submission behind the attempt settles — the
    # model says so — so this is the ordinary state of work in progress, not an
    # edge case. Scoring it 0.0 would drag Past Paper Performance down for a
    # student whose paper simply has not been marked yet, and the factor cannot
    # tell a fabricated zero from an earned one. `max_marks` is NOT NULL, so the
    # zero-denominator guard is the genuinely exceptional half of this.
    return [
        PastPaperAttemptPoint(
            pct=a.raw_marks / a.max_marks * 100,
            timed=a.timed,
            attempted_at=a.attempted_at,
        )
        for a in rows
        if a.raw_marks is not None and a.max_marks
    ]


async def _homework_assignment_rows(session: AsyncSession, student_id: int, subject_id: int):
    return (
        await session.execute(
            select(Assignment, Submission)
            .join(Group, Group.id == Assignment.group_id)
            .join(GroupMember, GroupMember.group_id == Group.id)
            .outerjoin(
                Submission,
                (Submission.work_id == Assignment.work_id) & (Submission.student_id == student_id),
            )
            .where(
                GroupMember.student_id == student_id,
                Group.subject_id == subject_id,
                Assignment.status.in_([AssignmentStatus.published, AssignmentStatus.closed]),
                # Deleting a class must not turn homework into a miss. Once the
                # class is gone the student cannot hand in what was still open,
                # so work not yet due at deletion (or with no due date) drops
                # out of the count; work already overdue then keeps counting
                # exactly as before. Handed-in work always counts (PROD-5).
                or_(
                    Group.deleted_at.is_(None),
                    Submission.id.is_not(None),
                    Assignment.due_at <= Group.deleted_at,
                ),
            )
        )
    ).all()


async def _homework_points(
    session: AsyncSession, student_id: int, subject_id: int
) -> list[HomeworkPoint]:
    rows = await _homework_assignment_rows(session, student_id, subject_id)
    points: list[HomeworkPoint] = []
    for assignment, submission in rows:
        if submission is None or submission.status not in SETTLED_STATUSES:
            points.append(
                HomeworkPoint(
                    submitted=submission is not None,
                    pct=None,
                )
            )
            continue
        marks = (
            await session.scalars(
                select(QuestionMark).where(QuestionMark.submission_id == submission.id)
            )
        ).all()
        total_max = (
            await session.scalar(
                select(func.coalesce(func.sum(AssignmentQuestion.max_marks), 0)).where(
                    AssignmentQuestion.assignment_id == assignment.id
                )
            )
        ) or 0
        total_final = sum(m.final_marks or 0 for m in marks)
        # Pre-existing: an assignment with no questions divides by zero here and
        # falls back to 0.0 rather than "no data" — a separate defect from this
        # change, left as-is (noted in the 5.1 PR).
        pct = (total_final / total_max * 100) if total_max else 0.0
        points.append(HomeworkPoint(submitted=True, pct=pct))
    return points


async def _assessment_points(
    session: AsyncSession, student_id: int, subject_id: int
) -> list[AssessmentPoint]:
    rows = (
        await session.execute(
            select(AssessmentScore, Assessment)
            .join(Assessment, Assessment.id == AssessmentScore.assessment_id)
            .where(AssessmentScore.student_id == student_id, Assessment.subject_id == subject_id)
        )
    ).all()
    return [
        AssessmentPoint(
            pct=(score.marks / score.max_marks * 100) if score.max_marks else 0.0,
            occurred_at=datetime(
                assessment.date.year,
                assessment.date.month,
                assessment.date.day,
                tzinfo=timezone.utc,
            ),
        )
        for score, assessment in rows
    ]


async def _topic_coverage(
    session: AsyncSession,
    student_id: int,
    subject_id: int,
    mastery_by_topic: dict[int, float | None],
    topics: Sequence[Topic],
) -> list[TopicCoverage]:
    topic_ids = {t.id for t in topics}

    # Not `taught_before.class_coverage` (T-084): that answers for one class, and a
    # student's coverage is the union over every class they belong to. The two
    # sources are the same, so if what counts as taught changes there, change it here.
    taught_ids = set(
        (
            await session.scalars(
                select(LessonTopic.topic_id)
                .join(Lesson, Lesson.id == LessonTopic.lesson_id)
                .join(Group, Group.id == Lesson.group_id)
                .join(GroupMember, GroupMember.group_id == Group.id)
                .where(GroupMember.student_id == student_id, LessonTopic.topic_id.in_(topic_ids))
                .distinct()
            )
        ).all()
    )
    # A topic the tutor marked as taught before Avora counts exactly as a taught
    # lesson topic (task 9.1b). One query over the student's classes, not per class.
    member_group_ids = (
        await session.scalars(
            select(GroupMember.group_id).where(GroupMember.student_id == student_id)
        )
    ).all()
    taught_ids |= await taught_before_topic_ids(session, member_group_ids, topic_ids=topic_ids)
    # Owner decision (2026-09-23): coverage counts marked work only. A tutor's
    # estimate is their opinion entered before any work exists, not practice —
    # excluded here so "practised" never reads a self-declared score as
    # evidence the student has actually done anything (PROD-8). Nor does an
    # observation: it is a profile note, not practice (PROD-15).
    practiced_ids = set(
        (
            await session.scalars(
                select(Evidence.topic_id)
                .where(
                    Evidence.student_id == student_id,
                    Evidence.topic_id.in_(topic_ids),
                    Evidence.source_type != EvidenceSource.tutor_estimate,
                    COUNTS_FOR_READINESS,
                )
                .distinct()
            )
        ).all()
    )

    return [
        TopicCoverage(
            taught=topic.id in taught_ids,
            practiced=topic.id in practiced_ids,
            mastered=(mastery_by_topic.get(topic.id) or 0) >= MASTERY_THRESHOLD,
        )
        for topic in topics
    ]


async def _mistake_points_and_analysed(
    session: AsyncSession, student_id: int, subject_id: int
) -> tuple[list[MistakePoint], int]:
    """Mistakes and the count of questions examined for them, across every kind
    of work.

    Joins AssessableWork, not Assignment. Both queries here used to inner-join
    Assignment for the subject, and Assignment.work_id is unique — so past
    paper and mock submissions were dropped from the mistake list *and* the
    denominator, with nothing to show for it (API-20). One parent row carries
    the subject for all three kinds, so there is no arm to forget.

    The denominator is gated on mistakes_analysed_at: a question only counts
    once the tag_mistakes job (4.2) has actually looked at it, not merely once
    it is marked — that gate is what stops an empty mistakes table reading as
    a clean record for work nobody has examined (PROD-2).

    **Deliberately not filtered on `Mistake.source`.** A mistake a tutor
    entered themselves counts exactly as one the tagging job proposed, because
    the tutor is the higher authority here, not the lower one (PROD-7) —
    filtering to `source="ai"` would drop precisely the observations somebody
    qualified made by hand. `source` exists so the job can replace its own rows
    without touching a tutor's (E17, decision 8); it is not a statement about
    what counts. Nothing writes `source="tutor"` until 4.3, so this is written
    down now, before the absence of a filter can be read as an oversight and
    "fixed".

    **Both queries carry the same gate, and must keep doing so.** They count
    two halves of one ratio, so a filter on one and not the other counts
    mistakes from questions the denominator does not count as examined. That is
    reachable today, not hypothetical: a remark request sets the whole
    submission back to `needs_review` (`api/submissions.py`), which leaves
    SETTLED_STATUSES while `mistakes_analysed_at` stays set and the Mistake rows
    stay put. Ungated, the numerator would keep summing them against a
    denominator that had dropped them — an understated score, no error, no log,
    self-correcting only whenever the tutor happens to re-finalize.
    """
    analysed_questions = (
        await session.scalar(
            select(func.count(QuestionMark.id))
            .join(Submission, Submission.id == QuestionMark.submission_id)
            .join(AssessableWork, AssessableWork.id == Submission.work_id)
            .where(
                Submission.student_id == student_id,
                AssessableWork.subject_id == subject_id,
                Submission.status.in_(SETTLED_STATUSES),
                Submission.mistakes_analysed_at.is_not(None),
            )
        )
    ) or 0
    # The category name comes from a join, not `m.category.name` on a lazily
    # loaded relationship — that would be one query per row inside this loop,
    # a blocking call the worker's shared event loop cannot afford (BE-13,
    # PERF-1). Categories are tutor data (see MistakeCategory), so the name is
    # read here only to label the point, never branched on.
    mistakes = (
        await session.execute(
            select(Mistake, MistakeCategory.name)
            .join(QuestionMark, QuestionMark.id == Mistake.question_mark_id)
            .join(Submission, Submission.id == QuestionMark.submission_id)
            .join(AssessableWork, AssessableWork.id == Submission.work_id)
            .join(MistakeCategory, MistakeCategory.id == Mistake.category_id)
            .where(
                Mistake.student_id == student_id,
                AssessableWork.subject_id == subject_id,
                Submission.status.in_(SETTLED_STATUSES),
                Submission.mistakes_analysed_at.is_not(None),
            )
        )
    ).all()
    points = [
        MistakePoint(category=category_name, severity=m.severity, occurred_at=m.created_at)
        for m, category_name in mistakes
    ]
    return points, analysed_questions


async def evaluate_subject_factors(
    session: AsyncSession,
    student_id: int,
    subject_id: int,
    evaluation_run_id: str,
    now: datetime | None = None,
    *,
    half_life_days: float = HALF_LIFE_DAYS,
) -> list[FactorEvaluation]:
    """Layer 1: compute every deterministic factor for one (student, subject)
    and persist one FactorEvaluation row per factor — topic-level rows for
    Topic Mastery, one subject-level row each for the rest. Returns the rows
    (already added to the session and flushed) for Layer 2 to read back.

    Also persists one rolled-up Topic Mastery row per chapter (task 5.2), but
    does **not** return them: they restate the topic rows, so handing them to
    Layer 2 would count Topic Mastery twice in the prompt and in
    `_weighted_reference_score`. They are read back from the table by
    `api/readiness_v2.py`.

    `half_life_days` is the tutor's setting for this subject
    (`ReadinessConfig.half_life_days`). The caller resolves it — this module
    stays free of the config lookup — and it reaches every factor that decays.
    The Past Paper, Homework and Coverage factors do not, so they take none;
    a past-paper or homework mark still decays inside Topic Mastery, which
    does."""
    now = now or datetime.now(timezone.utc)
    rows: list[FactorEvaluation] = []

    topics = (await session.scalars(select(Topic).where(Topic.subject_id == subject_id))).all()
    # One query for every topic's estimate (PERF-5), not one per topic. Keyed
    # by topic_id: seed_readiness upserts on source_ref, so there is normally
    # at most one tutor_estimate row per (student, topic) — but "normally" is
    # not "always" (no unique constraint; deferred, fix round 1), so this
    # orders newest-first and `setdefault` keeps only the first row it sees
    # per topic. Without the order_by, which of several rows wins is whatever
    # order the database happens to return them in.
    estimates: dict[int, TutorEstimate] = {}
    for e in (
        await session.scalars(
            select(Evidence)
            .where(
                Evidence.student_id == student_id,
                Evidence.source_type == EvidenceSource.tutor_estimate,
                Evidence.topic_id.in_([t.id for t in topics] or [0]),
            )
            .order_by(Evidence.occurred_at.desc(), Evidence.id.desc())
        )
    ).all():
        estimates.setdefault(e.topic_id, TutorEstimate(pct=e.score_pct, occurred_at=e.occurred_at))
    mastery_by_topic: dict[int, float | None] = {}
    results_by_chapter: dict[int, list[FactorResult]] = {}
    marked = await _marked_questions_by_topic(session, student_id, [t.id for t in topics])
    for topic in topics:
        questions = marked[topic.id]
        result = topic_mastery(
            questions, now, estimate=estimates.get(topic.id), half_life=half_life_days
        )
        if topic.chapter_id is not None:
            results_by_chapter.setdefault(topic.chapter_id, []).append(result)
        # An estimate alone never claims mastery for coverage (PROD-8): only a
        # score built from marked questions can mark a topic "mastered" below.
        mastery_by_topic[topic.id] = result.score if questions else None
        rows.append(
            _factor_row(
                evaluation_run_id,
                student_id,
                subject_id,
                ReadinessFactor.topic_mastery,
                result,
                topic_id=topic.id,
                half_life_days=half_life_days,
            )
        )

    # Same reference date as the decaying factors, so the gate and decay agree.
    phase_started = past_paper_phase_started(
        await _class_past_paper_plans(session, student_id, subject_id), now.date()
    )
    if phase_started:
        pp_result = past_paper_performance(
            await _past_paper_attempts(session, student_id, subject_id)
        )
    else:
        pp_result = NO_DATA
    # Record what the gate decided, so the past-paper-phase sweep can tell a run
    # that saw the phase open from one that merely finished after midnight. A new
    # dict: NO_DATA's shared detail must never be written through.
    pp_result = replace(pp_result, detail={**pp_result.detail, "phase_started": phase_started})
    rows.append(
        _factor_row(
            evaluation_run_id,
            student_id,
            subject_id,
            ReadinessFactor.past_paper_performance,
            pp_result,
        )
    )

    hw_result = homework_performance(await _homework_points(session, student_id, subject_id))
    rows.append(
        _factor_row(
            evaluation_run_id,
            student_id,
            subject_id,
            ReadinessFactor.homework_performance,
            hw_result,
        )
    )

    as_result = assessment_performance(
        await _assessment_points(session, student_id, subject_id), now, half_life_days
    )
    rows.append(
        _factor_row(
            evaluation_run_id,
            student_id,
            subject_id,
            ReadinessFactor.assessment_performance,
            as_result,
            half_life_days=half_life_days,
        )
    )

    coverage_result = syllabus_coverage(
        await _topic_coverage(session, student_id, subject_id, mastery_by_topic, topics)
    )
    rows.append(
        _factor_row(
            evaluation_run_id,
            student_id,
            subject_id,
            ReadinessFactor.syllabus_coverage,
            coverage_result,
        )
    )

    mistake_points, analysed_questions = await _mistake_points_and_analysed(
        session, student_id, subject_id
    )
    mistake_result = mistake_analysis(mistake_points, analysed_questions, now, half_life_days)
    rows.append(
        _factor_row(
            evaluation_run_id,
            student_id,
            subject_id,
            ReadinessFactor.mistake_analysis,
            mistake_result,
            half_life_days=half_life_days,
        )
    )

    # Every chapter gets a row, one with no scored topic included: it says
    # "no data" explicitly rather than being absent (PROD-2). A topic with no
    # chapter (pre-2.3 flat syllabus) rolls up into nothing.
    chapter_ids = (
        await session.scalars(select(Chapter.id).where(Chapter.subject_id == subject_id))
    ).all()
    chapter_rows = [
        _factor_row(
            evaluation_run_id,
            student_id,
            subject_id,
            ReadinessFactor.topic_mastery,
            chapter_mastery(results_by_chapter.get(chapter_id, [])),
            chapter_id=chapter_id,
            # Rolled up from topic results that have already decayed, so the
            # chapter's score rests on the same half-life (PROD-1).
            half_life_days=half_life_days,
        )
        for chapter_id in chapter_ids
    ]

    session.add_all(rows + chapter_rows)
    await session.flush()
    return rows
