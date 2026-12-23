from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel

ItemStatus = Literal["open", "needs_adjudication", "resolved"]


class ItemSummary(BaseModel):
    """A row of the items table. The full prompt and response are on the detail endpoint."""

    id: int
    external_id: str
    model_label: str
    status: ItemStatus
    priority: int
    reviews_needed: int
    submitted_count: int
    disagreement: float | None
    prompt_preview: str
    created_at: datetime


class Reviewer(BaseModel):
    id: int
    display_name: str


class ScoreOut(BaseModel):
    criterion_id: int
    value: int
    rationale: str


class ReviewOut(BaseModel):
    assignment_id: int
    reviewer: Reviewer
    submitted_at: datetime
    duration_seconds: int | None
    comment: str
    scores: list[ScoreOut]


class FinalScoreOut(BaseModel):
    criterion_id: int
    value: int
    source: Literal["consensus", "adjudicated"]
    adjudicator_id: int | None
    note: str
    decided_at: datetime


class ItemDetail(BaseModel):
    id: int
    external_id: str
    prompt: str
    response: str
    model_label: str
    metadata: dict[str, Any]
    status: ItemStatus
    priority: int
    reviews_needed: int
    submitted_count: int
    disagreement: float | None
    created_at: datetime
    reviews: list[ReviewOut]
    final_scores: list[FinalScoreOut]
