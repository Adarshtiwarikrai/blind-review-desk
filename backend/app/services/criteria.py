"""The rubric of a project. It can be rebuilt freely in draft and is frozen by publishing."""

from collections import Counter

from sqlalchemy.orm import Session

from app.errors import ApiError, ErrorDetail
from app.models import Criterion
from app.repos import criteria as criteria_repo
from app.repos import projects as projects_repo
from app.schemas.criteria import CriterionIn, CriterionUpdate


def list_criteria(db: Session, *, project_id: int) -> list[Criterion]:
    return criteria_repo.list_ordered(db, project_id)


def _reject_duplicate_keys(criteria: list[CriterionIn]) -> None:
    seen = Counter(criterion.key for criterion in criteria)
    details = [
        ErrorDetail(field=f"criteria.{index}.key", issue="duplicate key")
        for index, criterion in enumerate(criteria)
        if seen[criterion.key] > 1
    ]
    if details:
        raise ApiError.validation(details)


def replace_criteria(
    db: Session, *, project_id: int, criteria: list[CriterionIn]
) -> list[Criterion]:
    """Replace the whole ordered rubric; positions are 1..n in the order given.

    The project row is locked first. Publishing takes the same lock, so a rubric cannot be
    swapped in the instant after it was frozen.
    """
    _reject_duplicate_keys(criteria)

    project = projects_repo.lock(db, project_id)
    if project.status != "draft":
        db.rollback()
        raise ApiError.conflict(
            "rubric_frozen", "The rubric is frozen once the project is published."
        )

    rows = [
        {
            "position": position,
            "key": criterion.key,
            "title": criterion.title,
            "description": criterion.description,
            "kind": criterion.kind,
            "scale_min": criterion.scale_min,
            "scale_max": criterion.scale_max,
            "labels": [label.model_dump() for label in criterion.labels],
            "weight": criterion.weight,
            "rationale_required": criterion.rationale_required,
        }
        for position, criterion in enumerate(criteria, start=1)
    ]
    criteria_repo.replace_all(db, project_id, rows)
    db.commit()
    return criteria_repo.list_ordered(db, project_id)


def update_criterion(
    db: Session, *, project_id: int, criterion_id: int, data: CriterionUpdate
) -> Criterion:
    # Shared: the project must stay as it is while the wording changes, nothing more.
    project = projects_repo.lock(db, project_id, shared=True)
    criterion = criteria_repo.get(db, project_id=project_id, criterion_id=criterion_id)
    if criterion is None:
        db.rollback()
        raise ApiError.not_found()
    if project.status == "archived":
        db.rollback()
        raise ApiError.conflict(
            "project_archived", "This project is archived and can no longer be changed."
        )
    for field, value in data.model_dump(exclude_unset=True, exclude_none=True).items():
        setattr(criterion, field, value)
    db.commit()
    return criterion
