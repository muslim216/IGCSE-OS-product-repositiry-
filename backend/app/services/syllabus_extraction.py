"""AI extraction: read an uploaded syllabus document and draft the subject's
chapter tree (chapters, each holding its markable topics) for a tutor to review
before it's applied as a real Subject the platform can assign homework and track
readiness against.

Chapter-first since task 2.3 (AV-9, AV-10): a chapter is what the teaching plan
schedules and what a classified belongs to, so the draft has to carry it.

Grade boundaries left the draft in the same change: a syllabus document publishes
a specification, not a series' boundaries, so a model asked for them was guessing.
They are tutor-entered (task 2.4, AV-11)."""

from __future__ import annotations

import logging
import math
import re
from typing import Any

from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db import release_connection
from app.models import AiFeature, SubjectLevel, SyllabusUpload, SyllabusUploadStatus, User
from app.schemas.syllabus import (
    CHAPTER_CODE_MAX,
    CHAPTER_TITLE_MAX,
    CONTROL_CHARACTERS,
    EXAM_BOARD_MAX,
    GRADE_SCALE_MAX,
    SAVED_DEPTH_MAX,
    SUBJECT_NAME_MAX,
    TOPIC_CODE_MAX,
    TOPIC_TITLE_MAX,
    TREE_ROWS_MAX,
    WEIGHT_MAX,
    SyllabusDraft,
    SyllabusDraftChecked,
    position_label,
)
from app.services import storage
from app.services.ai import (
    file_block,
    output_ceiling,
    record_usage,
    require_parsed,
    structured_complete,
)
from app.services.grade_boundaries import normalise_grade_scale
from app.services.job_errors import DocumentProblem, safe_job_error

log = logging.getLogger("jobs")


class ExtractedSubtopic(BaseModel):
    code: str = Field(description="Sub-point number exactly as printed, e.g. '1.3.2'")
    title: str = Field(description="Sub-point title; fold any deeper printed points into this text")
    weight: float = Field(
        default=1.0,
        description="Relative importance for readiness weighting; 1.0 unless the syllabus "
        "clearly emphasises some sections over others",
    )


class ExtractedTopic(BaseModel):
    code: str = Field(description="Syllabus section/topic number exactly as printed, e.g. '1.3'")
    title: str = Field(description="Topic title")
    weight: float = Field(
        default=1.0,
        description="Relative importance for readiness weighting; 1.0 unless the syllabus "
        "clearly emphasises some sections over others",
    )
    # A fixed depth, not `list[ExtractedTopic]`: Anthropic refuses a schema whose
    # definitions refer to themselves, so a recursive model failed every syllabus
    # upload (T-025). Chapter -> topic -> sub-topic is the depth syllabuses print,
    # and `Topic.parent_id` and apply take it as they always have;
    # tests/test_output_format_schemas.py keeps every output model acyclic.
    children: list[ExtractedSubtopic] = Field(default_factory=list)


class ExtractedChapter(BaseModel):
    code: str = Field(description="Chapter/unit number exactly as printed, e.g. '1'")
    title: str = Field(description="Chapter title")
    topics: list[ExtractedTopic] = Field(
        description="The markable topics in this chapter, in syllabus order"
    )


class SyllabusExtractionResult(BaseModel):
    exam_board: str = Field(
        description="Exam board name, e.g. 'Edexcel IGCSE', 'Cambridge O Level'"
    )
    code: str = Field(description="Official syllabus/specification code, e.g. '4CH1', '5070'")
    name: str = Field(description="Subject name, e.g. 'Chemistry'")
    # AV-7 forbids assuming an IGCSE-shaped world, and PROD-2 forbids inventing a
    # value to fill a gap — so this is read off the document or left None for the
    # tutor to state during review. Apply refuses a draft that still has none.
    level: SubjectLevel | None = Field(
        default=None,
        description="The qualification this syllabus is for, ONLY if the document states it. "
        "Leave null if it does not — never guess.",
    )
    grade_scale: str = Field(description="'9-1' or 'A*-E' etc., as used by this syllabus")
    chapters: list[ExtractedChapter] = Field(
        description="The syllabus's chapters/units in order, each holding its own topics"
    )


