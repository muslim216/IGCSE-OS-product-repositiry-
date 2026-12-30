"""What a parent's copy of their child's data holds: the work and marks the family
can see on screen, plus their own words. The tutor's copy holds every row."""

import json

import pytest
from sqlalchemy import delete, select
from sqlalchemy import inspect as sa_inspect

from app.config import get_settings
from app.db import async_session
from app.models import (
    PUBLIC_STATUS,
    AiSynthesisStatus,
    AttemptRedo,
    Base,
    Chapter,
    Evidence,
    EvidenceSource,
    FactorConfidence,
    FactorEvaluation,
    ParentLinkRemoval,
    QuestionMark,
    ReadinessFactor,
    ReadinessSnapshot,
    RemarkRequest,
    Submission,
    SubmissionStatus,
    User,
    UserRole,
)
from app.schemas.homework import StudentMarkRow
from app.services import data_export
from tests.factories import as_opened, org_id, register_parent
from tests.redo_world import (  # noqa: F401  (fixtures and helpers)
    API,
    _carry_rows,
    _enforce_foreign_keys,
    _no_real_ai,
    _only_redo,
    _redo,
    assignment_all_scheme,
    attempt,
    homework_attempt,
    mock_attempt,
    mock_paper,
    past_paper,
    past_paper_attempt,
)
from tests.test_auto_marking import _confident_result, _submit
from tests.test_data_export import _drain, _export, _own_upload_dir, _url, _zip  # noqa: F401

NOTE = "Marks your tutor has not returned yet are not in this file."

#: The columns a parent's copy leaves out. A new column belongs either here or in
#: `data_export.PARENT_COLUMNS`.
LEFT_OUT = {
    "question_marks": {
        "ai_transcription",
        "ai_marks",
        "ai_feedback",
        "ai_confidence",
        "ai_model",
        "ai_prompt_version",
        "scheme_conflict",
        "needs_review",
        "auto_finalized",
        "overridden",
    },
    "submissions": {"mistakes_analysed_at", "finalized_by_id", "ai_error", "typed_flag_reason"},
    "readiness_snapshots": {"error", "weak_topics"},
    "factor_evaluations": {"chapter_id"},
    "submission_files": {"path"},
    "lesson_attendance": {"recorded_by_id"},
    "attempt_redos": {"allowed_by_id"},
    "reports": {"generated_by_id", "error"},
    "narratives": {"group_id", "prompt_version", "model"},
    "custom_criterion_scores": {"updated_by_id"},
    "parent_links": {"id", "parent_id", "student_id"},
    "parent_link_removals": {
        "id",
        "organization_id",
        "link_id",
        "parent_id",
        "student_id",
        "removed_by_id",
    },
    "meeting_participants": {"suggested_student_id", "resolved_by_id"},
    "notifications": {"idempotency_key", "provider_message_id", "error", "attempts"},
    "contact_points": {"confirmed_by_id", "suppressed_reason"},
}


@pytest.fixture(autouse=True)
def _marks_count_at_once(monkeypatch):
    """The attempt fixtures need a returned attempt; a test about work waiting
    for the tutor switches this off before anything is handed in."""
    monkeypatch.setattr(get_settings(), "marking_auto_finalize", True)


async def _collect(student_id: int, audience: str = "parent") -> dict:
    async with async_session() as session:
        student = await session.get(User, student_id)
        data, _ = await data_export.collect(session, student, audience)
    return data


async def _tables(attempt, audience: str = "parent") -> dict:
    return (await _collect(attempt.student["user"]["id"], audience))["tables"]


async def _change_submission(submission_id: int, **values) -> None:
    async with async_session() as session:
        submission = await session.get(Submission, submission_id)
        for name, value in values.items():
            setattr(submission, name, value)
        await session.commit()


async def _first_mark(submission_id: int) -> QuestionMark:
    async with async_session() as session:
        return (
            await session.scalars(
                select(QuestionMark)
                .where(QuestionMark.submission_id == submission_id)
                .order_by(QuestionMark.id)
            )
        ).first()


# ---- marks and their state ---------------------------------------------------


