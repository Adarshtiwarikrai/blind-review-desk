"""Imported items and the batches they arrived in."""

from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Enum,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    SmallInteger,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, BigIntPk, CreatedAt

item_status = Enum("open", "needs_adjudication", "resolved", name="item_status")


class ImportBatch(Base):
    __tablename__ = "import_batches"
    __table_args__ = (Index("ix_import_batches_project_id_id", "project_id", "id"),)

    id: Mapped[BigIntPk]
    project_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("projects.id", ondelete="CASCADE")
    )
    uploaded_by: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("users.id", ondelete="RESTRICT")
    )
    filename: Mapped[str] = mapped_column(Text)
    total_lines: Mapped[int] = mapped_column(Integer)
    accepted: Mapped[int] = mapped_column(Integer)
    rejected: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[CreatedAt]


class Item(Base):
    """One prompt/response pair to review.

    ``slots_taken`` counts claimed plus submitted assignments and ``submitted_count`` the submitted
    ones; the claim algorithm (docs/SPEC.md section 3.5.1) keeps them consistent under the row
    lock, and the check constraint is the last line of defence.
    """

    __tablename__ = "items"
    __table_args__ = (
        UniqueConstraint("project_id", "external_id"),
        CheckConstraint(
            "0 <= submitted_count AND submitted_count <= slots_taken"
            " AND slots_taken <= reviews_needed",
            name="slot_counts",
        ),
        Index(
            "ix_items_claimable",
            "project_id",
            text("priority DESC"),
            "id",
            postgresql_where=text("status = 'open' AND slots_taken < reviews_needed"),
        ),
        Index(
            "ix_items_adjudication",
            "project_id",
            text("disagreement DESC"),
            "id",
            postgresql_where=text("status = 'needs_adjudication'"),
        ),
        Index("ix_items_project_id", "project_id", "id"),
        Index("ix_items_model", "project_id", "model_label"),
    )

    id: Mapped[BigIntPk]
    project_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("projects.id", ondelete="CASCADE")
    )
    batch_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("import_batches.id", ondelete="CASCADE")
    )
    external_id: Mapped[str] = mapped_column(Text)
    prompt: Mapped[str] = mapped_column(Text)
    response: Mapped[str] = mapped_column(Text)
    model_label: Mapped[str] = mapped_column(Text)
    # ``metadata`` is reserved on declarative classes, hence the trailing underscore.
    metadata_: Mapped[dict[str, Any]] = mapped_column(
        "metadata", JSONB, server_default=text("'{}'::jsonb")
    )
    priority: Mapped[int] = mapped_column(SmallInteger, server_default=text("0"))
    reviews_needed: Mapped[int] = mapped_column(SmallInteger)
    slots_taken: Mapped[int] = mapped_column(SmallInteger, server_default=text("0"))
    submitted_count: Mapped[int] = mapped_column(SmallInteger, server_default=text("0"))
    status: Mapped[str] = mapped_column(item_status, server_default=text("'open'"))
    disagreement: Mapped[Decimal | None] = mapped_column(Numeric(5, 4))
    created_at: Mapped[CreatedAt]
