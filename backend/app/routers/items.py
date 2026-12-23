from typing import Annotated

from fastapi import APIRouter, Depends, Query

from app.deps import DbSession, OwnerOrAdjudicator, PathId
from app.errors import error_responses
from app.pagination import Page, PageParams, page_params
from app.repos.items import ItemRow
from app.schemas.base import SafeText
from app.schemas.items import ItemDetail, ItemStatus, ItemSummary
from app.services import items as items_service
from app.services.items import ItemView

router = APIRouter(prefix="/projects/{pid}/items", tags=["items"])


def _disagreement(row: ItemRow) -> float | None:
    return None if row.disagreement is None else float(row.disagreement)


def _to_summary(row: ItemRow) -> ItemSummary:
    return ItemSummary.model_validate(
        {
            "id": row.id,
            "external_id": row.external_id,
            "model_label": row.model_label,
            "status": row.status,
            "priority": row.priority,
            "reviews_needed": row.reviews_needed,
            "submitted_count": row.submitted_count,
            "disagreement": _disagreement(row),
            "prompt_preview": row.prompt_preview,
            "created_at": row.created_at,
        }
    )


def _to_detail(view: ItemView) -> ItemDetail:
    item = view.item
    return ItemDetail.model_validate(
        {
            "id": item.id,
            "external_id": item.external_id,
            "prompt": item.prompt,
            "response": item.response,
            "model_label": item.model_label,
            "metadata": item.metadata_,
            "status": item.status,
            "priority": item.priority,
            "reviews_needed": item.reviews_needed,
            "submitted_count": item.submitted_count,
            "disagreement": None if item.disagreement is None else float(item.disagreement),
            "created_at": item.created_at,
            "reviews": [
                {
                    "assignment_id": review.assignment.id,
                    "reviewer": {
                        "id": review.reviewer.id,
                        "display_name": review.reviewer.display_name,
                    },
                    "submitted_at": review.assignment.submitted_at,
                    "duration_seconds": review.assignment.duration_seconds,
                    "comment": review.assignment.comment,
                    "scores": [
                        {
                            "criterion_id": score.criterion_id,
                            "value": score.value,
                            "rationale": score.rationale,
                        }
                        for score in review.scores
                    ],
                }
                for review in view.reviews
            ],
            "final_scores": [
                {
                    "criterion_id": final.criterion_id,
                    "value": final.value,
                    "source": final.source,
                    "adjudicator_id": final.adjudicator_id,
                    "note": final.note,
                    "decided_at": final.decided_at,
                }
                for final in view.final_scores
            ],
        }
    )


@router.get(
    "",
    response_model=Page[ItemSummary],
    summary="Items of the project, filterable by status, model label and external id prefix",
    responses=error_responses(400, 401, 403, 404, 422),
)
def list_items(
    access: OwnerOrAdjudicator,
    db: DbSession,
    page: Annotated[PageParams, Depends(page_params)],
    status: ItemStatus | None = None,
    model_label: Annotated[SafeText | None, Query(min_length=1, max_length=60)] = None,
    q: Annotated[SafeText | None, Query(max_length=120)] = None,
) -> Page[ItemSummary]:
    return items_service.list_items(
        db,
        project_id=access.project.id,
        status=status,
        model_label=model_label,
        external_id_prefix=q,
        page=page,
    ).to_page(_to_summary)


@router.get(
    "/{iid}",
    response_model=ItemDetail,
    summary="One item with its submitted reviews and final scores",
    responses=error_responses(401, 403, 404, 422),
)
def get_item(iid: PathId, access: OwnerOrAdjudicator, db: DbSession) -> ItemDetail:
    return _to_detail(items_service.get_item(db, project_id=access.project.id, item_id=iid))
