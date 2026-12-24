"""The review loop: assignments, submitted scores, final scores and the agreement cache.

The tables land in Milestone 1 so later milestones add no conflicting migrations; the item detail
endpoint already reads them.
"""

from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, BigIntPk

assignment_status = Enum("claimed", "submitted", "released", "expired", name="assignment_status")
final_source = Enum("consensus", "adjudicated", name="final_source")


class Assignment(Base):
    __tablename__ = "assignments"
    __table_args__ = (
        # A reviewer holds at most one live assignment per item...
        Index(
            "uq_assign_item_reviewer",
            "item_id",
            "reviewer_id",
            unique=True,
            postgresql_where=text("status IN ('claimed', 'submitted')"),
        ),
        # ...and works on at most one item per project at a time.
        Index(
            "uq_assign_one_active",
            "project_id",
            "reviewer_id",
            unique=True,
            postgresql_where=text("status = 'claimed'"),
        ),
        Index(
            "ix_assign_leases",
            "project_id",
            "lease_expires_at",
            postgresql_where=text("status = 'claimed'"),
        ),
        Index(
            "ix_assign_history",
            "reviewer_id",
            "project_id",
            text("submitted_at DESC"),
            text("id DESC"),
            postgresql_where=text("status = 'submitted'"),
        ),
        # Every assignment of a reviewer on an item, in the order they were made: "did they
        # release this item before?" and "what did they leave behind?" (claim) read it.
        Index("ix_assign_item_reviewer", "item_id", "reviewer_id", "id"),
        # The items a reviewer skipped in a project: few rows, read by the queue summary.
        Index(
            "ix_assign_released",
            "reviewer_id",
            "project_id",
            "item_id",
            postgresql_where=text("status = 'released'"),
        ),
    )

    id: Mapped[BigIntPk]
    item_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("items.id", ondelete="CASCADE"))
    # Denormalised from the item so the per-project indexes above need no join.
    project_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("projects.id", ondelete="CASCADE")
    )
    reviewer_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("users.id", ondelete="RESTRICT")
    )
    status: Mapped[str] = mapped_column(assignment_status)
    draft: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    comment: Mapped[str] = mapped_column(Text, server_default=text("''"))
    claimed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    lease_expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    duration_seconds: Mapped[int | None] = mapped_column(Integer)
    # The reviewer had released ("skipped") this item before they were handed it again.
    skipped_before: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    # The draft was carried over from the reviewer's previous assignment of this item, which
    # had ended without their doing (the lease ran out).
    draft_recovered: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))


class Score(Base):
    """One criterion value of a submitted assignment (drafts live in ``assignments.draft``)."""

    __tablename__ = "scores"
    __table_args__ = (
        UniqueConstraint("assignment_id", "criterion_id"),
        Index(
            "ix_scores_agreement",
            "criterion_id",
            "item_id",
            postgresql_include=["value", "reviewer_id"],
        ),
    )

    id: Mapped[BigIntPk]
    assignment_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("assignments.id", ondelete="CASCADE")
    )
    item_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("items.id", ondelete="CASCADE"))
    criterion_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("criteria.id", ondelete="CASCADE")
    )
    reviewer_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("users.id", ondelete="RESTRICT")
    )
    value: Mapped[int] = mapped_column(SmallInteger)
    rationale: Mapped[str] = mapped_column(Text, server_default=text("''"))


class FinalScore(Base):
    __tablename__ = "final_scores"

    item_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("items.id", ondelete="CASCADE"), primary_key=True
    )
    criterion_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("criteria.id", ondelete="CASCADE"), primary_key=True
    )
    value: Mapped[int] = mapped_column(SmallInteger)
    source: Mapped[str] = mapped_column(final_source)
    adjudicator_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("users.id", ondelete="RESTRICT")
    )
    note: Mapped[str] = mapped_column(Text, server_default=text("''"))
    decided_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class AgreementSnapshot(Base):
    """Cached agreement statistics, valid while ``stats_version`` matches the project's."""

    __tablename__ = "agreement_snapshots"

    project_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    stats_version: Mapped[int] = mapped_column(BigInteger)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB)
    compute_ms: Mapped[int] = mapped_column(Integer)
    computed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
