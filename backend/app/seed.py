"""Deterministic demo data (docs/SPEC.md section 6, Milestones 1 and 2).

python -m app.seed              seed an empty database (refuses a non-empty one)
python -m app.seed --reset      delete all data, then seed
python -m app.seed --if-empty   seed only when there are no users (used on container start)
python -m app.seed --reviews N  how many simulated reviews to submit (default 1500, 0 for none)

Creates 1 admin, 2 owners, 6 reviewers and 1 adjudicator, a draft project and an active project
with a 4-criterion rubric and 600 items across 3 model labels, each needing 3 reviews. Simulated
reviewers then claim and submit 1500 reviews, which finishes 500 items (resolved or sent to
adjudication) and leaves 100 untouched for the demo.

Everything goes through the same service functions the API uses, so the seed cannot create a
state the API would refuse. All randomness comes from ``random.Random(42)``: two runs produce
identical rows, apart from the timestamps of the reviews, which are spread over the 14 days
before the seed runs so the throughput chart has something to show.
"""

import argparse
import json
import logging
import random
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_sessionmaker
from app.models import Base, Criterion, Item, Project, User
from app.schemas.assignments import SubmitIn, SubmitScoreIn
from app.schemas.criteria import CriterionIn
from app.schemas.projects import ProjectCreate
from app.schemas.users import UserCreate
from app.services import assignments as assignments_service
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
    # Three reviews per item: 1500 reviews fit in 600 items, and a nominal criterion can split
    # three ways.
    reviews_per_item=3,
)

REVIEWS = 1500
HISTORY = timedelta(days=14)


@dataclass(frozen=True, slots=True)
class Persona:
    """How one simulated reviewer departs from the "true" quality of a summary."""

    bias: float  # added to every ordinal score: lenient above 0, strict below
    noise: float  # standard deviation of the error on an ordinal score
    confusion: float  # chance of choosing a neighbouring verdict instead of the fitting one