async def test_marks_waiting_for_the_tutor_are_not_in_a_parents_file(
    client, tutor, student, assignment_all_scheme, monkeypatch, fake_ai
):
    monkeypatch.setattr(get_settings(), "marking_auto_finalize", False)
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    parent = await register_parent(client, tutor, student)
    await _submit(client, assignment_all_scheme, student)
    shown = await client.get(
        f"{API}/assignments/{assignment_all_scheme}/my-submission", headers=student["headers"]
    )
    assert shown.json()["status"] == "being_marked"

    sid = student["user"]["id"]
    export = await _export(client, parent["headers"], sid, parent=True)
    await _drain()
    got = await client.get(
        _url(sid, export["id"], parent=True, file=True), headers=parent["headers"]
    )
    assert got.status_code == 200, got.text
    data = json.loads(_zip(got.content).read("data.json"))
    assert data["tables"]["question_marks"] == []
    assert [s["status"] for s in data["tables"]["submissions"]] == ["being_marked"]
    assert len(data["tables"]["submission_files"]) == 1
    assert data["export"]["notes"][-1] == NOTE

    # The tutor's copy has both marks, in the tutor's own wording.
    full = await _collect(sid, "full")
    assert [m["ai_marks"] for m in full["tables"]["question_marks"]] == [2, 3]
    assert [s["status"] for s in full["tables"]["submissions"]] == ["needs_review"]
    assert NOTE not in full["export"]["notes"]


async def test_one_unsure_question_keeps_the_whole_piece_out_until_it_is_returned(
    client, tutor, student, assignment_all_scheme, monkeypatch, fake_ai
):
    result = _confident_result()
    result.questions[1].confidence = "low"
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(result))
    await _submit(client, assignment_all_scheme, student)
    sid = student["user"]["id"]
    full = (await _collect(sid, "full"))["tables"]
    assert [m["needs_review"] for m in full["question_marks"]] == [False, True]
    assert (await _collect(sid))["tables"]["question_marks"] == []


@pytest.mark.parametrize(
    ("status", "wording", "returned"),
    [
        ("submitted", "submitted", False),
        ("marking", "being_marked", False),
        ("ai_marked", "being_marked", False),
        ("ai_failed", "being_marked", False),
        ("needs_review", "being_marked", False),
        ("auto_finalized", "marked", True),
        ("finalized", "marked", True),
    ],
)
async def test_each_state_of_a_piece_of_work(homework_attempt, status, wording, returned):
    a = homework_attempt
    await _change_submission(a.submission_id, status=SubmissionStatus(status))
    tables = await _tables(a)
    assert [s["status"] for s in tables["submissions"]] == [wording]
    assert len(tables["question_marks"]) == (2 if returned else 0)


async def test_a_table_nobody_has_decided_about_stays_out(homework_attempt, monkeypatch):
    columns = dict(data_export.PARENT_COLUMNS)
    del columns["group_members"]
    monkeypatch.setattr(data_export, "PARENT_COLUMNS", columns)
    assert "group_members" not in await _tables(homework_attempt)


def test_every_state_has_a_wording():
    assert set(PUBLIC_STATUS) == set(SubmissionStatus)


async def test_a_returned_mark_the_tutor_changed_shows_the_final_mark_only(homework_attempt):
    a = homework_attempt
    async with async_session() as session:
        mark = await session.get(QuestionMark, (await _first_mark(a.submission_id)).id)
        mark.final_marks, mark.final_feedback = 0, "Look at this again."
        mark.overridden, mark.scheme_conflict = True, "a rule was followed"
        await session.commit()
    first = (await _tables(a))["question_marks"][0]
    assert first == {
        "id": mark.id,
        "submission_id": a.submission_id,
        "question_id": mark.question_id,
        "mock_question_id": None,
        "past_paper_question_id": None,
        "final_marks": 0,
        "final_feedback": "Look at this again.",
    }
    assert {"final_marks", "final_feedback"} <= set(StudentMarkRow.model_fields)


