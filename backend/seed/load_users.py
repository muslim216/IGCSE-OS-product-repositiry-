"""Pretend students for the load test (T-072). Never run this against production.

Run after `python -m seed.demo`, on a throwaway database:

    python -m seed.load_users            # 45 students, the default
    python -m seed.load_users 100

Adds `load_student_01`... (password `demo1234`) to the demo class, and a fresh
published homework each run, so every pretend student has something open to
hand in, however many times the test is repeated. Idempotent for the students:
existing ones are kept.
"""

import asyncio
import sys
from datetime import datetime, timezone

from sqlalchemy import select

from app.config import get_settings
from app.db import async_session
from app.models import (
    Assignment,
    AssignmentQuestion,
    AssignmentStatus,
    Group,
    GroupMember,
    User,
    UserRole,
    WorkKind,
)
from app.security import hash_password
from app.services.work import create_work

PASSWORD = "demo1234"
DEFAULT_STUDENTS = 45


def _refuse_production() -> None:
    # The live API runs on Render with RENDER set; a load-test seed there would
    # put pretend students into a real tutor's class.
    if get_settings().render:
        sys.exit("refusing to add load-test students on a Render deployment")


async def main(count: int) -> None:
    _refuse_production()
    async with async_session() as session:
        tutor = await session.scalar(select(User).where(User.email == "demo-tutor@example.com"))
        if tutor is None:
            sys.exit("run `python -m seed.demo` first")
        group = await session.scalar(
            select(Group).where(Group.tutor_id == tutor.id).order_by(Group.id).limit(1)
        )
        if group is None:
            sys.exit("the demo tutor has no class")

        pw = hash_password(PASSWORD)
        added = 0
        for n in range(1, count + 1):
            username = f"load_student_{n:02d}"
            student = await session.scalar(select(User).where(User.username == username))
            if student is None:
                student = User(
                    username=username,
                    password_hash=pw,
                    role=UserRole.student,
                    name=f"Load Student {n:02d}",
                    created_by_id=tutor.id,
                    organization_id=tutor.organization_id,
                )
                session.add(student)
                await session.flush()
                session.add(GroupMember(group_id=group.id, student_id=student.id))
                added += 1

        stamp = datetime.now(timezone.utc).strftime("%d %b %H:%M")
        title = f"Load test homework {stamp}"
        work = await create_work(
            session,
            kind=WorkKind.homework,
            organization_id=group.organization_id,
            subject_id=group.subject_id,
            title=title,
        )
        assignment = Assignment(
            work_id=work.id,
            group_id=group.id,
            title=title,
            status=AssignmentStatus.published,
        )
        session.add(assignment)
        await session.flush()
        for position, (number, summary, marks) in enumerate(
            [("1", "Define an isotope", 4), ("2", "Explain how ions form", 6)]
        ):
            session.add(
                AssignmentQuestion(
                    assignment_id=assignment.id,
                    position=position,
                    number=number,
                    text_summary=summary,
                    max_marks=marks,
                    has_mark_scheme=True,
                )
            )
        await session.commit()
        print(f"{added} students added ({count} in all); homework {assignment.id} published")


if __name__ == "__main__":
    asyncio.run(main(int(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_STUDENTS))
