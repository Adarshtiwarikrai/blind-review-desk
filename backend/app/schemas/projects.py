from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import BaseModel, Field, StringConstraints, model_validator

from app.schemas.base import RequestModel, Role, no_nul_text

ProjectStatus = Literal["draft", "active", "archived"]

ProjectName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=3, max_length=80, pattern=r"^[^\x00]*$"),
]
Description = Annotated[str, no_nul_text(max_length=2000)]
ReviewsPerItem = Annotated[int, Field(ge=1, le=5)]
LeaseMinutes = Annotated[int, Field(ge=5, le=240)]
# Stored as numeric(4,3); more decimals would be rounded silently, so they are rejected.
Threshold = Annotated[Decimal, Field(ge=0, le=1, decimal_places=3)]


class ProjectCreate(RequestModel):
    name: ProjectName
    description: Description = ""
    reviews_per_item: ReviewsPerItem = 2
    lease_minutes: LeaseMinutes = 30
    adjudication_threshold: Threshold = Decimal("0.250")
    blind_model_labels: bool = True


class ProjectUpdate(RequestModel):
    name: ProjectName | None = None
    description: Description | None = None
    reviews_per_item: ReviewsPerItem | None = None
    lease_minutes: LeaseMinutes | None = None
    adjudication_threshold: Threshold | None = None
    blind_model_labels: bool | None = None

    @model_validator(mode="after")
    def _at_least_one_field(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("send at least one field to change")
        return self


class ItemCounts(BaseModel):
    open: int = 0
    needs_adjudication: int = 0
    resolved: int = 0


class ProjectOut(BaseModel):
    id: int
    name: str
    description: str
    status: ProjectStatus
    reviews_per_item: int
    lease_minutes: int
    adjudication_threshold: float
    blind_model_labels: bool
    my_role: Role | None
    item_counts: ItemCounts
    created_at: datetime
