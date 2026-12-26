"""T-143: a class's past paper plan over the API, and what accepting a new
teaching plan does to it. The date rules have their own file
(`test_past_paper_schedule.py`)."""

from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import event, select

from app.db import async_session, engine
from app.models import (
    Chapter,
    Group,
    Job,
    Organization,
    PastPaperPlan,
    PlanBreak,
    PlannedPastPaper,
    PlanSlot,
    TeachingPlan,
    TeachingPlanPaper,
    TeachingPlanStatus,
    User,
    UserRole,
)
from app.security import create_access_token
from app.services import past_paper_phase
from app.services.timezones import now_in
from tests.factories import make_user, org_id, register_other_tutor, register_parent, server_today

LONG_AGO = datetime(2020, 1, 1, tzinfo=timezone.utc)


def monday(weeks: int = 0) -> date:
    """A Monday one to two weeks ahead, plus `weeks`."""
    today = server_today()
    return today + timedelta(days=14 - today.weekday(), weeks=weeks)


#: Paper 2 is on a Tuesday, Paper 4 on the Wednesday of the week after.
P2_EXAM = monday(16) + timedelta(days=1)
P4_EXAM = monday(17) + timedelta(days=2)


def _url(group, suffix=""):
    return f"/api/v1/groups/{group['id']}/past-paper-plan{suffix}"


def _body(**over):
    body = {
        "start_date": monday().isoformat(),
        "weekdays": [0],
        "every_weeks": 1,
        "exam_papers": ["Paper 2", "Paper 4"],
    }
    body.update(over)
    return body


def _move(day: date, to: date) -> dict:
    return {"pattern_date": day.isoformat(), "scheduled_date": to.isoformat()}


async def _teaching_plan(
    group, tutor, *, papers=None, status=TeachingPlanStatus.accepted, start=None, breaks=(), **kw
) -> int:
    papers = papers or [("Paper 2", P2_EXAM), ("Paper 4", P4_EXAM)]
    live = status is TeachingPlanStatus.accepted
    async with async_session() as s:
        row = await s.get(Group, group["id"])
        plan = TeachingPlan(
            organization_id=row.organization_id,
            group_id=group["id"],
            status=status,
            exam_date=papers[0][1],
            lessons_per_week=2,
            lesson_minutes=60,
            past_paper_start_date=start,
            accepted_at=LONG_AGO if live else None,
            accepted_by_id=tutor["user"]["id"] if live else None,
            draft_result={"status": "drafted"},
            papers=[
                TeachingPlanPaper(name=name, exam_date=day, position=i + 1)
                for i, (name, day) in enumerate(papers)
            ],
            breaks=[PlanBreak(start_date=a, end_date=b, label=label) for a, b, label in breaks],
            **kw,
        )
        s.add(plan)
        await s.commit()
        return plan.id


async def _waiting_draft(group, tutor, **kw) -> int:
    """A draft ready to accept: drafted, with one lesson in it."""
    plan_id = await _teaching_plan(group, tutor, status=TeachingPlanStatus.draft, **kw)
    async with async_session() as s:
        subject_id = group["subject"]["id"]
        chapter = await s.scalar(select(Chapter).where(Chapter.subject_id == subject_id))
        if chapter is None:
            chapter = Chapter(subject_id=subject_id, code="C1", title="Atoms", position=1)
            s.add(chapter)
            await s.flush()
        s.add(PlanSlot(plan_id=plan_id, chapter_id=chapter.id, scheduled_date=monday(), sequence=1))
        await s.commit()
    return plan_id


async def _accept(client, tutor, group):
    resp = await client.post(f"/api/v1/groups/{group['id']}/plan/accept", headers=tutor["headers"])
    assert resp.status_code == 200, resp.text


async def _get(client, tutor, group):
    resp = await client.get(_url(group), headers=tutor["headers"])
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _put(client, tutor, group, **over):
    return await client.put(_url(group), json=_body(**over), headers=tutor["headers"])


async def _saved(client, tutor, group, **over):
    resp = await _put(client, tutor, group, **over)
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _preview(client, tutor, group, **over):
    return await client.post(_url(group, "/preview"), json=_body(**over), headers=tutor["headers"])


