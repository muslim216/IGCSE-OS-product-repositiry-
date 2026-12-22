"""Readiness Engine v2 — Layer 2: AI synthesis.

Takes the Layer 1 FactorEvaluation rows for one (student, subject) run (see
services/readiness_v2.py), the resolved factor config
(services/readiness_config.py), and the tutor's Knowledge Base, and asks the
AI to synthesize the final readiness score, weak topics, rationale, and a
revision plan.

Every ReadinessSnapshot carries the evaluation_run_id linking it back to the
exact FactorEvaluation rows it was built from. If the AI call fails, the
deterministic Layer 1 rows are still committed and a snapshot is still
written with status="failed" — the evaluation as a whole never silently
disappears, only the AI's contribution to it. The job then fails too, after
committing, so the worker's one retry gets a second try at a failure that may
pass and the queue shows what the snapshot row alone would hide.

enqueue_readiness_v2_debounced() is the one way a run is queued
(enqueue_v2_shadow() is an older alias for it). It only enqueues
compute_readiness_v2 when settings.readiness_v2_shadow_enabled is on — the
kill switch, named from when v2 ran in the shadow of v1."""

import logging
import uuid
from datetime import datetime, timedelta, timezone

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db import release_connection
from app.models import (
    AiFeature,
    AiSynthesisStatus,
    FactorConfidence,
    FactorEvaluation,
    Group,
    GroupMember,
    Job,
    JobStatus,
    ReadinessFactor,
    ReadinessSnapshot,
    Subject,
    Topic,
    User,
)
from app.services.ai import record_usage, require_parsed, structured_complete
from app.services.grade_boundaries import resolve_grade_boundaries
from app.services.grades import predict_grade
from app.services.job_errors import safe_job_error
from app.services.knowledge import build_tutor_context, resolve_org_tutor_id
from app.services.readiness_config import (
    DEFAULT_WEIGHTS,
    FACTOR_WEIGHT_ATTR,
    resolve_readiness_config,
)
from app.services.readiness_factors import CONFIDENCE_RANK
from app.services.readiness_v2 import evaluate_subject_factors
from app.workers.jobs import enqueue, is_permanent

log = logging.getLogger("readiness_v2_ai")

# resolve_grade_boundaries lives in services/grade_boundaries.py; it is imported
# here and re-exported so the existing readers that import it from this module
# keep working. Declared in __all__ so the re-export is intentional and a lint
# pass that strips "unused" imports cannot silently break those readers
# (CodeRabbit) — even though _synthesize_subject also uses it directly today.
# DEFAULT_WEIGHTS and FACTOR_WEIGHT_ATTR moved to services/readiness_config.py
# with the resolver in task 5.4a; re-exported on the same reasoning.
__all__ = ["DEFAULT_WEIGHTS", "FACTOR_WEIGHT_ATTR", "resolve_grade_boundaries"]


async def in_flight_readiness_pairs(
    db: AsyncSession, statuses: tuple[JobStatus, ...]
) -> list[tuple[int, int | None]]:
    """Raw (student_id, subject_id) pairs for every queued `compute_readiness_v2`
    job in one of `statuses`. `subject_id` is `None` for a wildcard job that
    covers every subject the student is enrolled in (`compute_readiness_v2`'s
    own contract).

    The one place this reads the job table — `enqueue_readiness_v2_debounced`'s
    dedup check, `readiness_summary_v2.in_flight_subjects()`'s "is this
    recalculating" read, and `seed/recompute_readiness.py`'s backfill dedup all
    call this rather than each running their own copy of the query, so a
    payload-shape or status-set change can't drift between them. Compared in
    Python rather than SQL: the payload is a JSON column, and Postgres' json
    type has no equality operator.
    """
    payloads = (
        await db.scalars(
            select(Job.payload).where(
                Job.type == "compute_readiness_v2",
                Job.status.in_(statuses),
            )
        )
    ).all()
    return [
        (p["student_id"], p.get("subject_id")) for p in payloads if p.get("student_id") is not None
    ]


