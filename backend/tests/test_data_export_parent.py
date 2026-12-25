"""What a parent's copy of their child's data holds: the work and marks the family
can see on screen, plus their own words. The tutor's copy holds every row."""

import json

import pytest
from sqlalchemy import inspect as sa_inspect
from sqlalchemy import select

from app.config import get_settings
from app.db import async_session
from app.models import (
    PUBLIC_STATUS,
    AiSynthesisStatus,
    AttemptRedo,
    Base,
    Evidence,
    EvidenceSource,
    QuestionMark,
    ReadinessSnapshot,
    RemarkRequest,
    Submission,
    SubmissionStatus,
    User,
)
from app.schemas.homework import StudentMarkRow
from app.services import data_export
from tests.factories import register_parent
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
    "readiness_snapshots": {"error"},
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


# ---- every table and column is decided ---------------------------------------


def test_every_exported_table_is_decided_for_a_parent_exactly_once():
    sets = (
        data_export.PARENT_EXCLUDED,
        data_export.PARENT_SETTLED_ONLY,
        data_export.PARENT_WHOLE,
    )
    assert sum(len(s) for s in sets) == len(frozenset().union(*sets)), "a table is in two sets"
    assert frozenset().union(*sets) == data_export.EXPORTED - {"users"}


@pytest.mark.parametrize("table", sorted(LEFT_OUT))
def test_every_column_of_a_trimmed_table_is_decided_for_a_parent(table):
    kept = set(data_export.PARENT_COLUMNS[table])
    assert not kept & LEFT_OUT[table]
    assert kept | LEFT_OUT[table] == set(Base.metadata.tables[table].columns.keys())


def test_every_trimmed_table_has_its_left_out_columns_listed():
    assert set(LEFT_OUT) == set(data_export.PARENT_COLUMNS)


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
