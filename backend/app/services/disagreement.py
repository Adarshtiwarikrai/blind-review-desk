"""Per-item disagreement, consensus and routing (docs/SPEC.md section 3.5.2).

Pure functions over plain values: no database, no clock. The submit service calls
:func:`evaluate` once an item has all the reviews it needs.

Everything is computed with exact fractions and rounded once at the end, so the routing decision
does not depend on floating-point noise (a disagreement that is exactly on the threshold stays
on it).
"""

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from fractions import Fraction
from itertools import combinations
from typing import Literal

Routing = Literal["resolved", "needs_adjudication"]

_FOUR_DECIMALS = Decimal("0.0001")


@dataclass(frozen=True, slots=True)
class CriterionRatings:
    """Every reviewer's value for one criterion of one item."""

    criterion_id: int
    kind: str
    scale_min: int
    scale_max: int
    weight: Decimal
    values: Sequence[int]


@dataclass(frozen=True, slots=True)
class Outcome:
    # Weighted mean of the per-criterion disagreements, rounded to 4 decimals, within 0..1.
    disagreement: Decimal
    status: Routing
    # The consensus candidate per criterion; ``None`` where a nominal criterion has no strict
    # majority. A resolved item has a value for every criterion.
    consensus: dict[int, int | None]


def criterion_disagreement(
    kind: str, values: Sequence[int], *, scale_min: int, scale_max: int
) -> Fraction:
    """Mean distance over the unordered pairs of ratings, within 0..1.

    Ordinal: squared difference as a fraction of the scale width. Nominal: 1 when the two values
    differ. A single rating has no pair and disagrees with nobody.
    """
    pairs = list(combinations(values, 2))
    if not pairs:
        return Fraction(0)
    if kind == "nominal":
        return Fraction(sum(1 for a, b in pairs if a != b), len(pairs))
    width = scale_max - scale_min
    return sum((Fraction(a - b, width) ** 2 for a, b in pairs), Fraction(0)) / len(pairs)


def consensus_value(kind: str, values: Sequence[int]) -> int | None:
    """Ordinal: the lower median. Nominal: the value more than half the reviewers chose."""
    if not values:
        return None
    if kind == "nominal":
        value, count = Counter(values).most_common(1)[0]
        return value if 2 * count > len(values) else None
    return sorted(values)[(len(values) - 1) // 2]


def evaluate(ratings: Sequence[CriterionRatings], *, threshold: Decimal) -> Outcome:
    """Disagreement of a fully reviewed item and where it goes next.

    The item needs adjudication when the rounded disagreement exceeds ``threshold`` or when any
    nominal criterion has no strict majority, whatever the threshold.
    """
    total_weight = sum((Fraction(rating.weight) for rating in ratings), Fraction(0))
    if total_weight <= 0:
        raise ValueError("an item cannot be evaluated without weighted criteria")

    weighted = sum(
        (
            Fraction(rating.weight)
            * criterion_disagreement(
                rating.kind,
                rating.values,
                scale_min=rating.scale_min,
                scale_max=rating.scale_max,
            )
            for rating in ratings
        ),
        Fraction(0),
    )
    mean = weighted / total_weight
    disagreement = (Decimal(mean.numerator) / Decimal(mean.denominator)).quantize(
        _FOUR_DECIMALS, rounding=ROUND_HALF_UP
    )
    consensus = {
        rating.criterion_id: consensus_value(rating.kind, rating.values) for rating in ratings
    }
    contested = disagreement > threshold or any(value is None for value in consensus.values())
    return Outcome(
        disagreement=disagreement,
        status="needs_adjudication" if contested else "resolved",
        consensus=consensus,
    )
