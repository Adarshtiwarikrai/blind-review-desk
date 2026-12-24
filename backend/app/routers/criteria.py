from fastapi import APIRouter

from app.deps import AnyMember, DbSession, Owner, PathId
from app.errors import error_responses
from app.models import Criterion
from app.schemas.base import ItemList
from app.schemas.criteria import CriteriaReplace, CriterionOut, CriterionUpdate
from app.services import criteria as criteria_service

router = APIRouter(prefix="/projects/{pid}/criteria", tags=["criteria"])


def _to_out(criterion: Criterion) -> CriterionOut:
    return CriterionOut.model_validate(
        {
            "id": criterion.id,
            "position": criterion.position,
            "key": criterion.key,
            "title": criterion.title,
            "description": criterion.description,
            "kind": criterion.kind,
            "scale_min": criterion.scale_min,
            "scale_max": criterion.scale_max,
            "labels": criterion.labels,
            "weight": float(criterion.weight),
            "rationale_required": criterion.rationale_required,
        }
    )


@router.get(
    "",
    response_model=ItemList[CriterionOut],
    summary="The rubric, in order",
    responses=error_responses(401, 404, 422),
)
def list_criteria(access: AnyMember, db: DbSession) -> ItemList[CriterionOut]:
    criteria = criteria_service.list_criteria(db, project_id=access.project.id)
    return ItemList(items=[_to_out(criterion) for criterion in criteria])


@router.put(
    "",
    response_model=ItemList[CriterionOut],
    summary="Replace the full ordered rubric (draft projects only)",
    responses=error_responses(400, 401, 403, 404, 409, 422),
)
def replace_criteria(body: CriteriaReplace, access: Owner, db: DbSession) -> ItemList[CriterionOut]:
    criteria = criteria_service.replace_criteria(
        db, project_id=access.project.id, criteria=body.criteria
    )
    return ItemList(items=[_to_out(criterion) for criterion in criteria])


@router.patch(
    "/{cid}",
    response_model=CriterionOut,
    summary="Edit a criterion's title or description (allowed after publishing)",
    responses=error_responses(400, 401, 403, 404, 409, 422),
)
def update_criterion(
    cid: PathId, body: CriterionUpdate, access: Owner, db: DbSession
) -> CriterionOut:
    return _to_out(
        criteria_service.update_criterion(
            db, project_id=access.project.id, criterion_id=cid, data=body
        )
    )
