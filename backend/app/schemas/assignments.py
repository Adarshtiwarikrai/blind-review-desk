"""An assignment: one reviewer's claim on one item, with the draft they are working on."""

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel

from app.schemas.criteria import CriterionOut

AssignmentStatus = Literal["claimed", "submitted", "released", "expired"]


class DraftScoreOut(BaseModel):
    value: int | None
    rationale: str


class DraftOut(BaseModel):
    # Keyed by criterion id (as a string: JSON object keys are strings).
    scores: dict[str, DraftScoreOut]
    comment: str


class AssignmentItem(BaseModel):
    id: int
    external_id: str
    prompt: str
    response: str
    # ``None`` in a blind project: the label never leaves the server.
    model_label: str | None
    metadata: dict[str, Any]


class AssignmentOut(BaseModel):
    id: int
    project_id: int
    status: AssignmentStatus
    lease_expires_at: datetime
    claimed_at: datetime
    submitted_at: datetime | None
    item: AssignmentItem
    criteria: list[CriterionOut]
    draft: DraftOut