# In the order of REVIEWERS. The last one is the deliberately noisy reviewer: the agreement
# analytics of Milestone 3 must single her out.
PERSONAS = (
    Persona(bias=0.0, noise=0.45, confusion=0.25),
    Persona(bias=0.4, noise=0.50, confusion=0.25),
    Persona(bias=-0.4, noise=0.50, confusion=0.25),
    Persona(bias=0.1, noise=0.60, confusion=0.30),
    Persona(bias=-0.1, noise=0.40, confusion=0.25),
    Persona(bias=0.0, noise=1.70, confusion=0.60),
)
# What a model adds to the true quality of its summaries, so the model comparison of
# Milestone 3 has a real difference to find.
MODEL_QUALITY = {"atlas-2": 0.3, "birch-large": 0.0, "cedar-mini": -0.4}
FABRICATED_CLAIM = "Experts unanimously praised the decision."
_VERDICT_RATIONALES = (
    ("Accurate and complete.", "Nothing to change.", "Says what the article says."),
    ("Leaves out a main point.", "Usable after a light edit.", "The key figure is missing."),
    ("Adds a claim the article does not make.", "Too much is wrong.", "Misleading as written."),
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
        body += f" {FABRICATED_CLAIM}"
    return f"{_OPENERS[model_label]} {body}"


def build_items() -> bytes:
    """The 600 demo items as a JSONL file: 200 articles, each summarised by 3 models.

    A reviewer sees an item's external id and its database id, and the queue hands items out
    in id order. In a blind project none of that may give the model away, so the lines of the
    file are shuffled (database ids follow the order of the file; written model by model,
    ``id % 3`` was the model and the queue served the three models in strict rotation) and the
    external ids are opaque (``summary-0417``) and shuffled independently of that.
    """
    rng = random.Random(SEED)
    rows: list[dict[str, object]] = []
    for number in range(1, ARTICLES + 1):
        article = _article(rng, number)
        for model_label in MODEL_LABELS:
            rows.append(
                {
                    "prompt": f"Summarise this article in two sentences.\n\n{article.text}",
                    "response": _summary(rng, article, model_label),
                    "model_label": model_label,
                    "metadata": {"article": number, "topic": article.topic},
                    "priority": 10 if number <= 20 else 0,
                }
            )
    rng.shuffle(rows)
    codes = list(range(1, len(rows) + 1))
    rng.shuffle(codes)
    return "\n".join(
        json.dumps({"external_id": f"summary-{code:04d}", **row})
        for code, row in zip(codes, rows, strict=True)
    ).encode()


def _clamp(value: float, low: int, high: int) -> int:
    return max(low, min(high, round(value)))


def _true_quality(rng: random.Random, item: Item) -> dict[str, float]:
    """The quality every reviewer of the item is looking at, before their own bias and noise.

    It follows from the summary itself: one that invents a claim is inaccurate, one that drops
    the article's key detail covers less. The verdict is the nominal reading of the same thing.
    """
    model = MODEL_QUALITY[item.model_label]
    fabricated = FABRICATED_CLAIM in item.response
    complete = not fabricated and item.response.count(".") > 1
    accuracy = (1.8 if fabricated else 4.4) + model + rng.gauss(0, 0.3)
    coverage = (4.3 if complete else 2.7) + model + rng.gauss(0, 0.3)
    fluency = 3.7 + 1.5 * model + rng.gauss(0, 0.4)
    overall = (accuracy + coverage) / 2
    return {
        "accuracy": accuracy,
        "coverage": coverage,
        "fluency": fluency,
        "verdict": 0 if overall >= 4.0 else 1 if overall >= 2.9 else 2,
    }


def _simulated_review(
    rng: random.Random, persona: Persona, criteria: list[Criterion], truth: dict[str, float]
) -> SubmitIn:
    scores: dict[str, SubmitScoreIn] = {}
    for criterion in criteria:
        if criterion.kind == "ordinal":
            value = _clamp(
                truth[criterion.key] + persona.bias + rng.gauss(0, persona.noise),
                criterion.scale_min,
                criterion.scale_max,
            )
            rationale = ""
        else:
            # The verdict is ambiguous on purpose: where one category ends and the next begins
            # is a judgement call, and every reviewer makes it a little differently.
            value = int(truth[criterion.key])
            if rng.random() < persona.confusion:
                value = _clamp(
                    value + rng.choice((-1, 1)), criterion.scale_min, criterion.scale_max
                )
            rationale = rng.choice(_VERDICT_RATIONALES[value])
        scores[str(criterion.id)] = SubmitScoreIn(value=value, rationale=rationale)
    return SubmitIn(scores=scores)


def simulate_reviews(
    db: Session, *, project: Project, reviewers: list[User], reviews: int, now: datetime
) -> int:
    """Let the reviewers claim and submit ``reviews`` reviews; how many were submitted.

    Round after round, in a shuffled order, each reviewer claims the next item and submits a
    review of it, through the service functions behind ``/claim`` and ``/submit``. The clock
    runs from 14 days before ``now`` up to ``now``.
    """
    rng = random.Random(SEED + 1)
    personas = dict(zip((user.id for user in reviewers), PERSONAS, strict=True))
    truths: dict[int, dict[str, float]] = {}
    started = now - HISTORY
    step = HISTORY / max(reviews, 1)
    order = list(reviewers)
    done = 0
    while done < reviews:
        rng.shuffle(order)
        for reviewer in order[: reviews - done]:
            claimed_at = started + done * step
            view = assignments_service.claim(
                db, project=project, reviewer_id=reviewer.id, now=claimed_at
            )
            if view is None:
                return done
            truth = truths.setdefault(view.item.id, _true_quality(rng, view.item))
            assignments_service.submit(
                db,
                assignment_id=view.assignment.id,
                reviewer_id=reviewer.id,
                review=_simulated_review(rng, personas[reviewer.id], view.criteria, truth),
                now=claimed_at + timedelta(seconds=rng.randint(45, 240)),
            )
            done += 1
    return done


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


def seed(db: Session, *, now: datetime, reviews: int = REVIEWS) -> None:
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
    submitted = simulate_reviews(db, project=active, reviewers=reviewers, reviews=reviews, now=now)
    logger.info(
        "seeded %d users, 2 projects, %d items and %d reviews;"
        " every demo account uses SEED_PASSWORD",
        3 + len(REVIEWERS) + 1,
        report.accepted,
        submitted,
    )


def _review_count(value: str) -> int:
    count = int(value)
    if count < 0:
        raise argparse.ArgumentTypeError("must not be negative")
    return count


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.seed", description="Seed demo data.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--reset", action="store_true", help="delete existing data, then seed")
    mode.add_argument("--if-empty", action="store_true", help="seed only when no users exist")
    parser.add_argument(
        "--reviews",
        type=_review_count,
        default=REVIEWS,
        help=f"simulated reviews to submit (default {REVIEWS}; 0 leaves every item open)",
    )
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
        seed(db, now=datetime.now(UTC), reviews=args.reviews)
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
