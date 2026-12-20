"""Assignment creation from an uploaded question paper.

One call stores the paper (and optional mark scheme), creates the `Classified`
and the `Assignment` that points at it, and queues extraction — replacing the
two-request flow where a failure in between left an orphaned classified.
"""

import logging
import re
from datetime import datetime
from pathlib import Path

from fastapi import UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Assignment, AssignmentStatus, Classified, Group, User, WorkKind
from app.services import storage
from app.services.work import create_work
from app.workers.jobs import enqueue

log = logging.getLogger("api")


def title_from_filename(name: str) -> str:
    """A title a student can read, from an uploaded file's name.

    "CH-01_HW copy.pdf" -> "CH-01 HW". The set-homework screen suggests a title
    and always sends one, so this is the fallback for a request without it."""
    stem = re.sub(r"\s+", " ", Path(name).stem.replace("_", " ")).strip()
    stem = re.sub(r"( \(\d+\)| copy( \d+)?)$", "", stem, flags=re.IGNORECASE)
    return stem or name


async def create_from_upload(
    session: AsyncSession,
    *,
    group: Group,
    tutor: User,
    file: UploadFile,
    mark_scheme: UploadFile | None = None,
    title: str | None = None,
    instructions: str | None = None,
    due_at: datetime | None = None,
    question_range: str | None = None,
    chapter_id: int | None = None,
    notes: str | None = None,
) -> Assignment:
    """Store the paper and set it as homework. Commits on success.

    Files land on disk before the rows that reference them exist, so anything
    that fails afterwards (a rejected mark scheme, a DB error) must take the
    already-written files with it — an unreferenced file is invisible and can
    never be cleaned up.
    """
    written: list[str] = []
    try:
        path, name, mime = await storage.save_upload(file, organization_id=group.organization_id)
        written.append(path)
        resolved_title = ((title or "").strip() or title_from_filename(name))[:255]
        classified = Classified(
            organization_id=group.organization_id,
            tutor_id=tutor.id,
            subject_id=group.subject_id,
            title=resolved_title,
            file_path=path,
            file_name=name,
            file_mime=mime,
            # The chapter the tutor is teaching, and that chapter's marking
            # notes (AV-20, AV-21). The caller has already checked the chapter
            # belongs to the group's subject — the composite foreign key would
            # otherwise turn a mismatch into a 500 here, after the file is
            # already on disk.
            chapter_id=chapter_id,
            notes=notes,
        )
        if mark_scheme is not None:
            ms_path, ms_name, ms_mime = await storage.save_upload(
                mark_scheme, organization_id=group.organization_id
            )
            written.append(ms_path)
            classified.mark_scheme_path = ms_path
            classified.mark_scheme_name = ms_name
            classified.mark_scheme_mime = ms_mime
        session.add(classified)
        await session.flush()

        work = await create_work(
            session,
            kind=WorkKind.homework,
            organization_id=group.organization_id,
            subject_id=group.subject_id,
            title=resolved_title,
        )
        assignment = Assignment(
            work_id=work.id,
            group_id=group.id,
            classified_id=classified.id,
            title=resolved_title,
            instructions=instructions or None,
            due_at=due_at,
            question_range=question_range or None,
            status=AssignmentStatus.extracting,
        )
        session.add(assignment)
        await session.flush()
        await enqueue(session, "extract_assignment", {"assignment_id": assignment.id})
        await session.commit()
    except Exception:
        await session.rollback()
        for rel_path in written:
            # Each delete is isolated: a failure here (a network blip against
            # S3, unlike local unlink(missing_ok=True) which never raises)
            # must not stop the remaining files from being cleaned up, and
            # must not replace the original exception this except block is
            # already handling.
            try:
                await storage.delete_file(rel_path)
            except Exception:
                log.exception("could not clean up orphaned upload key=%s", rel_path)
        raise

    return assignment
