from dataclasses import asdict
from typing import Annotated

from fastapi import APIRouter, Depends, UploadFile
from fastapi.responses import JSONResponse

from app.deps import DbSession, Owner
from app.errors import ErrorBody, ErrorDetail, ErrorEnvelope, error_responses
from app.pagination import Page, PageParams, page_params
from app.schemas.imports import ImportBatchOut, ImportMode, ImportRejected, ImportReport
from app.services import imports as imports_service
from app.services.imports import Batch, ImportRejectedError, Report

router = APIRouter(prefix="/projects/{pid}/imports", tags=["imports"])


def _rejection(report: Report) -> JSONResponse:
    """422 for a strict import: the report at the top level, alongside the usual envelope."""
    error = ErrorBody(
        code="validation_failed",
        message=f"{report.rejected} of {report.total_lines} lines are invalid; "
        "nothing was imported.",
        details=[
            ErrorDetail(
                field=f"lines.{error.line}.{error.field}" if error.field else f"lines.{error.line}",
                issue=error.issue,
            )
            for error in report.errors
        ],
    )
    return JSONResponse(
        {**asdict(report), "error": error.model_dump(exclude_none=True)}, status_code=422
    )


@router.post(
    "",
    response_model=ImportReport,
    status_code=201,
    summary="Import items from a JSONL file",
    responses={
        **error_responses(400, 401, 403, 404, 409, 413),
        422: {
            "model": ImportRejected | ErrorEnvelope,
            "description": "Strict mode found invalid lines: the report, plus the error "
            "envelope. Without a report: the upload has no file part or no non-blank line.",
        },
    },
)
def create_import(
    file: UploadFile,
    access: Owner,
    db: DbSession,
    mode: ImportMode = "strict",
) -> ImportReport | JSONResponse:
    # One byte more than the limit is enough to know the file is too large.
    data = file.file.read(imports_service.MAX_FILE_BYTES + 1)
    try:
        report = imports_service.import_items(
            db,
            project_id=access.project.id,
            uploader_id=access.user.id,
            filename=file.filename,
            data=data,
            mode=mode,
        )
    except ImportRejectedError as rejected:
        return _rejection(rejected.report)
    return ImportReport.model_validate(asdict(report))


def _to_out(row: Batch) -> ImportBatchOut:
    batch, uploader = row
    return ImportBatchOut.model_validate(
        {
            "id": batch.id,
            "filename": batch.filename,
            "total_lines": batch.total_lines,
            "accepted": batch.accepted,
            "rejected": batch.rejected,
            "uploaded_by": {"id": uploader.id, "display_name": uploader.display_name},
            "created_at": batch.created_at,
        }
    )


@router.get(
    "",
    response_model=Page[ImportBatchOut],
    summary="Import history, newest first",
    responses=error_responses(400, 401, 403, 404, 422),
)
def list_imports(
    access: Owner, db: DbSession, page: Annotated[PageParams, Depends(page_params)]
) -> Page[ImportBatchOut]:
    return imports_service.list_imports(db, project_id=access.project.id, page=page).to_page(
        _to_out
    )
