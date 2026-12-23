"""Deterministic demo data (docs/SPEC.md section 6, Milestone 1).

python -m app.seed              seed an empty database (refuses a non-empty one)
python -m app.seed --reset      delete all data, then seed
python -m app.seed --if-empty   seed only when there are no users (used on container start)

Creates 1 admin, 2 owners, 6 reviewers and 1 adjudicator, a draft project and an active project
with a 4-criterion rubric and 600 items across 3 model labels. Everything goes through the same
service functions the API uses, so the seed cannot create a state the API would refuse. All
randomness comes from ``random.Random(42)``: two runs produce identical rows.
"""

import argparse
import json
import logging
import random
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_sessionmaker
from app.models import Base, Project, User
from app.schemas.criteria import CriterionIn
from app.schemas.projects import ProjectCreate
from app.schemas.users import UserCreate
from app.services import criteria as criteria_service
from app.services import imports as imports_service
from app.services import members as members_service
from app.services import projects as projects_service
from app.services import users as users_service

logger = logging.getLogger("app.seed")

SEED = 42
ARTICLES = 200
MODEL_LABELS = ("atlas-2", "birch-large", "cedar-mini")

ADMIN = ("admin@kappa.test", "Ada Admin")
OWNERS = (("olivia@kappa.test", "Olivia Owner"), ("omar@kappa.test", "Omar Owner"))
REVIEWERS = (
    ("rita@kappa.test", "Rita Reviewer"),
    ("ravi@kappa.test", "Ravi Reviewer"),
    ("rosa@kappa.test", "Rosa Reviewer"),
    ("ruben@kappa.test", "Ruben Reviewer"),
    ("ren@kappa.test", "Ren Reviewer"),
    ("ria@kappa.test", "Ria Reviewer"),
)
ADJUDICATOR = ("adele@kappa.test", "Adele Adjudicator")

DRAFT_PROJECT = ProjectCreate(
    name="Support reply tone",
    description="Are the assistant replies polite, clear and on brand?",
)
ACTIVE_PROJECT = ProjectCreate(
    name="Summarisation quality",
    description="News summaries from three models, scored for accuracy and coverage.",
)

_ENDPOINT_LABELS = [{"value": 1, "label": "Poor"}, {"value": 5, "label": "Excellent"}]
RUBRIC: tuple[dict[str, object], ...] = (
    {
        "key": "accuracy",
        "title": "Accuracy",
        "description": "Does the summary state only what the article says?",
        "kind": "ordinal",
        "scale_min": 1,
        "scale_max": 5,
        "labels": _ENDPOINT_LABELS,
    },
    {
        "key": "coverage",
        "title": "Coverage",
        "description": "Does it include the main points?",
        "kind": "ordinal",
        "scale_min": 1,
        "scale_max": 5,
        "labels": _ENDPOINT_LABELS,
    },
    {
        "key": "fluency",
        "title": "Fluency",
        "description": "Is it easy to read?",
        "kind": "ordinal",
        "scale_min": 1,
        "scale_max": 5,
        "labels": _ENDPOINT_LABELS,
    },
    {
        "key": "verdict",
        "title": "Overall verdict",
        "description": "Would you publish this summary?",
        "kind": "nominal",
        "scale_min": 0,
        "scale_max": 2,
        "labels": [
            {"value": 0, "label": "Publish as is"},
            {"value": 1, "label": "Needs edits"},
            {"value": 2, "label": "Reject"},
        ],
        "weight": 2,
        "rationale_required": True,
    },
)

# Small vocabulary for synthetic articles. The texts only need to look plausible and differ.
_TOPICS = {
    "transport": ("the city council", "a new tram line", "commuters", "the eastern suburbs"),
    "health": ("the regional hospital", "a vaccination drive", "nurses", "rural clinics"),
    "energy": ("the grid operator", "an offshore wind farm", "households", "the north coast"),
    "education": ("the school board", "a reading programme", "teachers", "primary schools"),
    "science": ("a university team", "a soil sensor network", "farmers", "the river delta"),
    "economy": ("the central bank", "a small-business loan scheme", "shop owners", "the old town"),
    "weather": ("the weather service", "an early flood warning system", "residents", "the valley"),
    "sport": ("the football league", "a youth training fund", "local clubs", "the lower divisions"),
}
_VERBS = ("approved", "announced", "delayed", "expanded", "reviewed", "launched")
_REASONS = (
    "after months of public consultation",
    "despite objections about the cost",
    "following a critical audit",
    "in response to rising demand",
    "ahead of the summer season",
)
_EFFECTS = (
    "Officials expect the first results within {n} months.",
    "The budget was set at {n} million.",
    "About {n} thousand people are affected.",
    "A progress report is due in {n} weeks.",
)
_OPENERS = {
    "atlas-2": "In short:",
    "birch-large": "Summary:",
    "cedar-mini": "TL;DR -",
}


