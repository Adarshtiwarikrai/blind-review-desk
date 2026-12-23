"""The rubric: ordinal and nominal criteria (docs/SPEC.md section 3.3).

Cross-field rules are checked in field validators rather than one model validator, so each
problem is reported against the field the user has to change.
"""

from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import (
    BaseModel,
    Field,
    StringConstraints,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic_core import PydanticCustomError

from app.schemas.base import RequestModel, no_nul_text

CriterionKind = Literal["ordinal", "nominal"]

MAX_CRITERIA = 50
MAX_SCALE_WIDTH = 9

CriterionKey = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{1,30}$")]
Title = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00]*$"),
]
Description = Annotated[str, no_nul_text(max_length=2000)]
# A label is the caption beside one point of the scale, not a description (SPEC 3.4.1).
LabelText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=80, pattern=r"^[^\x00]*$"),
]
ScalePoint = Annotated[int, Field(ge=-32768, le=32767)]
# Stored as numeric(5,2).
Weight = Annotated[Decimal, Field(gt=0, le=Decimal("999.99"), decimal_places=2)]


class Label(RequestModel):
    value: int
    label: LabelText


class CriterionIn(RequestModel):
    key: CriterionKey
    title: Title
    description: Description = ""
    kind: CriterionKind
    scale_min: ScalePoint
    scale_max: ScalePoint
    labels: list[Label] = Field(default_factory=list, max_length=MAX_SCALE_WIDTH + 1)
    weight: Weight = Decimal("1")
    rationale_required: bool = False

    @field_validator("scale_min")
    @classmethod
    def _nominal_starts_at_zero(cls, scale_min: int, info: ValidationInfo) -> int:
        if info.data.get("kind") == "nominal" and scale_min != 0:
            raise PydanticCustomError("nominal_scale_min", "must be 0 for a nominal criterion")
        return scale_min

    @field_validator("scale_max")
    @classmethod
    def _scale_is_ordered_and_narrow(cls, scale_max: int, info: ValidationInfo) -> int:
        scale_min = info.data.get("scale_min")
        if scale_min is None:  # scale_min was itself invalid and is already reported
            return scale_max
        if scale_max <= scale_min:
            raise PydanticCustomError("scale_order", "must be greater than scale_min")
        if scale_max - scale_min > MAX_SCALE_WIDTH:
            raise PydanticCustomError(
                "scale_width", f"must be at most scale_min + {MAX_SCALE_WIDTH}"
            )
        return scale_max

    @field_validator("labels")
    @classmethod
    def _labels_fit_the_scale(cls, labels: list[Label], info: ValidationInfo) -> list[Label]:
        kind = info.data.get("kind")
        scale_min, scale_max = info.data.get("scale_min"), info.data.get("scale_max")
        if kind is None or scale_min is None or scale_max is None:
            return labels
        values = [label.value for label in labels]
        if len(set(values)) != len(values):
            raise PydanticCustomError("label_duplicate", "has more than one label for a value")
        if any(not scale_min <= value <= scale_max for value in values):
            raise PydanticCustomError(
                "label_out_of_scale", "has a label for a value outside the scale"
            )
        if kind == "nominal" and len(values) != scale_max - scale_min + 1:
            raise PydanticCustomError(
                "label_missing", "must have exactly one label per value for a nominal criterion"
            )
        return sorted(labels, key=lambda label: label.value)


class CriteriaReplace(RequestModel):
    criteria: list[CriterionIn] = Field(max_length=MAX_CRITERIA)


class CriterionUpdate(RequestModel):
    """Only wording may change once reviews exist; everything else would invalidate scores."""

    title: Title | None = None
    description: Description | None = None

    @model_validator(mode="after")
    def _at_least_one_field(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("send at least one field to change")
        return self


class LabelOut(BaseModel):
    value: int
    label: str


class CriterionOut(BaseModel):
    id: int
    position: int
    key: str
    title: str
    description: str
    kind: CriterionKind
    scale_min: int
    scale_max: int
    labels: list[LabelOut]
    weight: float
    rationale_required: bool