async def enqueue_readiness_v2_debounced(
    db: AsyncSession,
    student_id: int,
    subject_id: int | None = None,
    delay_seconds: int | None = None,
) -> None:
    """Schedule a v2 synthesis run for (student, subject), coalescing bursts.

    Synthesis is an expensive AI call and auto-marking can finalize a dozen
    submissions in seconds. If a run for the same (student, subject) is
    already queued, this is a no-op: that pending job reads live DB state when
    it fires, so it naturally covers everything that happened in the meantime.
    Otherwise a job is queued to run `delay_seconds` from now, so the whole
    burst costs one call instead of one per submission.
    """
    settings = get_settings()
    if not settings.readiness_v2_shadow_enabled:
        return
    payload = {"student_id": student_id, "subject_id": subject_id}
    pending = await in_flight_readiness_pairs(db, (JobStatus.pending,))
    if (student_id, subject_id) in pending:
        return
    if delay_seconds is None:
        delay_seconds = settings.readiness_v2_coalesce_seconds
    await enqueue(
        db,
        "compute_readiness_v2",
        payload,
        run_after=datetime.now(timezone.utc) + timedelta(seconds=delay_seconds),
    )


async def enqueue_v2_shadow(
    db: AsyncSession, student_id: int, subject_id: int | None = None
) -> None:
    """Back-compatible alias for the debounced enqueue — every caller wants
    coalescing, so there is no un-debounced path."""
    await enqueue_readiness_v2_debounced(db, student_id, subject_id)


# Max points the AI's synthesized score may diverge from the weighted average
# of the deterministic factor scores before it is pulled back in line. The
# prompt does not ask the model to stay near them, and would not be trusted
# to if it did: the code clamps the model's score to the weighted reference
# (_enforce_factor_score_constraint), so agreement with Layer 1 is a
# constraint that is enforced rather than a request the model can ignore.
SCORE_CONTRADICTION_TOLERANCE = 10.0

# The prompt also tells the model a low-confidence factor should carry less
# weight than the raw number implies. A factor backed by only one or two
# marks isn't as trustworthy a veto over the AI's score as one backed by a
# term's worth of evidence, so the reference damps by whichever row within a
# factor has the weakest confidence. no_data is unreachable here (a None
# score is filtered out before this is consulted) but named for completeness.
CONFIDENCE_MULTIPLIER = {
    FactorConfidence.high: 1.0,
    FactorConfidence.medium: 0.7,
    FactorConfidence.low: 0.4,
    FactorConfidence.no_data: 0.0,
}


def _weighted_reference_score(
    factor_rows: list[FactorEvaluation], weights: dict[str, float]
) -> float | None:
    """The deterministic answer, aggregated the way the prompt frames it to
    the model: one score per factor, not per row. evaluate_subject_factors()
    persists Topic Mastery as one row per topic but every other factor as a
    single subject-level row — averaging over rows unweighted would let Topic
    Mastery outvote the other enabled factors by however many topics the
    subject has. Collapsing to one mean score per factor first (and damping by
    that factor's weakest confidence) keeps the enabled factors — the ones the
    prompt actually lists — equally able to veto the AI's score, not "however
    many rows happen to exist".

    None when no factor has a score, or every scored one weighs 0 — synthesis
    treats that as "not enough data yet" and never calls the model (5.5)."""
    by_factor: dict[ReadinessFactor, list[FactorEvaluation]] = {}
    for row in factor_rows:
        if row.score is None:
            continue
        by_factor.setdefault(row.factor, []).append(row)

    total_weight = 0.0
    weighted_sum = 0.0
    for factor, rows in by_factor.items():
        # Numerator and denominator over the same list. A `row.score is not
        # None` filter inside the sum with `len(rows)` beneath it type-checks
        # and averages a no-data row as a zero — the shape that put a
        # fabricated 0% into Past Paper Performance. Redundant while the loop
        # above filters None out, which is the point: it cannot become wrong.
        scores = [row.score for row in rows if row.score is not None]
        factor_score = sum(scores) / len(scores)
        weakest = min(rows, key=lambda row: CONFIDENCE_RANK[row.confidence])
        weight = weights[FACTOR_WEIGHT_ATTR[factor]] * CONFIDENCE_MULTIPLIER[weakest.confidence]
        weighted_sum += factor_score * weight
        total_weight += weight
    return weighted_sum / total_weight if total_weight else None


