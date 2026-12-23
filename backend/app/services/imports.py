"""JSONL import with a line-numbered validation report (docs/SPEC.md section 3.4)."""

import json
from dataclasses import dataclass, field
from pathlib import PurePath
from typing import Any

from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.errors import ApiError, ErrorDetail
from app.models import ImportBatch, User
from app.pagination import PageParams, Slice, cut_page, decode_id_cursor, encode_cursor
from app.repos import audit as audit_repo
from app.repos import imports as imports_repo
from app.repos import items as items_repo
from app.repos import projects as projects_repo
from app.schemas.imports import ImportLine

MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_LINES = 5000
MAX_ERRORS_LISTED = 100
MAX_FILENAME_LENGTH = 255

type Batch = tuple[ImportBatch, User]


# The ``field`` of an error about a line as a whole (not JSON, not an object). The empty path
# addresses the whole value, as elsewhere in the error envelope; no field name is reserved.
WHOLE_LINE = ""


@dataclass(frozen=True, slots=True)
class LineError:
    line: int
    field: str
    issue: str


@dataclass(frozen=True, slots=True)
class Report:
    batch_id: int | None
    total_lines: int
    accepted: int
    rejected: int
    # At most MAX_ERRORS_LISTED entries; ``rejected`` is always the true count of bad lines.
    errors: list[LineError]


class ImportRejectedError(Exception):
    """A strict import found at least one bad line; nothing was stored."""

    def __init__(self, report: Report) -> None:
        super().__init__("import rejected")
        self.report = report


@dataclass(slots=True)
class _Parsed:
    rows: dict[int, ImportLine] = field(default_factory=dict)
    errors: dict[int, list[LineError]] = field(default_factory=dict)

    def reject(self, line: int, field_name: str, issue: str) -> None:
        self.rows.pop(line, None)
        self.errors.setdefault(line, []).append(LineError(line, field_name, issue))


def _too_large(code: str, message: str) -> ApiError:
    """413 that names the limit that was exceeded: the remedy differs, so the code does too."""
    return ApiError(413, code, f"{message} Split it into smaller files.")


def _refuse_constant(name: str) -> Any:
    # json.loads accepts NaN and Infinity by default; they are not JSON and jsonb rejects them.
    raise ValueError(f"{name} is not valid JSON")


def _numbered_lines(data: bytes) -> list[tuple[int, str]]:
    """Decode the file and return its non-blank lines with their 1-based line numbers."""
    if len(data) > MAX_FILE_BYTES:
        raise _too_large("file_too_large", "The file is larger than 5 MB.")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ApiError(400, "invalid_encoding", "The file is not valid UTF-8.") from exc

    # Split on "\n" only: str.splitlines would also break on separators such as U+2028, which
    # may legally appear unescaped inside a JSON string.
    lines = [
        (number, line) for number, line in enumerate(text.split("\n"), start=1) if line.strip()
    ]
    if len(lines) > MAX_LINES:
        raise _too_large("too_many_lines", f"The file has more than {MAX_LINES} lines.")
    if not lines:
        raise ApiError.validation([ErrorDetail(field="file", issue="the file has no lines")])
    return lines


def _parse(lines: list[tuple[int, str]]) -> _Parsed:
    parsed = _Parsed()
    first_seen: dict[str, int] = {}
    for number, line in lines:
        try:
            value = json.loads(line, parse_constant=_refuse_constant)
        except ValueError:
            parsed.reject(number, WHOLE_LINE, "is not valid JSON")
            continue
        if not isinstance(value, dict):
            parsed.reject(number, WHOLE_LINE, "must be a JSON object")
            continue
        try:
            row = ImportLine.model_validate(value)
        except ValidationError as exc:
            for error in exc.errors():
                location = ".".join(str(part) for part in error["loc"])
                parsed.reject(number, location or WHOLE_LINE, error["msg"])
            continue
        if row.external_id in first_seen:
            parsed.reject(number, "external_id", f"duplicate of line {first_seen[row.external_id]}")
            continue
        first_seen[row.external_id] = number
        parsed.rows[number] = row
    return parsed


def _safe_filename(filename: str | None) -> str:
    """The client-supplied name, reduced to a printable base name. It is only ever displayed."""
    name = PurePath((filename or "").replace("\\", "/")).name
    name = "".join(character for character in name if character.isprintable()).strip()
    return name[:MAX_FILENAME_LENGTH] or "upload.jsonl"


def import_items(
    db: Session,
    *,
    project_id: int,
    uploader_id: int,
    filename: str | None,
    data: bytes,
    mode: str,
) -> Report:
    """Validate a JSONL file and store its items.

    ``strict`` stores nothing unless every line is valid; ``skip_invalid`` stores the valid
    lines. Either way the report lists the bad lines by number.
    """
    lines = _numbered_lines(data)
    parsed = _parse(lines)

    # Shared lock: the project's status and reviews_per_item cannot change under the import,
    # while other imports and reviews proceed.
    project = projects_repo.lock(db, project_id, shared=True)
    if project.status == "archived":
        db.rollback()
        raise ApiError.conflict("project_archived", "An archived project accepts no imports.")

    taken = items_repo.existing_external_ids(
        db, project_id=project_id, external_ids=[row.external_id for row in parsed.rows.values()]
    )
    for number, row in list(parsed.rows.items()):
        if row.external_id in taken:
            parsed.reject(number, "external_id", "already exists in this project")

    errors = [error for number in sorted(parsed.errors) for error in parsed.errors[number]]
    report = Report(
        batch_id=None,
        total_lines=len(lines),
        accepted=len(parsed.rows),
        rejected=len(parsed.errors),
        errors=errors[:MAX_ERRORS_LISTED],
    )
    if mode == "strict" and report.rejected:
        db.rollback()
        raise ImportRejectedError(
            Report(None, report.total_lines, 0, report.rejected, report.errors)
        )

    batch = imports_repo.add_batch(
        db,
        ImportBatch(
            project_id=project_id,
            uploaded_by=uploader_id,
            filename=_safe_filename(filename),
            total_lines=report.total_lines,
            accepted=report.accepted,
            rejected=report.rejected,
        ),
    )
    try:
        items_repo.bulk_insert(
            db,
            [
                {
                    "project_id": project_id,
                    "batch_id": batch.id,
                    "external_id": row.external_id,
                    "prompt": row.prompt,
                    "response": row.response,
                    "model_label": row.model_label,
                    "metadata_": row.metadata,
                    "priority": row.priority,
                    "reviews_needed": project.reviews_per_item,
                }
                for _, row in sorted(parsed.rows.items())
            ],
        )
    except IntegrityError as exc:
        # Another import stored one of these external ids between our check and our insert.
        db.rollback()
        raise ApiError.conflict(
            "import_conflict", "Another import changed this project at the same time. Try again."
        ) from exc
    audit_repo.record(
        db,
        project_id=project_id,
        actor_id=uploader_id,
        action="import.created",
        entity="import_batch",
        entity_id=batch.id,
        data={
            "filename": batch.filename,
            "mode": mode,
            "accepted": report.accepted,
            "rejected": report.rejected,
        },
    )
    db.commit()
    return Report(batch.id, report.total_lines, report.accepted, report.rejected, report.errors)


def list_imports(db: Session, *, project_id: int, page: PageParams) -> Slice[Batch]:
    rows = imports_repo.list_page(
        db, project_id=project_id, before_id=decode_id_cursor(page.cursor), limit=page.limit + 1
    )
    return cut_page(rows, page.limit, lambda row: encode_cursor(row[0].id))