async def _patch(client, tutor, group, item_id, day):
    return await client.patch(
        _url(group, f"/items/{item_id}"),
        json={"scheduled_date": day.isoformat()},
        headers=tutor["headers"],
    )


async def _inputs(client, tutor, group, **over):
    body = {
        "lessons_per_week": 2,
        "lesson_minutes": 60,
        "papers": [
            {"name": "Paper 2", "exam_date": P2_EXAM.isoformat()},
            {"name": "Paper 4", "exam_date": P4_EXAM.isoformat()},
        ],
    }
    body.update(over)
    return await client.put(
        f"/api/v1/groups/{group['id']}/plan/inputs", json=body, headers=tutor["headers"]
    )


async def _stored():
    """Every past paper row and every start date, to prove nothing was written."""
    async with async_session() as s:
        plans = [
            (p.weekdays, p.every_weeks, p.exam_papers)
            for p in await s.scalars(select(PastPaperPlan))
        ]
        items = [
            (i.id, i.pattern_date, i.scheduled_date, i.exam_paper)
            for i in await s.scalars(select(PlannedPastPaper).order_by(PlannedPastPaper.id))
        ]
        starts = [
            p.past_paper_start_date
            for p in await s.scalars(select(TeachingPlan).order_by(TeachingPlan.id))
        ]
        return plans, items, starts


def _day(items, pattern: date) -> dict:
    return next(i for i in items if i["pattern_date"] == pattern.isoformat())


@pytest.fixture
async def live(group, tutor):
    return await _teaching_plan(group, tutor)


# --- Reading -------------------------------------------------------------------


@pytest.mark.parametrize("with_draft", [False, True])
async def test_no_accepted_plan_says_so_and_refuses_a_setup(client, tutor, group, with_draft):
    if with_draft:  # Nothing reads a draft.
        await _teaching_plan(group, tutor, status=TeachingPlanStatus.draft, start=monday())
    seen = await _get(client, tutor, group)
    assert seen["has_teaching_plan"] is False
    assert (seen["exam_papers"], seen["start_date"], seen["settings"]) == ([], None, None)
    for resp in (await _put(client, tutor, group), await _preview(client, tutor, group)):
        assert resp.status_code == 409
        assert resp.json()["detail"] == "Add your exam papers first."


async def test_a_class_with_only_a_start_date_opens_setup_with_it_filled_in(client, tutor, group):
    winter = (monday(1), monday(2) + timedelta(days=6), "Winter break")
    await _teaching_plan(
        group, tutor, start=monday(3), breaks=[winter], revision_start_date=monday(10)
    )
    seen = await _get(client, tutor, group)
    assert seen["has_teaching_plan"] is True
    assert seen["settings"] is None
    assert seen["items"] == []
    assert seen["last_change"] is None
    assert seen["start_date"] == monday(3).isoformat()
    assert seen["today"] == server_today().isoformat()
    assert seen["latest_start_date"] == P2_EXAM.isoformat()
    assert seen["exam_papers"] == [
        {"name": "Paper 2", "exam_date": P2_EXAM.isoformat()},
        {"name": "Paper 4", "exam_date": P4_EXAM.isoformat()},
    ]
    assert seen["start_options"] == [
        {
            "kind": "after_break",
            "start_date": monday(3).isoformat(),
            "break_label": "Winter break",
        },
        {
            "kind": "six_weeks_before_revision",
            "start_date": monday(4).isoformat(),
            "break_label": None,
        },
        {"kind": "revision_start", "start_date": monday(10).isoformat(), "break_label": None},
    ]


async def test_today_is_the_organizations_day_not_the_tutors(client, tutor, group, live):
    # Twenty-six hours apart, so the two are never on the same day.
    async with async_session() as s:
        organization = await s.scalar(select(Organization))
        organization.timezone = "Pacific/Kiritimati"
        me = await s.get(User, tutor["user"]["id"])
        me.time_zone = "Etc/GMT+12"
        await s.commit()
    seen = await _get(client, tutor, group)
    assert seen["today"] == now_in("Pacific/Kiritimati").date().isoformat()


# --- Preview and save ----------------------------------------------------------


