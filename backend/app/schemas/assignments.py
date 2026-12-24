"""An assignment: one reviewer's claim on one item, with the draft they are working on."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, StrictInt

from app.schemas.base import RequestModel, no_nul_text, trimmed_text
from app.schemas.criteria import MAX_CRITERIA, CriterionOut

AssignmentStatus = Literal["claimed", "submitted", "released", "expired"]

MAX_RATIONALE_LENGTH = 2000
MAX_COMMENT_LENGTH = 4000

# A draft is stored as typed; a submitted review is trimmed first, then measured and stored
# (docs/SPEC.md section 3.5.2).
Rationale = Annotated[str, no_nul_text(max_length=MAX_RATIONALE_LENGTH)]
Comment = Annotated[str, no_nul_text(max_length=MAX_COMMENT_LENGTH)]
TrimmedRationale = Annotated[str, trimmed_text(max_length=MAX_RATIONALE_LENGTH)]
TrimmedComment = Annotated[str, trimmed_text(max_length=MAX_COMMENT_LENGTH)]


class DraftScoreIn(RequestModel):
    # Strict: "3", 3.0 and true are not scores. ``null`` means "not scored yet".
    value: StrictInt | None = None
    rationale: Rationale = ""


class DraftIn(RequestModel):
    """The whole draft as the reviewer has it now; it replaces the stored one. Partial on
    purpose: any subset of the criteria, values may be ``null``."""

    # Keyed by criterion id. Whether a key names a criterion of this rubric is checked against
    # the project, so every bad key is reported the same way: ``scores.<key>``.
    scores: dict[str, DraftScoreIn] = Field(default_factory=dict, max_length=MAX_CRITERIA)
    comment: Comment = ""


class SubmitScoreIn(RequestModel):
    value: StrictInt
    rationale: TrimmedRationale = ""


class SubmitIn(RequestModel):
    """The finished review: a value for every criterion of the rubric (section 3.5.2)."""

    scores: dict[str, SubmitScoreIn] = Field(max_length=MAX_CRITERIA)
    comment: TrimmedComment = ""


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
    # Whole seconds until the lease ends, by the API's clock at the time of this answer; 0 when
    # it has passed or the assignment is not claimed. A client counts down from this, so that
    # its own clock, which may be minutes off, never decides how much time is left.
    lease_seconds_remaining: int
    claimed_at: datetime
    submitted_at: datetime | None
    item: AssignmentItem
    criteria: list[CriterionOut]
    draft: DraftOut
    # The caller released ("skipped") this item earlier; it came back because nothing else was
    # left for them.
    skipped_before: bool
    # The draft was carried over from the caller's earlier assignment of this item, whose lease
    # had run out.
    draft_recovered: bool


class ReviewedItem(BaseModel):
    id: int
    external_id: str


class ReviewSummary(BaseModel):
    """A row of the caller's review history. ``id`` is the assignment: the full review is read
    with ``GET /assignments/{id}``."""

    id: int
    item: ReviewedItem
    submitted_at: datetime