async def test_notes_written_for_the_tutor_are_left_out_and_the_answer_is_kept(homework_attempt):
    a = homework_attempt
    await _change_submission(
        a.submission_id,
        ai_error="could not read page 2",
        typed_flag_reason="odd wording",
        typed_answer="my own answer",
    )
    async with async_session() as session:
        session.add(
            ReadinessSnapshot(
                evaluation_run_id="run",
                student_id=a.student["user"]["id"],
                subject_id=a.subject["id"],
                status=AiSynthesisStatus.failed,
                weak_topics=[],
                error="the run stopped",
            )
        )
        await session.commit()
    tables = await _tables(a)
    (submission,) = tables["submissions"]
    assert submission["typed_answer"] == "my own answer"
    assert submission["self_declared"].keys() == {"timed", "time_taken_minutes", "attempted_at"}
    assert not LEFT_OUT["submissions"] & set(submission)
    (snapshot,) = tables["readiness_snapshots"]
    assert snapshot["status"] == "failed"
    assert "error" not in snapshot


async def test_only_the_parts_of_a_readiness_run_the_familys_screens_show(homework_attempt):
    a = homework_attempt
    shown = {
        ReadinessFactor.topic_mastery: (
            {"tutor_estimate": {"pct": 60.0, "share": 0.5}, "half_life_days": 30.0},
            {"tutor_estimate": True},
        ),
        ReadinessFactor.homework_performance: (
            {"assignment_count": 4, "submitted_count": 3, "accuracy": 71.0},
            {"assignment_count": 4, "submitted_count": 3},
        ),
    }
    async with async_session() as session:
        await session.execute(delete(FactorEvaluation))
        chapter = Chapter(subject_id=a.subject["id"], code="99", title="Forces")
        session.add(chapter)
        await session.flush()
        for factor in ReadinessFactor:
            topic = a.subject["topic1"] if factor is ReadinessFactor.topic_mastery else None
            detail = shown[factor][0] if factor in shown else {"by_category": {"Careless": 3}}
            session.add(_factor(a, factor, topic_id=topic, detail=detail))
        rolled_up = _factor(a, ReadinessFactor.topic_mastery, chapter_id=chapter.id, detail={})
        session.add(rolled_up)
        await session.commit()
    rows = (await _tables(a))["factor_evaluations"]
    assert {r["factor"]: r["detail"] for r in rows} == {
        factor.value: kept for factor, (_, kept) in shown.items()
    }
    assert len(rows) == len(shown)
    by_factor = {r["factor"]: r for r in rows}
    assert by_factor["topic_mastery"]["score"] == 50.0
    # The screens show how much was handed in, not a score for it.
    assert not {"score", "confidence", "evidence_count"} & set(by_factor["homework_performance"])
    # A stored detail of another shape says nothing, rather than breaking the file.
    odd = {**rows[0], "factor": "topic_mastery", "detail": ["tutor_estimate"]}
    assert data_export._factor_for_parent(odd)["detail"] == {"tutor_estimate": False}
    full = (await _tables(a, "full"))["factor_evaluations"]
    assert len(full) == len(ReadinessFactor) + 1


def _factor(a, factor: ReadinessFactor, **values) -> FactorEvaluation:
    return FactorEvaluation(
        evaluation_run_id="run",
        student_id=a.student["user"]["id"],
        subject_id=a.subject["id"],
        factor=factor,
        score=50.0,
        confidence=FactorConfidence.high,
        evidence_count=2,
        **values,
    )


# ---- evidence and re-mark requests -------------------------------------------


async def test_only_evidence_the_familys_screens_show_is_in_the_file(homework_attempt):
    a = homework_attempt
    async with async_session() as session:
        session.add(
            Evidence(
                student_id=a.student["user"]["id"],
                topic_id=a.subject["topic1"],
                source_type=EvidenceSource.observation,
                score_pct=20.0,
                label="an old note",
            )
        )
        await session.commit()
    kept = (await _tables(a))["evidence"]
    assert kept
    assert {e["source_type"] for e in kept} == {"homework"}
    assert "observation" in {e["source_type"] for e in (await _tables(a, "full"))["evidence"]}