async def test_a_plan_is_saved_and_read_back(client, tutor, group, live):
    saved = await _saved(client, tutor, group, weekdays=[2, 0, 2])
    assert saved["settings"] == {
        "weekdays": [0, 2],
        "every_weeks": 1,
        "exam_papers": ["Paper 2", "Paper 4"],
    }
    assert saved["start_date"] == monday().isoformat()
    first = dict(saved["items"][0])
    assert isinstance(first.pop("id"), int)
    assert first == {
        "pattern_date": monday().isoformat(),
        "scheduled_date": monday().isoformat(),
        "moved": False,
        "exam_paper": "Paper 2",
        "exam_date": P2_EXAM.isoformat(),
        "due_date": (monday() + timedelta(days=6)).isoformat(),
    }
    assert saved["items"][1]["exam_paper"] == "Paper 4"
    # The last one is Paper 4's, on the Monday before its exam and due the day before it.
    assert saved["items"][-1]["scheduled_date"] == monday(17).isoformat()
    assert saved["items"][-1]["due_date"] == (P4_EXAM - timedelta(days=1)).isoformat()
    assert await _get(client, tutor, group) == saved


async def test_the_preview_is_what_the_save_stores_and_stores_nothing_itself(
    client, tutor, group, live
):
    await _saved(client, tutor, group)
    before = await _stored()
    change = {
        "weekdays": [0, 3],
        "every_weeks": 2,
        "moves": [_move(monday(2), monday(2) + timedelta(days=1))],
    }
    resp = await _preview(client, tutor, group, **change)
    assert resp.status_code == 200, resp.text
    assert await _stored() == before
    saved = await _saved(client, tutor, group, **change)

    def dates(items):
        return [{k: v for k, v in i.items() if k != "id"} for i in items]

    assert dates(resp.json()["items"]) == dates(saved["items"])
    # A date already stored has its id in the preview; a new one has none.
    assert _day(resp.json()["items"], monday())["id"] is not None
    assert _day(resp.json()["items"], monday() + timedelta(days=3))["id"] is None


async def test_saving_twice_changes_nothing(client, tutor, group, live):
    moves = [_move(monday(1), monday(1) + timedelta(days=2))]
    first = await _saved(client, tutor, group, moves=moves)
    assert _day(first["items"], monday(1))["moved"] is True
    assert await _saved(client, tutor, group, moves=moves) == first
    # The moved day was saved, so it stays without being sent again.
    assert await _saved(client, tutor, group) == first


async def test_new_days_drop_the_moved_dates_and_the_preview_says_how_many(
    client, tutor, group, live
):
    moves = [_move(monday(n), monday(n) + timedelta(days=1)) for n in (1, 3)]
    await _saved(client, tutor, group, moves=moves)
    preview = (await _preview(client, tutor, group, every_weeks=2)).json()
    assert preview["moves_dropped"] == 2
    assert not any(i["moved"] for i in preview["items"])
    assert (await _preview(client, tutor, group)).json()["moves_dropped"] == 0
    saved = await _saved(client, tutor, group, every_weeks=2)
    assert not any(i["moved"] for i in saved["items"])


@pytest.mark.parametrize(
    ("over", "says"),
    [
        ({"weekdays": []}, "Pick at least one day."),
        ({"exam_papers": []}, "Tick at least one exam paper."),
        ({"exam_papers": ["Paper 9"]}, "Paper 9 is not in your academic calendar."),
        (
            {"start_date": (P2_EXAM + timedelta(days=1)).isoformat()},
            f"Your first exam is on {P2_EXAM.day} {P2_EXAM:%B}. Pick a start on or before that day.",
        ),
        (
            {"start_date": P2_EXAM.isoformat(), "exam_papers": ["Paper 2"]},
            "No past papers fit before the exams. Pick an earlier start, more days or "
            "another paper.",
        ),
        (
            {"moves": [_move(monday(1), P4_EXAM)]},
            f"Paper 4 is on {P4_EXAM.day} {P4_EXAM:%B}. Pick a day before it.",
        ),
    ],
)
async def test_a_setup_that_cannot_work_is_refused_in_a_sentence_and_saves_nothing(
    client, tutor, group, live, over, says
):
    before = await _stored()
    for resp in (
        await _preview(client, tutor, group, **over),
        await _put(client, tutor, group, **over),
    ):
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"] == says
    assert await _stored() == before