@dataclass(frozen=True, slots=True)
class Article:
    number: int
    topic: str
    text: str
    headline: str
    detail: str


def _article(rng: random.Random, number: int) -> Article:
    topic = rng.choice(sorted(_TOPICS))
    actor, project, group, place = _TOPICS[topic]
    headline = f"{actor.capitalize()} {rng.choice(_VERBS)} {project} for {place}"
    reason = rng.choice(_REASONS)
    detail = rng.choice(_EFFECTS).format(n=rng.randint(2, 48))
    text_ = (
        f"{headline} {reason}. {detail} {group.capitalize()} in {place} had asked for the change "
        f"for years, and several of them spoke at the final hearing. Critics say the plan leaves "
        f"open who pays for maintenance after the first {rng.randint(2, 9)} years."
    )
    return Article(number=number, topic=topic, text=text_, headline=headline, detail=detail)


def _summary(rng: random.Random, article: Article, model_label: str) -> str:
    """A model-flavoured summary: some are complete, some drop the detail, some add a claim."""
    roll = rng.random()
    body = f"{article.headline}."
    if roll < 0.6:
        body += f" {article.detail}"
    elif roll > 0.9:
        body += " Experts unanimously praised the decision."
    return f"{_OPENERS[model_label]} {body}"


def build_items() -> bytes:
    """The 600 demo items as a JSONL file: 200 articles, each summarised by 3 models."""
    rng = random.Random(SEED)
    lines: list[str] = []
    for number in range(1, ARTICLES + 1):
        article = _article(rng, number)
        for model_label in MODEL_LABELS:
            lines.append(
                json.dumps(
                    {
                        "external_id": f"article-{number:03d}-{model_label}",
                        "prompt": f"Summarise this article in two sentences.\n\n{article.text}",
                        "response": _summary(rng, article, model_label),
                        "model_label": model_label,
                        "metadata": {"article": number, "topic": article.topic},
                        "priority": 10 if number <= 20 else 0,
                    }
                )
            )
    return "\n".join(lines).encode()


def is_empty(db: Session) -> bool:
    return db.execute(select(func.count()).select_from(User)).scalar_one() == 0


def wipe(db: Session) -> None:
    """Delete every row and restart the id sequences, so a reseed yields the same ids."""
    tables = ", ".join(table.name for table in Base.metadata.sorted_tables)
    db.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))
    db.commit()


def _user(db: Session, account: tuple[str, str], *, is_admin: bool = False) -> User:
    email, display_name = account
    return users_service.create_user(
        db,
        UserCreate(
            email=email,
            display_name=display_name,
            password=get_settings().seed_password,
            is_admin=is_admin,
        ),
    )


def _add_members(db: Session, project: Project, owner: User, role: str, users: list[User]) -> None:
    for user in users:
        members_service.add_member(
            db, project_id=project.id, email=user.email, role=role, actor_id=owner.id
        )


def seed(db: Session) -> None:
    """Create the demo data in an empty database."""
    _user(db, ADMIN, is_admin=True)
    olivia, omar = (_user(db, account) for account in OWNERS)
    reviewers = [_user(db, account) for account in REVIEWERS]
    adele = _user(db, ADJUDICATOR)

    draft = projects_service.create_project(db, data=DRAFT_PROJECT, user_id=olivia.id).project
    _add_members(db, draft, olivia, "reviewer", reviewers[:1])
    _add_members(db, draft, olivia, "adjudicator", [adele])

    active = projects_service.create_project(db, data=ACTIVE_PROJECT, user_id=olivia.id).project
    _add_members(db, active, olivia, "owner", [omar])
    _add_members(db, active, olivia, "reviewer", reviewers)
    _add_members(db, active, olivia, "adjudicator", [adele])
    criteria_service.replace_criteria(
        db,
        project_id=active.id,
        criteria=[CriterionIn.model_validate(criterion) for criterion in RUBRIC],
    )
    projects_service.publish_project(db, project_id=active.id, actor_id=olivia.id, my_role="owner")
    report = imports_service.import_items(
        db,
        project_id=active.id,
        uploader_id=olivia.id,
        filename="summaries-seed.jsonl",
        data=build_items(),
        mode="strict",
    )
    logger.info(
        "seeded %d users, 2 projects and %d items; every demo account uses SEED_PASSWORD",
        3 + len(REVIEWERS) + 1,
        report.accepted,
    )


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.seed", description="Seed demo data.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--reset", action="store_true", help="delete existing data, then seed")
    mode.add_argument("--if-empty", action="store_true", help="seed only when no users exist")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(levelname)s [%(name)s] %(message)s")
    db = get_sessionmaker()()
    try:
        if args.reset:
            wipe(db)
        elif not is_empty(db):
            if args.if_empty:
                logger.info("the database already has users; nothing to do")
                return 0
            logger.error("the database is not empty; use --reset to replace its data")
            return 1
        seed(db)
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