def _enforce_factor_score_constraint(score: float, reference: float | None) -> float:
    """Pull the AI's score back to within SCORE_CONTRADICTION_TOLERANCE of the
    weighted factor reference. Correcting rather than rejecting: a tutor
    still gets a number today, just one Layer 1 can defend, instead of the
    run failing outright over a synthesis step that mostly got it right."""
    if reference is None:
        return score
    lower = reference - SCORE_CONTRADICTION_TOLERANCE
    upper = reference + SCORE_CONTRADICTION_TOLERANCE
    clamped = min(max(score, lower), upper)
    if clamped != score:
        log.warning(
            "readiness synthesis score %.1f contradicted the weighted factor "
            "reference %.1f by more than %.1f points; clamped to %.1f",
            score,
            reference,
            SCORE_CONTRADICTION_TOLERANCE,
            clamped,
        )
    return clamped


class ReadinessSynthesis(BaseModel):
    # No weak_topics: since 5.6 they are derived from Topic Mastery against the
    # tutor's threshold at read time (decision 10), never picked by the model.
    score: float = Field(ge=0, le=100)
    rationale: str
    recommended_revision: str


# resolve_grade_boundaries used to live here, which put the precedence rule for
# every surface in the module that talks to a model. It now lives in
# services/grade_boundaries.py beside the writer that makes it reachable, and is
# re-exported so the existing readers keep their import.


def _factor_prompt_line(
    row: FactorEvaluation, weight: float, topics_by_id: dict[int, Topic]
) -> str:
    label = row.factor.value
    if row.topic_id is not None:
        topic = topics_by_id.get(row.topic_id)
        label = f"{label} ({topic.title if topic else row.topic_id})"
    score_text = f"{row.score:.1f}" if row.score is not None else "no data"
    detail = row.detail
    if row.factor == ReadinessFactor.homework_performance:
        # Completion must never reach the model that writes the readiness
        # score (AV-32) — a filtered copy, never a mutation of `row.detail`,
        # which is the persisted FactorEvaluation row.
        detail = {k: v for k, v in detail.items() if k in ("marked_count", "accuracy")}
    return (
        f"- {label}: score={score_text}, confidence={row.confidence.value}, "
        f"evidence_count={row.evidence_count}, tutor_weight={weight}, detail={detail}"
    )