async def _ask_for_a_remark(a) -> None:
    question = (await _first_mark(a.submission_id)).question_id
    resp = await a.client.post(
        f"{API}/submissions/{a.submission_id}/questions/{question}/remark-request",
        json={"reason": "I think this is right"},
        headers=a.student["headers"],
    )
    assert resp.status_code == 201, resp.text


async def test_an_open_remark_request_keeps_its_reason_and_says_which_question(homework_attempt):
    a = homework_attempt
    before = (await _tables(a))["evidence"]
    await _ask_for_a_remark(a)
    tables = await _tables(a)
    assert tables["question_marks"] == []
    (request,) = tables["remark_requests"]
    assert request["reason"] == "I think this is right"
    assert request["submission_id"] == a.submission_id
    assert request["question_number"] == "1"
    # Returned once already, so what it added to the record stays.
    assert before
    assert tables["evidence"] == before


async def test_a_remark_request_names_its_question_for_every_kind_of_work(attempt):  # noqa: F811
    mark = await _first_mark(attempt.submission_id)
    async with async_session() as session:
        session.add(
            RemarkRequest(
                question_mark_id=mark.id,
                requested_by_id=attempt.student["user"]["id"],
                reason="please look",
            )
        )
        await session.commit()
    (request,) = (await _tables(attempt))["remark_requests"]
    assert request["submission_id"] == attempt.submission_id
    assert request["question_number"] == "1"


# ---- attempts a tutor set aside ----------------------------------------------


async def test_a_returned_attempt_that_was_set_aside_keeps_what_the_family_saw(attempt):  # noqa: F811
    await _carry_rows(attempt)
    await _change_submission(attempt.submission_id, ai_error="x", typed_flag_reason="y")
    assert (await _redo(attempt)).status_code == 201
    stored = await _only_redo()

    (redo,) = (await _tables(attempt))["attempt_redos"]
    assert redo["previous_final_marks"] == stored.previous_final_marks
    assert redo["previous_max_marks"] == stored.previous_max_marks
    record = redo["record"]
    # Everything a snapshot holds is known here: nothing is dropped by accident.
    assert set(record) == set(stored.record)
    assert record["submission"]["status"] == "marked"
    assert not LEFT_OUT["submissions"] & set(record["submission"])
    assert record["evidence"] == stored.record["evidence"]
    assert record["work"] == stored.record["work"]
    assert record["files"] == [
        {name: file[name] for name in data_export.PARENT_COLUMNS["submission_files"]}
        for file in stored.record["files"]
    ]
    assert record.get("past_paper_attempt") == stored.record.get("past_paper_attempt")
    assert len(record["marks"]) == len(stored.record["marks"])
    for mine, original in zip(record["marks"], stored.record["marks"], strict=True):
        assert set(mine) == {
            *data_export.PARENT_COLUMNS["question_marks"],
            "question",
            "remark_request",
        }
        assert mine == {name: original[name] for name in mine}
    # The stored record is untouched.
    assert (await _only_redo()).record == stored.record


async def test_the_pages_of_an_attempt_that_was_set_aside_are_listed_by_name(homework_attempt):
    assert (await _redo(homework_attempt)).status_code == 201
    (redo,) = (await _tables(homework_attempt))["attempt_redos"]
    (page,) = redo["record"]["files"]
    assert page["name"]
    assert "path" not in page