@pytest.mark.parametrize("over", [{"weekdays": [7]}, {"every_weeks": 5}, {"every_weeks": 0}])
async def test_a_day_or_a_gap_that_does_not_exist_is_refused(client, tutor, group, live, over):
    assert (await _put(client, tutor, group, **over)).status_code == 422


async def test_two_hundred_past_papers_is_the_most_a_plan_holds(client, tutor, group):
    start = monday()
    every_day = {"weekdays": [0, 1, 2, 3, 4, 5, 6], "exam_papers": ["Paper 2"]}
    await _teaching_plan(group, tutor, papers=[("Paper 2", start + timedelta(days=201))])
    for resp in (
        await _preview(client, tutor, group, **every_day),
        await _put(client, tutor, group, **every_day),
    ):
        assert resp.status_code == 422
        assert resp.json()["detail"] == (
            "That is too many past papers for one plan. Pick fewer days or a later start."
        )
    later = (start + timedelta(days=1)).isoformat()
    saved = await _saved(client, tutor, group, **every_day, start_date=later)
    assert len(saved["items"]) == 200


async def test_the_start_is_written_on_the_live_plan_and_the_draft_and_the_draft_stays_ready(
    client, tutor, group, live
):
    draft_id = await _waiting_draft(group, tutor, start=monday(5))
    await _saved(client, tutor, group)
    async with async_session() as s:
        for plan_id in (live, draft_id):
            plan = await s.get(TeachingPlan, plan_id)
            assert plan.past_paper_start_date == monday()
            assert plan.draft_result["status"] == "drafted"


async def test_a_start_after_the_waiting_drafts_first_exam_is_refused(client, tutor, group, live):
    first = monday(6)
    await _teaching_plan(group, tutor, papers=[("Paper 2", first)], status=TeachingPlanStatus.draft)
    assert (await _get(client, tutor, group))["latest_start_date"] == first.isoformat()
    resp = await _put(client, tutor, group, start_date=monday(7).isoformat())
    assert resp.status_code == 422
    assert resp.json()["detail"].startswith("Your new plan has its first exam on ")


async def test_the_number_of_queries_does_not_grow_with_the_plan(client, tutor, group, live):
    async def count(call) -> int:
        seen = []

        def on_execute(*_):
            seen.append(1)

        event.listen(engine.sync_engine, "before_cursor_execute", on_execute)
        try:
            assert (await call()).status_code == 200
        finally:
            event.remove(engine.sync_engine, "before_cursor_execute", on_execute)
        return len(seen)

    async def read():
        return await client.get(_url(group), headers=tutor["headers"])

    async def preview():
        return await _preview(client, tutor, group)

    await _saved(client, tutor, group, every_weeks=4)
    few = (await count(read), await count(preview))
    await _saved(client, tutor, group, weekdays=[0, 1, 2, 3, 4, 5, 6])
    many = (await count(read), await count(preview))
    assert many == few


# --- Moving one date -----------------------------------------------------------


async def test_moving_one_date_leaves_every_other_as_it_was(client, tutor, group, live):
    saved = await _saved(client, tutor, group)
    item = _day(saved["items"], monday(1))
    to = monday(4) + timedelta(days=2)
    resp = await _patch(client, tutor, group, item["id"], to)
    assert resp.status_code == 200, resp.text
    moved = _day(resp.json()["items"], monday(1))
    assert (moved["scheduled_date"], moved["moved"]) == (to.isoformat(), True)
    assert moved["exam_paper"] == item["exam_paper"]
    assert [i for i in resp.json()["items"] if i["id"] != item["id"]] == [
        i for i in saved["items"] if i["id"] != item["id"]
    ]
    # In date order, not pattern order.
    shown = [i["scheduled_date"] for i in resp.json()["items"]]
    assert shown == sorted(shown)