#: Where an upload can be while a read is behind it. Anything else means the
#: tutor has moved on: they corrected the draft by hand, or applied it.
_AWAITING_A_READ = (SyllabusUploadStatus.extracting, SyllabusUploadStatus.extraction_failed)


async def extract_syllabus(session: AsyncSession, payload: dict) -> None:
    upload_id = payload["syllabus_upload_id"]
    upload = await session.get(SyllabusUpload, upload_id)
    if upload is None:
        return
    if upload.status not in _AWAITING_A_READ:
        # The tutor fixed the draft by hand while this waited to try again.
        # Reading now would replace their corrections.
        return
    try:
        await _run_extraction(session, upload)
        if upload.status in _AWAITING_A_READ:
            upload.status = SyllabusUploadStatus.review
            upload.error = None
    except Exception as exc:
        # As it is now, not as it was when the read began.
        await session.refresh(upload)
        if upload.status in _AWAITING_A_READ:
            upload.status = SyllabusUploadStatus.extraction_failed
            upload.error = safe_job_error(exc)
        await session.commit()
        raise


async def syllabus_read_given_up(session: AsyncSession, payload: dict, error: str) -> None:
    """The `on_give_up` hook for `extract_syllabus` (see `register_handler` in
    app/workers/jobs.py): only an upload still `extracting` is marked failed."""
    await session.execute(
        update(SyllabusUpload)
        .where(
            SyllabusUpload.id == payload["syllabus_upload_id"],
            SyllabusUpload.status == SyllabusUploadStatus.extracting,
        )
        .values(status=SyllabusUploadStatus.extraction_failed, error=error)
    )


async def _run_extraction(session: AsyncSession, upload: SyllabusUpload) -> None:
    content: list[dict] = [file_block(await storage.read_file(upload.file_path), upload.file_mime)]
    content.append(
        {
            "type": "text",
            "text": "Extract the full chapter tree from this syllabus document.",
        }
    )

    tutor = await session.get(User, upload.tutor_id)
    assert tutor is not None
    await release_connection(session)
    response = await structured_complete(
        organization_id=tutor.organization_id,
        surface="syllabus",
        content=content,
        output_format=SyllabusExtractionResult,
        # The whole answer the routed model can give, and the long deadline:
        # no subject can be set up without this read, so its length must never
        # be what fails it (owner, 5 Nov 2026; `ai.ESSENTIAL_SURFACES`). A 16,000
        # limit cut off a real chemistry specification.
        max_tokens=output_ceiling("syllabus"),
        timeout_seconds=get_settings().ai_essential_call_timeout_seconds,
    )
    await record_usage(
        session,
        response,
        organization_id=tutor.organization_id,
        tutor_id=upload.tutor_id,
        student_id=None,
        feature=AiFeature.extraction,
    )
    result = require_parsed(response)
    if not result.chapters:
        raise DocumentProblem("No chapters were found in the document")
    # Chapters alone are not a syllabus: marks, mistakes and readiness all
    # attach at topic level, so a chapter-only draft applies cleanly into a
    # subject nothing can ever be tracked against. The flat extractor rejected
    # an empty topic list for the same reason (cubic).
    if not any(chapter.topics for chapter in result.chapters):
        raise DocumentProblem("No topics were found in the document")

    # A read can take most of an hour, and the page lets the tutor correct an
    # earlier draft meanwhile. Theirs stands. Locked until the job commits, so an
    # edit arriving now waits and is saved over this one rather than under it.
    await session.refresh(upload, with_for_update=True)
    if upload.status not in _AWAITING_A_READ:
        log.info("syllabus upload %s was corrected by hand; the new read is dropped", upload.id)
        return

    # Through `SyllabusDraft`, so a sub-topic is stored with `children: []` like
    # every other node: the review page and the apply step read that list on
    # every node, and `ExtractedSubtopic` has none to dump.
    upload.draft = SyllabusDraft.model_validate(tidy_answer(result.model_dump())).model_dump()