async def test_a_half_checked_attempt_that_was_set_aside_keeps_the_familys_words_only(
    client, tutor, student, subject, assignment_all_scheme, monkeypatch, fake_ai
):
    monkeypatch.setattr(get_settings(), "marking_auto_finalize", False)
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    await _submit(client, assignment_all_scheme, student)
    sid = student["user"]["id"]
    async with async_session() as session:
        submission_id = await session.scalar(select(Submission.id))
    question = (await _first_mark(submission_id)).question_id
    await _change_submission(submission_id, typed_answer="my own answer")
    saved = await client.put(
        f"{API}/submissions/{submission_id}/marks",
        params=await as_opened(client, tutor["headers"], submission_id),
        json=[{"question_id": question, "final_marks": 1, "final_feedback": "half done"}],
        headers=tutor["headers"],
    )
    assert saved.status_code == 200, saved.text
    async with async_session() as session:
        mark_id = (await _first_mark(submission_id)).id
        session.add(RemarkRequest(question_mark_id=mark_id, requested_by_id=sid, reason="look"))
        await session.commit()
    redo = await client.post(f"{API}/submissions/{submission_id}/redo", headers=tutor["headers"])
    assert redo.status_code == 201, redo.text
    stored = await _only_redo()
    assert stored.record["submission"]["status"] == "needs_review"
    assert stored.previous_final_marks is not None

    (kept,) = (await _collect(sid))["tables"]["attempt_redos"]
    assert "previous_final_marks" not in kept
    assert "previous_max_marks" not in kept
    record = kept["record"]
    assert record["submission"]["status"] == "being_marked"
    assert record["submission"]["typed_answer"] == "my own answer"
    assert "evidence" not in record
    (entry,) = record["marks"]
    assert set(entry) == {"question", "remark_request"}
    assert entry["question"]["number"] == "1"
    assert entry["remark_request"]["reason"] == "look"
    assert "half done" not in json.dumps(kept)


async def test_a_paper_set_aside_while_a_remark_was_open_leaves_out_its_total(past_paper_attempt):
    a = past_paper_attempt
    await _change_submission(a.submission_id, status=SubmissionStatus.needs_review)
    assert (await _redo(a)).status_code == 201
    stored = (await _only_redo()).record
    assert stored["past_paper_attempt"]["raw_marks"] is not None
    assert stored["evidence"]
    record = (await _tables(a))["attempt_redos"][0]["record"]
    assert set(record) == {"version", "kind", "work", "submission", "files", "marks"}
    assert record["marks"] == []


async def test_a_parents_file_builds_from_a_record_of_an_unexpected_shape(homework_attempt):
    a = homework_attempt
    assert (await _redo(a)).status_code == 201
    done = {"status": "finalized"}
    shapes = [
        ({}, {}),
        ([], {}),
        ("text", {}),
        ({"submission": None, "marks": [{"final_marks": 1}]}, {"submission": {}, "marks": []}),
        ({"submission": done, "marks": None}, {"submission": {"status": "marked"}, "marks": []}),
        (
            {"submission": done, "marks": [1, None, {"id": 3, "ai_marks": 2}], "extra": 1},
            {"submission": {"status": "marked"}, "marks": [{"id": 3}]},
        ),
        ({"submission": {"status": "unheard_of"}}, {"submission": {"status": None}}),
        ({"submission": {"status": ["finalized"]}}, {"submission": {"status": None}}),
        (
            {
                "submission": done,
                "marks": [{"id": 3, "question": "text"}],
                "work": "text",
                "files": {"id": 1},
                "evidence": "text",
                "past_paper_attempt": 3,
                "mock_opening": [],
            },
            {
                "submission": {"status": "marked"},
                "marks": [{"id": 3, "question": None}],
                "work": None,
                "files": [],
                "evidence": [],
                "past_paper_attempt": None,
                "mock_opening": None,
            },
        ),
        (
            {
                "submission": done,
                "work": {"id": 1, "new": 2},
                "files": [{"id": 1, "path": "[stored file]", "new": 2}],
                "evidence": [{"id": 1, "new": 2}, 5],
                "past_paper_attempt": {"id": 1, "new": 2},
                "mock_opening": {"id": 1, "new": 2},
                "marks": [
                    {
                        "id": 3,
                        "question": {"number": "1", "new": 2},
                        "remark_request": {"reason": "look", "new": 2},
                    }
                ],
            },
            {
                "submission": {"status": "marked"},
                "work": {"id": 1},
                "files": [{"id": 1}],
                "evidence": [{"id": 1}],
                "past_paper_attempt": {"id": 1},
                "mock_opening": {"id": 1},
                "marks": [
                    {"id": 3, "question": {"number": "1"}, "remark_request": {"reason": "look"}}
                ],
            },
        ),
    ]
    async with async_session() as session:
        base = await session.scalar(select(AttemptRedo))
        for shape, _ in shapes:
            session.add(
                AttemptRedo(
                    organization_id=base.organization_id,
                    work_id=base.work_id,
                    student_id=base.student_id,
                    allowed_by_id=base.allowed_by_id,
                    previous_submission_id=base.previous_submission_id,
                    record=shape,
                )
            )
        await session.commit()
    records = [r["record"] for r in (await _tables(a))["attempt_redos"]]
    assert records[1:] == [expected for _, expected in shapes]