async def test_a_date_on_or_after_the_exam_is_refused_and_nothing_is_saved(
    client, tutor, group, live
):
    saved = await _saved(client, tutor, group)
    item = _day(saved["items"], monday(1))
    for day in (P4_EXAM, P4_EXAM + timedelta(days=30)):
        resp = await _patch(client, tutor, group, item["id"], day)
        assert resp.status_code == 422
        assert resp.json()["detail"] == (
            f"Paper 4 is on {P4_EXAM.day} {P4_EXAM:%B}. Pick a day before it."
        )
    early = await _patch(client, tutor, group, item["id"], server_today() - timedelta(days=1))
    assert early.json()["detail"] == "Pick today or a later day."
    soon = await _patch(client, tutor, group, item["id"], monday() - timedelta(days=1))
    assert soon.json()["detail"].startswith("Past papers start on ")
    assert await _get(client, tutor, group) == saved


async def test_a_paper_already_past_can_still_be_moved_to_a_later_day(client, tutor, group, live):
    saved = await _saved(client, tutor, group)
    item = _day(saved["items"], monday(1))
    gone = server_today() - timedelta(days=3)
    async with async_session() as s:
        planned = await s.get(PlannedPastPaper, item["id"])
        planned.scheduled_date = gone
        await s.commit()
    resp = await _patch(client, tutor, group, item["id"], monday(2))
    assert resp.status_code == 200, resp.text
    assert _day(resp.json()["items"], monday(1))["scheduled_date"] == monday(2).isoformat()


async def test_another_classes_date_is_not_found(client, tutor, group, live):
    item = (await _saved(client, tutor, group))["items"][0]
    second = await client.post(
        "/api/v1/groups",
        json={"name": "Chem Y11", "subject_id": group["subject"]["id"]},
        headers=tutor["headers"],
    )
    await _teaching_plan(second.json(), tutor)
    for item_id in (item["id"], 10**9):
        resp = await _patch(client, tutor, second.json(), item_id, monday(3))
        assert resp.status_code == 404
        assert resp.json()["detail"] == "Past paper not found"


# --- Accepting a teaching plan -------------------------------------------------


async def test_a_draft_changes_nothing_and_accepting_it_lays_the_dates_out_again(
    client, tutor, group, live
):
    # Week 2 is Paper 2's; the tutor put it in week 5.
    saved = await _saved(client, tutor, group, moves=[_move(monday(2), monday(5))])
    papers = [("Paper 2", monday(5)), ("Paper 4", P4_EXAM - timedelta(weeks=2))]
    await _waiting_draft(group, tutor, papers=papers, start=monday())
    assert (await _get(client, tutor, group))["items"] == saved["items"]

    await _accept(client, tutor, group)
    seen = await _get(client, tutor, group)
    back = _day(seen["items"], monday(2))
    assert (back["scheduled_date"], back["moved"]) == (monday(2).isoformat(), False)
    assert back["id"] == _day(saved["items"], monday(2))["id"]
    assert seen["items"][-1]["scheduled_date"] == monday(15).isoformat()
    assert {
        i["exam_paper"] for i in seen["items"] if i["pattern_date"] >= monday(5).isoformat()
    } == {"Paper 4"}
    change = seen["last_change"]
    assert change.pop("at").startswith(str(datetime.now(timezone.utc).year))
    assert change == {
        "dates_added": 0,
        "dates_removed": 2,
        "undone_moves": [
            {
                "exam_paper": "Paper 2",
                "moved_date": monday(5).isoformat(),
                "new_date": monday(2).isoformat(),
            }
        ],
        "papers_gone": [],
        "capped": False,
    }
    # The tutor saves the setup screen, so there is nothing left to tell them.
    assert (await _saved(client, tutor, group))["last_change"] is None


async def test_a_new_break_takes_its_dates_out_and_leaves_a_moved_one(client, tutor, group, live):
    moved_to = monday(6) + timedelta(days=1)
    await _saved(client, tutor, group, moves=[_move(monday(2), moved_to)])
    away = (monday(2), monday(3) + timedelta(days=6), "Trip")
    await _waiting_draft(group, tutor, start=monday(), breaks=[away])
    await _accept(client, tutor, group)
    seen = await _get(client, tutor, group)
    assert _day(seen["items"], monday(2))["scheduled_date"] == moved_to.isoformat()
    assert monday(3).isoformat() not in {i["pattern_date"] for i in seen["items"]}
    assert (seen["last_change"]["dates_removed"], seen["last_change"]["undone_moves"]) == (1, [])