# Whitespace control characters (a line break inside a title) become a space so
# the words either side stay apart; the rest are dropped.
# Two steps, each run of whitespace and then whether it holds a break: one
# pattern for both retries the run from every space in it, and the time grows
# with the square of its length (T-034).
_WHITESPACE = re.compile(r"\s+")
_LINE_BREAK = re.compile(r"[\t\n\r\v\f\x1c-\x1f\x85\u2028\u2029]")
# What Postgres cannot store at all: NUL in text, and lone surrogates, which
# have no UTF-8 encoding.
_UNSTORABLE = re.compile(r"[\x00\ud800-\udfff]")


def _join_lines(value: str) -> str:
    return _WHITESPACE.sub(lambda run: " " if _LINE_BREAK.search(run[0]) else run[0], value)


def _tidy_text(value: str, *, is_code: bool) -> str:
    value = _UNSTORABLE.sub("", value)
    if is_code:
        # Only the ends. Dropping a character inside a code would silently
        # make it another code ("1.1\x962" would become "1.12" and merge with
        # that topic at apply); kept, apply names it for the tutor to fix.
        return value.strip()
    return CONTROL_CHARACTERS.sub("", _join_lines(value)).strip()


def _tidy_strings(value: Any, *, is_code: bool = False) -> Any:
    if isinstance(value, str):
        return _tidy_text(value, is_code=is_code)
    if isinstance(value, dict):
        return {key: _tidy_strings(item, is_code=key == "code") for key, item in value.items()}
    if isinstance(value, list):
        return [_tidy_strings(item) for item in value]
    return value


def _known_scale(scale: object) -> str:
    """The scale in its known form ("A*-E (IAL); A-E (IAS)" is "A*-E"), else
    as written. Anything not text is no scale at all."""
    if not isinstance(scale, str):
        return ""
    return normalise_grade_scale(scale) or scale


def _cut(value: str, length: int) -> str:
    return value[:length].rstrip()


# Names, cut to their columns on every path: a shortened name is harmless and
# in front of the tutor at review. The subject code is not here. A cut code is
# silently a different code, and could be another subject's, which apply would
# then update instead of creating this one (T-034). It stays as read, the tutor
# can edit it, and apply names it when it does not fit.
_CUT_TO_FIT = {"exam_board": EXAM_BOARD_MAX, "name": SUBJECT_NAME_MAX}


def _tidy(draft: dict) -> dict:
    """What every path does to a draft: strings made storable, the scale put in
    its known form, and the subject's names made to fit."""
    tidy = _tidy_strings(draft)
    for field, length in _CUT_TO_FIT.items():
        if isinstance(tidy.get(field), str):
            tidy[field] = _cut(tidy[field], length)
    tidy["grade_scale"] = _known_scale(tidy.get("grade_scale"))
    return tidy


def _nodes(nodes: list, at: tuple[int, ...]) -> list[tuple[tuple[int, ...], dict]]:
    """Every topic under a chapter, depth first, with where it sits."""
    found: list[tuple[tuple[int, ...], dict]] = []
    for index, node in enumerate(nodes):
        if isinstance(node, dict):
            found.append(((*at, index), node))
            found.extend(_nodes(node.get("children") or [], (*at, index)))
    return found


def _every_node(draft: dict) -> list[tuple[tuple[int, ...], dict]]:
    found = []
    for c, chapter in enumerate(draft.get("chapters") or []):
        if isinstance(chapter, dict):
            found.extend(_nodes(chapter.get("topics") or [], (c,)))
    return found


