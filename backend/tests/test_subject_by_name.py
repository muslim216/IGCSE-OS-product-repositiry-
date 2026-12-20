"""A tutor names a subject before they have its syllabus (T-093).

Creating one used to need a syllabus PDF read by the AI, so a new tutor could not
set up a class. What must hold: it is theirs alone (`SEC-7`), asking twice makes
one, and the syllabus they upload later fills it rather than making a second.
"""

import asyncio
import os

import pytest
from sqlalchemy import func, select

from app.db import async_session
from app.models import Chapter, Subject, SyllabusUpload, SyllabusUploadStatus
from app.services import subjects as subjects_service
from app.workers.jobs import process_one_job

API = "/api/v1/subjects"
CHEM = {
    "name": "Chemistry",
    "exam_board": "Cambridge IGCSE",
    "code": "0620",
    "level": "igcse",
    "grade_scale": "A*-G",
}


async def _rival(client):
    resp = await client.post(
        "/api/v1/auth/register/tutor",
        json={"name": "Rival", "email": "rival@example.com", "password": "password123"},
    )
    return {"Authorization": f"Bearer {resp.json()['tokens']['access_token']}"}


async def _count():
    async with async_session() as s:
        return await s.scalar(select(func.count(Subject.id)))


async def _apply(client, tutor, **draft):
    """Applies a reviewed syllabus draft, as the review page does."""
    async with async_session() as s:
        upload = SyllabusUpload(
            tutor_id=tutor["user"]["id"],
            title="Syllabus",
            file_path="s.pdf",
            file_name="s.pdf",
            file_mime="application/pdf",
            status=SyllabusUploadStatus.review,
            draft={
                **CHEM,
                "chapters": [
                    {
                        "code": "1",
                        "title": "States of matter",
                        "topics": [{"code": "1.1", "title": "Solids", "weight": 1.0}],
                    }
                ],
                **draft,
            },
        )
        s.add(upload)
        await s.commit()
        upload_id = upload.id
    resp = await client.post(
        f"/api/v1/syllabus-uploads/{upload_id}/apply", headers=tutor["headers"]
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["subject_id"]


async def test_a_tutor_names_a_subject_and_puts_a_class_on_it(client, tutor):
    made = await client.post(API, json=CHEM, headers=tutor["headers"])
    assert made.status_code == 201, made.text
    subject = made.json()
    assert (subject["name"], subject["code"], subject["grade_scale"]) == (
        "Chemistry",
        "0620",
        "A*-G",
    )
    group = await client.post(
        "/api/v1/groups",
        json={"name": "Year 10", "subject_id": subject["id"]},
        headers=tutor["headers"],
    )
    assert group.status_code == 201, group.text
    # No syllabus yet is an empty list, never invented chapters (PROD-2).
    for part in ("chapters", "topics"):
        resp = await client.get(f"{API}/{subject['id']}/{part}", headers=tutor["headers"])
        assert (resp.status_code, resp.json()) == (200, [])


async def test_asking_twice_makes_one_and_changes_nothing(client, tutor):
    first = await client.post(API, json=CHEM, headers=tutor["headers"])
    again = await client.post(
        API,
        json={**CHEM, "name": "Other", "exam_board": "cambridge igcse", "grade_scale": "9-1"},
        headers=tutor["headers"],
    )
    assert (first.status_code, again.status_code) == (201, 200)
    assert again.json() == first.json()


async def test_the_subject_is_the_callers_alone(client, tutor):
    mine = (await client.post(API, json=CHEM, headers=tutor["headers"])).json()
    rival = await _rival(client)
    assert (await client.get(f"{API}/{mine['id']}/topics", headers=rival)).status_code == 404
    group = await client.post(
        "/api/v1/groups", json={"name": "X", "subject_id": mine["id"]}, headers=rival
    )
    assert group.status_code == 404
    # The same board and code is a different subject in another workspace, and an
    # organization sent in the body is ignored: it comes from the sign-in.
    theirs = await client.post(
        API, json={**CHEM, "organization_id": tutor["user"]["id"]}, headers=rival
    )
    assert theirs.status_code == 201
    assert theirs.json()["id"] != mine["id"]
    assert [s["id"] for s in (await client.get(API, headers=rival)).json()] == [theirs.json()["id"]]


async def test_only_a_tutor_may_add_one(client, student):
    resp = await client.post(API, json=CHEM, headers=student["headers"])
    assert resp.status_code == 403
    assert (await client.post(API, json=CHEM)).status_code == 401


@pytest.mark.parametrize(
    "wrong",
    [
        {"name": "  "},
        {"code": ""},
        {"code": "X" * 17},
        {"exam_board": ""},
        {"level": "gcse"},
        {"grade_scale": ""},
        {"name": "Chem\x00istry"},
    ],
    ids=lambda w: next(iter(w)),
)
async def test_a_detail_that_would_not_fit_is_refused(client, tutor, wrong):
    before = await _count()
    resp = await client.post(API, json={**CHEM, **wrong}, headers=tutor["headers"])
    assert resp.status_code == 422, resp.text
    assert await _count() == before


async def test_a_workspace_has_a_limit(client, tutor, monkeypatch):
    monkeypatch.setattr(subjects_service, "SUBJECTS_MAX", await _count() + 1)
    assert (await client.post(API, json=CHEM, headers=tutor["headers"])).status_code == 201
    full = await client.post(API, json={**CHEM, "code": "0625"}, headers=tutor["headers"])
    assert full.status_code == 409
    # One they already have is still theirs to ask for.
    assert (await client.post(API, json=CHEM, headers=tutor["headers"])).status_code == 200


async def test_a_later_syllabus_fills_the_subject_the_tutor_named(client, tutor):
    """The document prints the board's name its own way, which must not make a
    second Chemistry beside the one the class is on."""
    named = (await client.post(API, json=CHEM, headers=tutor["headers"])).json()
    applied = await _apply(client, tutor, exam_board="Cambridge Assessment International Education")
    assert applied == named["id"]
    chapters = await client.get(f"{API}/{applied}/chapters", headers=tutor["headers"])
    assert [c["title"] for c in chapters.json()] == ["States of matter"]


async def test_two_named_subjects_with_one_code_are_never_guessed_between(client, tutor):
    """Filling one would rename the class it is on, perhaps the wrong class."""
    made = [
        (await client.post(API, json={**CHEM, "exam_board": b}, headers=tutor["headers"])).json()
        for b in ("Board one", "Board two")
    ]
    assert await _apply(client, tutor, exam_board="Board 2") not in [m["id"] for m in made]
    async with async_session() as s:
        assert [(await s.get(Subject, m["id"])).exam_board for m in made] == [
            "Board one",
            "Board two",
        ]


async def test_a_named_subject_at_another_level_is_not_filled(client, tutor):
    named = (
        await client.post(API, json={**CHEM, "level": "a_level"}, headers=tutor["headers"])
    ).json()
    assert await _apply(client, tutor, exam_board="Printed differently") != named["id"]


async def test_the_board_s_capitals_do_not_make_a_second_subject(client, tutor):
    first = await _apply(client, tutor)
    assert await _apply(client, tutor, exam_board="CAMBRIDGE IGCSE") == first


async def test_a_subject_that_has_its_syllabus_is_never_taken_over_by_code_alone(client, tutor):
    first = await _apply(client, tutor)
    second = await _apply(client, tutor, exam_board="Another board", name="Chemistry B")
    assert first != second
    async with async_session() as s:
        assert (await s.get(Subject, first)).name == "Chemistry"
        assert (
            await s.scalar(select(func.count(Chapter.id)).where(Chapter.subject_id == first)) == 1
        )


async def test_another_workspaces_named_subject_is_never_filled(client, tutor):
    rival = await _rival(client)
    theirs = (await client.post(API, json=CHEM, headers=rival)).json()
    assert await _apply(client, tutor) != theirs["id"]
    async with async_session() as s:
        assert not await s.scalar(select(Chapter.id).where(Chapter.subject_id == theirs["id"]))


async def test_homework_can_be_set_on_a_subject_with_no_topics(client, tutor, monkeypatch, fake_ai):
    """The whole point of naming one: homework is read and published before any
    syllabus exists, with its questions tagged to no topic."""
    from app.services.extraction import ExtractedQuestion, ExtractionResult

    subject = (await client.post(API, json=CHEM, headers=tutor["headers"])).json()
    group = (
        await client.post(
            "/api/v1/groups",
            json={"name": "Year 10", "subject_id": subject["id"]},
            headers=tutor["headers"],
        )
    ).json()
    result = ExtractionResult(
        questions=[
            ExtractedQuestion(
                number="1",
                text_summary="Define a mole",
                max_marks=2,
                has_mark_scheme=True,
                topic_codes=["1.1"],
            )
        ]
    )
    monkeypatch.setattr("app.services.extraction.structured_complete", fake_ai(result))
    made = await client.post(
        "/api/v1/assignments/upload",
        data={"group_id": str(group["id"]), "title": "First homework"},
        files={"file": ("q.pdf", b"%PDF-1.4 fake", "application/pdf")},
        headers=tutor["headers"],
    )
    assert made.status_code == 201, made.text
    assert await process_one_job() is True
    read = await client.get(f"/api/v1/assignments/{made.json()['id']}", headers=tutor["headers"])
    assert read.json()["status"] == "published", read.json()
    assert [q["topics"] for q in read.json()["questions"]] == [[]]


@pytest.mark.skipif(
    not os.environ.get("TEST_DATABASE_URL", "").startswith("postgresql"),
    reason="needs a real row lock: on SQLite the two would race with no lock at all",
)
async def test_naming_and_applying_at_the_same_moment_make_one(client, tutor):
    """Two writers of one unique key: without the lock the second is a 500."""
    named, applied = await asyncio.gather(
        client.post(API, json=CHEM, headers=tutor["headers"]), _apply(client, tutor)
    )
    assert named.status_code in (200, 201), named.text
    assert applied == named.json()["id"]