async def test_a_moved_paper_cannot_go_back_to_a_day_that_is_now_a_break(
    client, tutor, group, live
):
    await _saved(client, tutor, group, moves=[_move(monday(2), monday(6))])
    away = (monday(2), monday(2), "Trip")
    await _waiting_draft(group, tutor, start=monday(), breaks=[away])
    await _accept(client, tutor, group)
    item = _day((await _get(client, tutor, group))["items"], monday(2))
    resp = await _patch(client, tutor, group, item["id"], monday(2))
    assert resp.status_code == 422
    assert resp.json()["detail"] == "That day is not in the plan any more. Pick another day."


async def test_an_accept_that_changes_no_date_keeps_the_last_change_to_read(
    client, tutor, group, live
):
    await _saved(client, tutor, group)
    away = (monday(3), monday(3), "Trip")
    for _ in range(2):
        await _waiting_draft(group, tutor, start=monday(), breaks=[away])
        await _accept(client, tutor, group)
        assert (await _get(client, tutor, group))["last_change"]["dates_removed"] == 1


async def test_when_no_ticked_paper_is_left_the_dates_go_and_the_tab_can_ask(
    client, tutor, group, live
):
    await _saved(client, tutor, group)
    await _waiting_draft(group, tutor, papers=[("Paper 6", P4_EXAM)], start=monday())
    await _accept(client, tutor, group)
    seen = await _get(client, tutor, group)
    assert seen["items"] == []
    assert seen["settings"]["exam_papers"] == []
    assert seen["last_change"]["papers_gone"] == ["Paper 2", "Paper 4"]


async def test_too_many_dates_after_an_accept_are_cut_and_the_accept_still_works(
    client, tutor, group, live
):
    await _saved(client, tutor, group, weekdays=[0, 1, 2, 3, 4, 5, 6])
    later = [("Paper 2", P2_EXAM), ("Paper 4", monday(60))]
    await _waiting_draft(group, tutor, papers=later, start=monday())
    await _accept(client, tutor, group)
    seen = await _get(client, tutor, group)
    assert len(seen["items"]) == 200
    assert seen["last_change"]["capped"] is True


async def test_a_class_without_a_past_paper_plan_accepts_as_before(client, tutor, group, live):
    await _waiting_draft(group, tutor, start=monday())
    await _accept(client, tutor, group)
    seen = await _get(client, tutor, group)
    assert seen["settings"] is None
    assert seen["start_date"] == monday().isoformat()


# --- The start date stays when lesson settings are saved -------------------------


async def test_a_save_of_the_lesson_settings_keeps_the_start(client, tutor, group, live):
    await _saved(client, tutor, group)
    resp = await _inputs(client, tutor, group)
    assert resp.status_code == 200, resp.text
    assert resp.json()["draft"]["past_paper_start_date"] == monday().isoformat()


@pytest.mark.parametrize("stale", [None, monday(9).isoformat()])
async def test_a_page_opened_before_cannot_clear_or_change_the_start(
    client, tutor, group, live, stale
):
    await _saved(client, tutor, group)
    resp = await _inputs(client, tutor, group, past_paper_start_date=stale)
    assert resp.status_code == 200, resp.text
    assert resp.json()["draft"]["past_paper_start_date"] == monday().isoformat()


async def test_a_class_with_no_past_paper_plan_keeps_the_start_unless_one_is_sent(
    client, tutor, group
):
    await _teaching_plan(group, tutor, start=monday(2))
    kept = await _inputs(client, tutor, group)
    assert kept.json()["draft"]["past_paper_start_date"] == monday(2).isoformat()
    sent = await _inputs(client, tutor, group, past_paper_start_date=monday(4).isoformat())
    assert sent.json()["draft"]["past_paper_start_date"] == monday(4).isoformat()


async def test_an_exam_moved_before_the_start_names_the_date_to_change(client, tutor, group, live):
    await _saved(client, tutor, group, start_date=monday(4).isoformat())
    papers = [{"name": "Paper 2", "exam_date": monday(3).isoformat()}]
    resp = await _inputs(client, tutor, group, papers=papers)
    assert resp.status_code == 422
    assert resp.json()["detail"] == (
        f"Past papers start on {monday(4).day} {monday(4):%B}, after this first exam. "
        "Change their start in Past papers first."
    )


