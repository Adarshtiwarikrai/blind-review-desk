"""Disagreement, consensus and routing of a fully reviewed item (docs/SPEC.md section 3.5.2)."""

from collections.abc import Sequence
from decimal import Decimal
from fractions import Fraction

import pytest

from app.services.disagreement import (
    CriterionRatings,
    consensus_value,
    criterion_disagreement,
    evaluate,
)

THRESHOLD = Decimal("0.250")


def ordinal(
    values: Sequence[int], *, criterion_id: int = 1, weight: str = "1", low: int = 1, high: int = 5
) -> CriterionRatings:
    return CriterionRatings(criterion_id, "ordinal", low, high, Decimal(weight), values)


def nominal(
    values: Sequence[int], *, criterion_id: int = 2, weight: str = "1", high: int = 2
) -> CriterionRatings:
    return CriterionRatings(criterion_id, "nominal", 0, high, Decimal(weight), values)


class TestCriterionDisagreement:
    @pytest.mark.parametrize("kind", ["ordinal", "nominal"])
    def test_identical_ratings_disagree_by_zero(self, kind: str) -> None:
        assert criterion_disagreement(kind, [3, 3, 3], scale_min=1, scale_max=5) == 0

    def test_ordinal_extremes_on_a_1_to_5_scale_disagree_by_one(self) -> None:
        assert criterion_disagreement("ordinal", [1, 5], scale_min=1, scale_max=5) == 1

    def test_ordinal_is_the_mean_squared_difference_as_a_share_of_the_scale(self) -> None:
        # Pairs (1,2) (1,4) (2,4) on a width of 4: (1/16 + 9/16 + 4/16) / 3.
        assert criterion_disagreement("ordinal", [1, 2, 4], scale_min=1, scale_max=5) == Fraction(
            14, 48
        )

    def test_ordinal_uses_the_width_of_the_scale_not_its_top(self) -> None:
        assert criterion_disagreement("ordinal", [-2, 0], scale_min=-2, scale_max=2) == Fraction(
            1, 4
        )

    def test_nominal_is_the_share_of_pairs_that_differ(self) -> None:
        assert criterion_disagreement("nominal", [0, 0, 1], scale_min=0, scale_max=2) == Fraction(
            2, 3
        )
        assert criterion_disagreement("nominal", [0, 1, 2], scale_min=0, scale_max=2) == 1

    def test_nominal_ignores_how_far_apart_the_values_are(self) -> None:
        near = criterion_disagreement("nominal", [0, 1], scale_min=0, scale_max=9)
        far = criterion_disagreement("nominal", [0, 9], scale_min=0, scale_max=9)
        assert near == far == 1

    @pytest.mark.parametrize("kind", ["ordinal", "nominal"])
    def test_a_single_rating_disagrees_with_nobody(self, kind: str) -> None:
        assert criterion_disagreement(kind, [4], scale_min=0, scale_max=5) == 0


class TestConsensusValue:
    @pytest.mark.parametrize(
        ("values", "expected"),
        [([3], 3), ([2, 4], 2), ([5, 1, 3], 3), ([4, 1, 2, 5], 2), ([5, 5, 1, 1, 3], 3)],
    )
    def test_ordinal_is_the_lower_median(self, values: list[int], expected: int) -> None:
        assert consensus_value("ordinal", values) == expected

    @pytest.mark.parametrize(
        ("values", "expected"),
        [([1], 1), ([2, 2], 2), ([0, 2, 2], 2), ([1, 1, 1, 0, 2], 1)],
    )
    def test_nominal_is_the_strict_majority(self, values: list[int], expected: int) -> None:
        assert consensus_value("nominal", values) == expected

    @pytest.mark.parametrize("values", [[0, 1], [0, 1, 2], [0, 0, 1, 1], [0, 0, 1, 2]])
    def test_nominal_without_a_strict_majority_has_no_consensus(self, values: list[int]) -> None:
        assert consensus_value("nominal", values) is None

    @pytest.mark.parametrize("kind", ["ordinal", "nominal"])
    def test_no_ratings_no_consensus(self, kind: str) -> None:
        assert consensus_value(kind, []) is None


class TestEvaluate:
    def test_identical_ratings_resolve_with_zero_disagreement(self) -> None:
        outcome = evaluate([ordinal([4, 4]), nominal([1, 1])], threshold=THRESHOLD)

        assert outcome.disagreement == Decimal("0.0000")
        assert outcome.status == "resolved"
        assert outcome.consensus == {1: 4, 2: 1}

    def test_ordinal_extremes_give_the_maximum_and_need_adjudication(self) -> None:
        outcome = evaluate([ordinal([1, 5])], threshold=THRESHOLD)

        assert outcome.disagreement == Decimal("1.0000")
        assert outcome.status == "needs_adjudication"

    def test_a_nominal_three_way_split_needs_adjudication_whatever_the_threshold(self) -> None:
        outcome = evaluate([ordinal([3, 3, 3]), nominal([0, 1, 2])], threshold=Decimal("1.000"))

        # The disagreement (0.5) is within the threshold: only the missing majority routes it.
        assert outcome.disagreement == Decimal("0.5000")
        assert outcome.status == "needs_adjudication"
        assert outcome.consensus == {1: 3, 2: None}

    def test_a_single_reviewer_always_resolves(self) -> None:
        outcome = evaluate([ordinal([5]), nominal([2])], threshold=Decimal("0.000"))

        assert outcome.disagreement == Decimal("0.0000")
        assert outcome.status == "resolved"
        assert outcome.consensus == {1: 5, 2: 2}

    def test_criteria_are_averaged_by_weight(self) -> None:
        # d = 1 with weight 1 and d = 0 with weight 3: 1 / 4.
        outcome = evaluate(
            [ordinal([1, 5], weight="1"), ordinal([2, 2], criterion_id=3, weight="3")],
            threshold=THRESHOLD,
        )

        assert outcome.disagreement == Decimal("0.2500")

    def test_a_disagreement_exactly_on_the_threshold_resolves(self) -> None:
        on_threshold = evaluate(
            [ordinal([1, 5], weight="1"), ordinal([2, 2], criterion_id=3, weight="3")],
            threshold=Decimal("0.250"),
        )
        just_under = evaluate(
            [ordinal([1, 5], weight="1"), ordinal([2, 2], criterion_id=3, weight="3")],
            threshold=Decimal("0.249"),
        )

        assert on_threshold.status == "resolved"
        assert just_under.status == "needs_adjudication"

    def test_the_result_is_rounded_half_up_to_four_decimals(self) -> None:
        # Two of the three pairs differ by one step of four: (2/16) / 3 = 0.041666...
        third = evaluate([ordinal([3, 3, 4])], threshold=THRESHOLD)
        # 1/16 diluted by a weight of 999 that agrees: 0.0000625, which rounds up to 0.0001.
        tiny = evaluate(
            [ordinal([3, 4], weight="1"), ordinal([3, 3], criterion_id=3, weight="999")],
            threshold=THRESHOLD,
        )

        assert third.disagreement == Decimal("0.0417")
        assert tiny.disagreement == Decimal("0.0001")

    def test_fractional_weights_are_exact(self) -> None:
        outcome = evaluate(
            [ordinal([1, 5], weight="0.10"), ordinal([3, 3], criterion_id=3, weight="0.30")],
            threshold=THRESHOLD,
        )

        assert outcome.disagreement == Decimal("0.2500")
        assert outcome.status == "resolved"

    def test_an_item_without_criteria_cannot_be_evaluated(self) -> None:
        with pytest.raises(ValueError, match="without weighted criteria"):
            evaluate([], threshold=THRESHOLD)
