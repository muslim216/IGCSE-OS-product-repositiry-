"""Marks the tutor has not returned are nobody else's to see, and marks they have
returned stay as they were returned.

With the live app's setting the AI's mark is stored as the final one the moment
it is made, and only the submission's status says the tutor has not agreed to it
yet. Every total a student or parent can read has to look at that status."""

import pytest

from app.workers.jobs import process_one_job
from tests.conftest import PNG_BYTES
from tests.factories import as_opened, register_parent
from tests.test_auto_marking import _confident_result, assignment_all_scheme  # noqa: F401
from tests.test_custom_criteria import _second_student
from tests.test_mocks import _marking_double, mock_paper  # noqa: F401
from tests.test_past_papers import _log_attempt, past_paper  # noqa: F401
from tests.test_past_papers import _marking_double as _past_paper_marks

API = "/api/v1"


async def _hand_in(client, url: str, student) -> int:
    sent = await client.post(
        f"{API}{url}/submissions",
        files=[("files", ("page1.png", PNG_BYTES, "image/png"))],
        headers=student["headers"],
    )
    assert sent.status_code == 201, sent.text
    assert await process_one_job() is True
    return sent.json()["submission_id"]


async def _return(client, tutor, submission_id: int) -> None:
    resp = await client.post(
        f"{API}/submissions/{submission_id}/finalize",
        params=await as_opened(client, tutor["headers"], submission_id),
        headers=tutor["headers"],
    )
    assert resp.status_code == 200, resp.text


@pytest.fixture
async def homework(client, tutor, student, assignment_all_scheme, monkeypatch, fake_ai):  # noqa: F811
    """Homework the AI has marked 5 out of 5 and the tutor has not looked at."""
    monkeypatch.setattr("app.services.marking.structured_complete", fake_ai(_confident_result()))
    return await _hand_in(client, f"/assignments/{assignment_all_scheme}", student)


async def test_the_student_record_has_no_homework_total_until_the_tutor_returns_it(
    client, tutor, student, homework
):
    parent = await register_parent(client, tutor, student)

    async def totals():
        seen = []
        for reader in (tutor, student, parent):
            resp = await client.get(
                f"{API}/students/{student['user']['id']}/crm", headers=reader["headers"]
            )
            assert resp.status_code == 200, resp.text
            [item] = resp.json()["homework"]
            seen.append(item["total_final"])
        return seen

    assert await totals() == [None, None, None]
    await _return(client, tutor, homework)
    assert await totals() == [5, 5, 5]


async def test_a_mock_has_no_total_until_the_tutor_returns_it(
    client,
    tutor,
    student,
    mock_paper,  # noqa: F811
    monkeypatch,
    fake_ai,
):
    monkeypatch.setattr("app.services.marking.structured_complete", _marking_double(fake_ai))
    submission_id = await _hand_in(client, f"/mocks/{mock_paper['id']}", student)

    async def total():
        resp = await client.get(
            f"{API}/mocks/{mock_paper['id']}/my-submission", headers=student["headers"]
        )
        assert resp.status_code == 200, resp.text
        return resp.json()["raw_marks"], resp.json()["max_marks"]

    async def on_the_tutors_list():
        resp = await client.get(f"{API}/mocks/{mock_paper['id']}/results", headers=tutor["headers"])
        assert resp.status_code == 200, resp.text
        [row] = [r for r in resp.json() if r["submission_id"] == submission_id]
        return row["marks_awarded"], row["marks_available"]

    assert await total() == (None, None)
    assert await on_the_tutors_list() == (None, None)
    await _return(client, tutor, submission_id)
    assert await total() == (5, 6)
    assert await on_the_tutors_list() == (5, 6)


async def test_a_past_paper_has_no_total_until_the_tutor_returns_it(
    client,
    tutor,
    student,
    past_paper,  # noqa: F811
    monkeypatch,
    fake_ai,
):
    monkeypatch.setattr("app.services.marking.structured_complete", _past_paper_marks(fake_ai))
    logged = await _log_attempt(client, student, past_paper["id"])
    assert logged.status_code == 201, logged.text
    assert await process_one_job() is True

    async def result():
        resp = await client.get(
            f"{API}/past-papers/{past_paper['id']}/my-attempt", headers=student["headers"]
        )
        assert resp.status_code == 200, resp.text
        return resp.json()["status"], resp.json()["raw_marks"]

    assert await result() == ("being_marked", None)
    await _return(client, tutor, logged.json()["submission_id"])
    assert await result() == ("marked", 5)


async def test_the_homework_list_shows_a_total_and_a_class_best_only_from_returned_work(
    client,
    tutor,
    student,
    group,
    homework,
    assignment_all_scheme,  # noqa: F811
):
    """The best in the class is worked out from other students' marks, so a
    classmate's work that is still with the tutor must not count in it."""
    classmate = await _second_student(client, tutor["headers"], group["id"])
    theirs = await _hand_in(client, f"/assignments/{assignment_all_scheme}", classmate)

    async def listed(who):
        resp = await client.get(f"{API}/me/assignments", headers=who["headers"])
        assert resp.status_code == 200, resp.text
        [item] = resp.json()
        return item["my_total"], item["highest_in_class"], item["finalized_at"] is not None

    async def on_the_tutors_list():
        resp = await client.get(
            f"{API}/assignments/{assignment_all_scheme}/submissions", headers=tutor["headers"]
        )
        return {row["id"]: row["total_final"] for row in resp.json()}

    assert await listed(student) == (None, False, False)
    assert await on_the_tutors_list() == {homework: None, theirs: None}
    await _return(client, tutor, homework)
    assert await on_the_tutors_list() == {homework: 5, theirs: None}
    # Theirs is marked but not returned: still a class of one.
    assert await listed(student) == (5, False, True)
    assert await listed(classmate) == (None, False, False)
    await _return(client, tutor, theirs)
    assert await listed(student) == (5, True, True)


async def test_returned_marks_cannot_be_saved_over(
    client,
    tutor,
    student,
    homework,
    assignment_all_scheme,  # noqa: F811
):
    """A page left open on returned work. Its save would change the student's
    total and leave readiness on the old mark, which only returning rebuilds."""
    marks = (await client.get(f"{API}/submissions/{homework}", headers=tutor["headers"])).json()[
        "marks"
    ]
    await _return(client, tutor, homework)

    late = await client.put(
        f"{API}/submissions/{homework}/marks",
        # Opened after it was returned, so the page is up to date: it is refused
        # because the work has gone back, not for being old.
        params=await as_opened(client, tutor["headers"], homework),
        json=[
            {"question_id": m["question_id"], "final_marks": 0, "final_feedback": "Late"}
            for m in marks
        ],
        headers=tutor["headers"],
    )

    assert late.status_code == 409, late.text
    assert "out of date" not in late.text
    seen = await client.get(
        f"{API}/assignments/{assignment_all_scheme}/my-submission", headers=student["headers"]
    )
    assert seen.json()["total"] == 5
    assert "Late" not in seen.text