async def test_a_leftover_start_nothing_is_planned_from_does_not_stop_the_save(
    client, tutor, group
):
    await _teaching_plan(group, tutor, start=monday(4))
    papers = [{"name": "Paper 2", "exam_date": monday(3).isoformat()}]
    resp = await _inputs(client, tutor, group, papers=papers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["draft"]["past_paper_start_date"] == monday(3).isoformat()


# --- Readiness -----------------------------------------------------------------


async def _readiness_jobs() -> list[dict]:
    async with async_session() as s:
        return [
            j.payload
            for j in await s.scalars(select(Job).where(Job.type == "compute_readiness_v2"))
        ]


async def test_readiness_runs_only_when_the_past_paper_gate_opens_or_closes_today(
    client, tutor, group, student, live
):
    today = past_paper_phase.utc_today()
    ahead, now = (today + timedelta(days=1)).isoformat(), today.isoformat()
    run = {"student_id": student["user"]["id"], "subject_id": group["subject"]["id"]}

    async def clear():
        async with async_session() as s:
            for job in await s.scalars(select(Job).where(Job.type == "compute_readiness_v2")):
                await s.delete(job)
            await s.commit()

    await clear()
    await _saved(client, tutor, group, start_date=ahead)  # closed before, closed now
    assert await _readiness_jobs() == []
    await _saved(client, tutor, group, start_date=now)  # opens
    assert await _readiness_jobs() == [run]
    await clear()
    await _saved(client, tutor, group, start_date=now, every_weeks=2)  # open, stays open
    assert await _readiness_jobs() == []
    await _saved(client, tutor, group, start_date=ahead)  # closes
    assert await _readiness_jobs() == [run]


# --- Who may ask ---------------------------------------------------------------


async def _as_everyone_else(client, tutor, student) -> list[tuple[str, dict, int]]:
    async with async_session() as s:
        colleague = await make_user(
            s,
            organization_id=await org_id(s),
            role=UserRole.tutor,
            name="Colleague",
            email="colleague@example.com",
        )
        await s.commit()
        token = create_access_token(colleague.id, colleague.token_version)
    parent = await register_parent(client, tutor, student)
    other = await register_other_tutor(client)
    return [
        ("another organization's tutor", other["headers"], 404),
        ("another tutor here", {"Authorization": f"Bearer {token}"}, 404),
        ("the student", student["headers"], 403),
        ("the parent", parent["headers"], 403),
        ("nobody", {}, 401),
    ]


async def test_only_the_classes_own_tutor_can_read_preview_save_or_move(
    client, tutor, group, student, live
):
    item = (await _saved(client, tutor, group))["items"][0]
    people = await _as_everyone_else(client, tutor, student)
    client.cookies.clear()
    before = await _stored()
    change = _body(every_weeks=3)
    for who, headers, code in people:
        for method, suffix, body in (
            ("GET", "", None),
            ("PUT", "", change),
            ("POST", "/preview", change),
            ("PATCH", f"/items/{item['id']}", {"scheduled_date": monday(5).isoformat()}),
        ):
            resp = await client.request(method, _url(group, suffix), json=body, headers=headers)
            assert resp.status_code == code, (who, method, resp.text)
            assert "Paper 2" not in resp.text
    assert await _stored() == before


async def test_the_role_is_checked_before_the_request_is_read(client, group, student, live):
    # 403 and not 422: the gate is in the signature, not only in the class lookup (`BE-17`).
    for method, suffix in (("PUT", ""), ("POST", "/preview"), ("PATCH", "/items/1")):
        resp = await client.request(
            method, _url(group, suffix), json={}, headers=student["headers"]
        )
        assert resp.status_code == 403, (method, resp.text)


async def test_a_deleted_class_has_no_past_paper_plan(client, tutor, group, live):
    item = (await _saved(client, tutor, group))["items"][0]
    await client.delete(f"/api/v1/groups/{group['id']}", headers=tutor["headers"])
    assert (await client.get(_url(group), headers=tutor["headers"])).status_code == 404
    assert (await _put(client, tutor, group)).status_code == 404
    assert (await _patch(client, tutor, group, item["id"], monday(5))).status_code == 404