async def _synthesize_subject(
    session: AsyncSession, student: User, subject_id: int, now: datetime
) -> Exception | None:
    """Write one subject's snapshot. Returns the AI failure when the snapshot
    had to be written as failed, so the caller can fail the job after the
    rows are committed; None otherwise."""
    subject = await session.get(Subject, subject_id)
    if subject is None:
        return None

    # Resolved once, before Layer 1: the half-life is a Layer 1 input, and the
    # weights and switches below must come from the same read of the row.
    config = await resolve_readiness_config(session, student.organization_id, subject_id)
    evaluation_run_id = str(uuid.uuid4())
    factor_rows = await evaluate_subject_factors(
        session,
        student.id,
        subject_id,
        evaluation_run_id,
        now,
        half_life_days=config.half_life_days,
    )
    # A factor the tutor switched off is still computed and stored above — the
    # run stays reconstructable, and switching it back on needs no backfill —
    # but it is removed here, once, so nothing below sees it: not the prompt,
    # not the weighted reference, not the "no evidence" check. Sending it with
    # weight 0 instead would still put its number in front of the model.
    factor_rows = [row for row in factor_rows if row.factor in config.enabled]

    # No reference means nothing to hold the model's score to: no factor has
    # a score, or every one that does weighs 0 (all switched-on weights at 0,
    # or only no_data rows). Either way there is no evidence the tutor lets
    # count, so the honest answer is "not enough data yet" — never a number
    # the model made up unclamped (5.5, PROD-2).
    reference_score = _weighted_reference_score(factor_rows, config.weights)
    if reference_score is None:
        session.add(
            ReadinessSnapshot(
                evaluation_run_id=evaluation_run_id,
                student_id=student.id,
                subject_id=subject_id,
                status=AiSynthesisStatus.ready,
                score=None,
                predicted_grade=None,
                weak_topics=[],
                rationale="No evidence yet for this subject.",
                recommended_revision=None,
            )
        )
        return None

    weights = config.weights
    topics = (await session.scalars(select(Topic).where(Topic.subject_id == subject_id))).all()
    topics_by_id = {t.id: t for t in topics}

    factors_text = "\n".join(
        _factor_prompt_line(row, weights[FACTOR_WEIGHT_ATTR[row.factor]], topics_by_id)
        for row in factor_rows
    )
    tutor_id = await resolve_org_tutor_id(session, student.organization_id)
    kb_context = (
        await build_tutor_context(session, tutor_id, subject_id) if tutor_id is not None else ""
    )

    prompt = (
        f"Student: {student.name}\n"
        f"Subject: {subject.name} ({subject.exam_board} {subject.code})\n\n"
        f"Factor sub-scores:\n{factors_text}\n\n"
        "Synthesize the overall readiness score, rationale, and recommended revision."
    )

    # This run's factor rows are committed here, ahead of its snapshot. Every
    # reader reaches factor rows through a snapshot, so a run whose call then
    # fails before one is written is never shown; retention clears it later.
    await release_connection(session)
    try:
        response = await structured_complete(
            organization_id=student.organization_id,
            surface="readiness",
            content=[{"type": "text", "text": prompt}],
            output_format=ReadinessSynthesis,
            max_tokens=2000,
            extra_system=[kb_context] if kb_context else [],
        )
    except Exception as exc:  # noqa: BLE001 - AIUnavailableError or any API failure
        # The full detail is logged here because the snapshot's error column
        # no longer keeps it: that holds only a safe sentence.
        log.warning(
            "readiness synthesis failed for student %s subject %s: %s: %s",
            student.id,
            subject_id,
            exc.__class__.__name__,
            exc,
            exc_info=exc,
        )
        session.add(
            ReadinessSnapshot(
                evaluation_run_id=evaluation_run_id,
                student_id=student.id,
                subject_id=subject_id,
                status=AiSynthesisStatus.failed,
                score=None,
                predicted_grade=None,
                weak_topics=[],
                rationale=None,
                recommended_revision=None,
                error=safe_job_error(exc),
            )
        )
        return exc

    await record_usage(
        session,
        response,
        organization_id=student.organization_id,
        tutor_id=tutor_id,
        student_id=student.id,
        feature=AiFeature.readiness,
    )
    result = require_parsed(response)
    score = _enforce_factor_score_constraint(result.score, reference_score)
    boundaries = await resolve_grade_boundaries(session, student.organization_id, subject)
    # No boundaries means no grade — not "—" stored as though it were one. The
    # column is nullable for exactly this (AV-11, PROD-2).
    grade = predict_grade(score, boundaries) if boundaries else None

    session.add(
        ReadinessSnapshot(
            evaluation_run_id=evaluation_run_id,
            student_id=student.id,
            subject_id=subject_id,
            status=AiSynthesisStatus.ready,
            score=score,
            predicted_grade=grade,
            weak_topics=[],
            rationale=result.rationale,
            recommended_revision=result.recommended_revision,
        )
    )
    return None


async def compute_readiness_v2(session: AsyncSession, payload: dict) -> None:
    """Job handler. payload: {"student_id": int, "subject_id": int | None}.
    Omitting subject_id computes every subject the student is enrolled in."""
    student_id = payload["student_id"]
    subject_id = payload.get("subject_id")
    now = datetime.now(timezone.utc)

    student = await session.get(User, student_id)
    if student is None:
        return

    if subject_id is not None:
        subject_ids = [subject_id]
    else:
        subject_ids = list(
            (
                await session.scalars(
                    select(Group.subject_id)
                    .join(GroupMember, GroupMember.group_id == Group.id)
                    .where(GroupMember.student_id == student_id)
                    .distinct()
                    # Postgres returns a bare DISTINCT in any order; this fixes
                    # the run order, and so which of several failures is raised.
                    .order_by(Group.subject_id)
                )
            ).all()
        )

    failures: list[Exception] = []
    for sid in subject_ids:
        failure = await _synthesize_subject(session, student, sid, now)
        if failure is not None:
            failures.append(failure)
    # Committed first, so the failed snapshots (and every subject that did
    # succeed) are kept whatever the worker does with the raise below.
    await session.commit()
    if failures:
        # Raised so the job fails where it can be seen, and so a failure that
        # may pass (a timeout, a rate limit) gets the worker's one retry. A
        # retryable failure is preferred: one subject meeting a cut-off answer
        # should not cost another subject its retry after a timeout. The retry
        # re-runs every subject in the payload — safe, because runs are
        # append-only and the summary reads only the newest snapshot.
        raised = next((f for f in failures if not is_permanent(f)), failures[0])
        raise raised