def tidy_answer(answer: dict) -> dict:
    """The AI's answer made storable, without failing the read.

    The read has been paid for and may have taken most of an hour, so nothing
    here refuses it (T-033). NUL and lone surrogates go everywhere (Postgres
    cannot store them), other control characters from free text. The exam
    board and subject name are cut to fit by `_tidy`, as on every path. Titles
    are cut here too: a shortened title is harmless and in front of the tutor
    at review. Codes are never cut, because a
    cut code is silently a different code; an over-long one stays as read, the
    tutor can edit it, and apply names it. A grade scale is put in its known
    form, and one that is unknown and too long to store is left empty for the
    tutor to choose.
    """
    tidy = _tidy(answer)
    if len(tidy["grade_scale"]) > GRADE_SCALE_MAX:
        tidy["grade_scale"] = ""
    for chapter in tidy["chapters"]:
        chapter["title"] = _cut(chapter["title"], CHAPTER_TITLE_MAX)
    for _, topic in _every_node(tidy):
        topic["title"] = _cut(topic["title"], TOPIC_TITLE_MAX)
    return tidy


class DraftNotValid(Exception):
    """A draft that cannot be saved or applied, with the reason in words for the tutor."""


def _rows_and_levels(draft: dict) -> tuple[int, int]:
    """How many chapters and topics the tree holds, and how many levels deep it
    goes, the chapters being the first.

    One level at a time rather than by calling itself: this is what bounds a
    draft, so it has to be safe on one that nothing has bounded yet. It reads
    stored drafts too, so anything that is not a list of rows counts as none."""
    rows = levels = 0
    level: list = [draft]
    key = "chapters"
    while True:
        lists = [node.get(key) for node in level if isinstance(node, dict)]
        level = [item for items in lists if isinstance(items, list) for item in items]
        if not level:
            return rows, levels
        rows += len(level)
        levels += 1
        key = "topics" if levels == 1 else "children"


def _refuse_too_many_levels(levels: int) -> None:
    if levels > SAVED_DEPTH_MAX:
        raise DraftNotValid(
            "This syllabus has too many levels. A syllabus goes chapter, topic, sub-topic, "
            "no further."
        )


def tidy_for_save(draft: dict) -> dict:
    """A draft the tutor is part-way through editing, made storable.

    Deliberately lenient (T-033 review). The review page saves the whole draft
    on every keystroke and puts the stored one back when a save fails, so
    refusing a half-typed value would undo the tutor's typing: a code being
    shortened a character at a time, a code cleared to retype, a weight of "0"
    on the way to "0.5", and one bad field would block every other edit.
    Length, emptiness and the shape of the tree are checked at apply
    (`check_draft`). Refused here: only a weight that is not a finite number,
    which a JSON column on Postgres cannot store, and a tree nested far past
    any syllabus, which the page cannot produce.
    """
    _, levels = _rows_and_levels(draft)
    _refuse_too_many_levels(levels)
    tidy = _tidy(draft)
    for at, node in _every_node(tidy):
        weight = node.get("weight")
        if isinstance(weight, float) and not math.isfinite(weight):
            raise DraftNotValid(f"{_label(tidy, at)}: the weight must be a number.")
    return tidy


def check_draft(raw: object) -> SyllabusDraftChecked:
    """`raw` held to the tables it will be applied into, or `DraftNotValid`.

    Tidied first, as extraction and the save are, so a draft stored before
    T-033 applies: the AI's own wording of a grade scale ("A*-E (IAL); A-E
    (IAS)") and a line break in a title. Then the strict schema; its failures
    become words naming the field. Those words may repeat a code from the
    draft, the tutor's own text and already on their screen, but never
    Pydantic's echo of the input or anything from the database.
    """
    data = raw
    if isinstance(raw, dict):
        # Before anything reads the rows themselves: tidying and checking a
        # draft both cost more the bigger it is (T-034).
        rows, levels = _rows_and_levels(raw)
        if rows > TREE_ROWS_MAX:
            raise DraftNotValid(
                f"This syllabus has {rows} chapters and topics, and a subject can hold "
                f"{TREE_ROWS_MAX}. Upload only the part you teach."
            )
        _refuse_too_many_levels(levels)
        data = _tidy(raw)
    try:
        return SyllabusDraftChecked.model_validate(data)
    except ValidationError as exc:
        raise DraftNotValid(_in_plain_words(exc, data)) from None