@pytest.mark.parametrize(
    ("role", "copy"),
    [
        (None, "parent"),
        (UserRole.parent, "parent"),
        (UserRole.tutor, "full"),
        (UserRole.admin, "full"),
    ],
)
def test_only_a_tutor_or_an_admin_gets_the_full_copy(role, copy):
    """`None` is somebody whose account has gone since they asked."""
    assert data_export.audience_for(role and User(role=role)) == copy


async def test_neither_copy_names_the_other_adults_of_an_ended_parent_link(homework_attempt):
    a = homework_attempt
    async with async_session() as session:
        session.add(
            ParentLinkRemoval(
                organization_id=await org_id(session),
                link_id=71,
                parent_id=a.tutor["user"]["id"],
                student_id=a.student["user"]["id"],
                removed_by_id=a.tutor["user"]["id"],
                removed_by_role=UserRole.tutor,
            )
        )
        await session.commit()
    for audience in ("parent", "full"):
        (row,) = (await _tables(a, audience))["parent_link_removals"]
        assert set(row) == {"created_at", "removed_by_role"}


# ---- every table and column is decided ---------------------------------------


def test_every_exported_table_is_decided_for_a_parent_exactly_once():
    sets = (
        data_export.PARENT_EXCLUDED,
        data_export.PARENT_SETTLED_ONLY,
        data_export.PARENT_WHOLE,
    )
    assert sum(len(s) for s in sets) == len(frozenset().union(*sets)), "a table is in two sets"
    assert frozenset().union(*sets) == data_export.EXPORTED - {"users"}


@pytest.mark.parametrize("table", sorted(data_export.PARENT_COLUMNS))
def test_every_column_of_every_table_is_decided_for_a_parent(table):
    kept, left_out = set(data_export.PARENT_COLUMNS[table]), LEFT_OUT.get(table, set())
    assert not kept & left_out
    assert kept | left_out == set(Base.metadata.tables[table].columns.keys())


def test_every_table_in_a_parents_file_has_its_columns_listed():
    assert set(data_export.PARENT_COLUMNS) == (
        data_export.PARENT_SETTLED_ONLY | data_export.PARENT_WHOLE
    )


async def test_the_two_copies_side_by_side(homework_attempt):
    """The tutor's copy is every stored column of every row; a parent's has the
    tables decided for a parent, and adds only where a re-mark request points."""
    a = homework_attempt
    await _carry_rows(a)
    full = await _tables(a, "full")
    mine = await _tables(a)
    assert set(full) == data_export.EXPORTED - {"users"}
    assert set(mine) == data_export.PARENT_SETTLED_ONLY | data_export.PARENT_WHOLE

    models = {m.class_.__tablename__: m.class_ for m in Base.registry.mappers}
    async with async_session() as session:
        for table in ("question_marks", "submissions", "remark_requests", "mistakes"):
            stored = (await session.scalars(select(models[table]).order_by(models[table].id))).all()
            assert stored
            columns = {c.key for c in sa_inspect(models[table]).column_attrs}
            declared = set(data_export.SELF_DECLARED.get(table, ()))
            for row, original in zip(full[table], stored, strict=True):
                assert set(row) == columns - declared | ({"self_declared"} if declared else set())
                flat = {**row, **row.get("self_declared", {})}
                assert {k: v for k, v in flat.items() if k != "self_declared"} == {
                    k: data_export._plain(getattr(original, k)) for k in columns
                }
    (asked,), (stored_request,) = mine["remark_requests"], full["remark_requests"]
    assert asked == {
        **stored_request,
        "submission_id": a.submission_id,
        "question_number": "1",
    }
