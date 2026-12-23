"""JSONL import: the line schema and the validation report (docs/SPEC.md section 3.4)."""

import json
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, field_validator
from pydantic_core import PydanticCustomError

from app.errors import ErrorBody

ImportMode = Literal["strict", "skip_invalid"]

MAX_METADATA_BYTES = 2048

_NO_NUL = r"^[^\x00]*$"


class ImportLine(BaseModel):
    """One line of the file. Strict types: a number is not silently turned into a string."""

    model_config = ConfigDict(extra="forbid")

    external_id: Annotated[StrictStr, Field(min_length=1, max_length=120, pattern=_NO_NUL)]
    prompt: Annotated[StrictStr, Field(min_length=1, max_length=20000, pattern=_NO_NUL)]
    response: Annotated[StrictStr, Field(min_length=1, max_length=20000, pattern=_NO_NUL)]
    model_label: Annotated[StrictStr, Field(min_length=1, max_length=60, pattern=_NO_NUL)]
    metadata: dict[str, Any] = Field(default_factory=dict)
    priority: Annotated[StrictInt, Field(ge=-100, le=100)] = 0

    @field_validator("metadata")
    @classmethod
    def _metadata_is_small_and_storable(cls, metadata: dict[str, Any]) -> dict[str, Any]:
        serialised = json.dumps(metadata, separators=(",", ":"))
        if len(serialised.encode()) > MAX_METADATA_BYTES:
            raise PydanticCustomError(
                "metadata_too_large", f"must be at most {MAX_METADATA_BYTES} bytes as JSON"
            )
        if "\\u0000" in serialised:
            raise PydanticCustomError("metadata_nul", "must not contain NUL characters")
        return metadata


class ImportLineError(BaseModel):
    line: int
    field: str
    issue: str


class ImportReport(BaseModel):
    # Null when nothing was stored (a strict import with at least one bad line).
    batch_id: int | None
    total_lines: int
    accepted: int
    rejected: int
    errors: list[ImportLineError]


class ImportRejected(ImportReport):
    """Body of the 422 answer of a strict import: the report, plus the usual error envelope so
    generic clients can treat it like any other error."""

    error: ErrorBody


class Uploader(BaseModel):
    id: int
    display_name: str


class ImportBatchOut(BaseModel):
    id: int
    filename: str
    total_lines: int
    accepted: int
    rejected: int
    uploaded_by: Uploader
    created_at: datetime
