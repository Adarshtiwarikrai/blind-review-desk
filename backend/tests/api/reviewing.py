"""Helpers shared by the review-loop tests: a published project with a rubric, and the calls a
reviewer makes."""

from typing import Any

from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Assignment, Criterion, Item, Project
from tests.conftest import add_criterion

API = "/api/v1"


def add_rubric(db: Session, project: Project) -> list[Criterion]:
    """Two ordinal criteria (1..5) and a nominal one (0..2) that requires a rationale."""
    return [
        add_criterion(db, project, position=1, key="accuracy"),
        add_criterion(db, project, position=2, key="fluency", weight=2),
        add_criterion(
            db,
            project,
            position=3,
            key="verdict",
            kind="nominal",
            scale_min=0,
            scale_max=2,
            labels=[
                {"value": 0, "label": "Publish"},
                {"value": 1, "label": "Edit"},
                {"value": 2, "label": "Reject"},
            ],
            rationale_required=True,
        ),
    ]


def claim(client: TestClient, project: Project) -> Response:
    return client.post(f"{API}/projects/{project.id}/assignments/claim")


def claimed(client: TestClient, project: Project) -> dict[str, Any]:
    """Claim and return the assignment; fails the test when nothing was handed out."""
    response = claim(client, project)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def assignment_url(assignment_id: int, action: str = "") -> str:
    return f"{API}/assignments/{assignment_id}" + (f"/{action}" if action else "")


def scores_for(assignment: dict[str, Any], **values: int) -> dict[str, Any]:
    """A complete, valid set of scores for the assignment's rubric; ``values`` by criterion key
    override the default (the bottom of each scale)."""
    return {
        str(criterion["id"]): {
            "value": values.get(criterion["key"], criterion["scale_min"]),
            "rationale": "Because." if criterion["rationale_required"] else "",
        }
        for criterion in assignment["criteria"]
    }


def assignment_row(db: Session, assignment_id: int) -> Assignment:
    """The assignment as the database has it now (the queue updates rows with plain SQL)."""
    return db.execute(
        select(Assignment)
        .where(Assignment.id == assignment_id)
        .execution_options(populate_existing=True)
    ).scalar_one()


def item_row(db: Session, item_id: int) -> Item:
    return db.execute(
        select(Item).where(Item.id == item_id).execution_options(populate_existing=True)
    ).scalar_one()