_SUBJECT_FIELDS = {
    "exam_board": "exam board",
    "code": "subject code",
    "name": "subject name",
    "level": "level",
    "grade_scale": "grade scale",
    "chapters": "chapter list",
}
_NODE_FIELDS = {
    "code": "code",
    "title": "title",
    "weight": "weight",
    "topics": "topic list",
    "children": "sub-topic list",
}
_OUR_OWN_WORDS = {"too_deep", "repeats_ancestor"}
_NUMBER_PROBLEMS = {
    "finite_number",
    "greater_than",
    "less_than_equal",
    "float_parsing",
    "float_type",
}
_SHOWN_AT_MOST = 3


def _problem(kind: str, field: str, ctx: dict) -> str:
    if kind == "string_too_long":
        return f"the {field} is longer than {ctx.get('max_length')} characters"
    if kind == "string_too_short":
        return f"the {field} is empty"
    if kind == "missing":
        return f"the {field} is missing"
    if kind == "control_character":
        return f"the {field} contains a control character"
    if kind in _NUMBER_PROBLEMS:
        return f"the {field} must be a number above 0 and at most {WEIGHT_MAX:g}"
    if kind == "enum":
        return f"the {field} must be IGCSE, O Level or A Level"
    return f"the {field} is not valid"


def _label(data: object, at: tuple[int, ...]) -> str:
    """Where a node sits: by its code when that is a usable one, else by
    position, counted from one as the tutor counts rows on screen."""
    node: object = data
    for depth, index in enumerate(at):
        key = "chapters" if depth == 0 else "topics" if depth == 1 else "children"
        items = node.get(key) if isinstance(node, dict) else None
        node = items[index] if isinstance(items, list) and index < len(items) else None
    code = node.get("code") if isinstance(node, dict) else None
    if isinstance(code, str):
        code = code.strip()
        longest = CHAPTER_CODE_MAX if len(at) == 1 else TOPIC_CODE_MAX
        if 0 < len(code) <= longest and not CONTROL_CHARACTERS.search(code):
            return f"{'Chapter' if len(at) == 1 else 'Topic'} {code}"
    return position_label(at)


def _sentence(error: Any, data: object) -> str:
    loc = list(error["loc"])
    kind = error["type"]
    if not loc:
        if kind in _OUR_OWN_WORDS:
            return f"{error['msg']}."
        return "The syllabus draft is not valid."
    path: list[tuple[str, int]] = []
    while len(loc) >= 2 and isinstance(loc[0], str) and isinstance(loc[1], int):
        path.append((loc.pop(0), loc.pop(0)))
    if not path:
        field = _SUBJECT_FIELDS.get(str(loc[0]), str(loc[0]).replace("_", " "))
        problem = _problem(kind, field, error.get("ctx") or {})
        return f"{problem[0].upper()}{problem[1:]}."
    label = _label(data, tuple(index for _, index in path))
    if not loc:
        return f"{label} is not valid."
    field = _NODE_FIELDS.get(str(loc[0]), str(loc[0]).replace("_", " "))
    return f"{label}: {_problem(kind, field, error.get('ctx') or {})}."


def _in_plain_words(exc: ValidationError, data: object) -> str:
    sentences = list(dict.fromkeys(_sentence(error, data) for error in exc.errors()))
    shown = " ".join(sentences[:_SHOWN_AT_MOST])
    hidden = len(sentences) - _SHOWN_AT_MOST
    if hidden > 0:
        shown += f" ({hidden} more to fix.)"
    return shown
