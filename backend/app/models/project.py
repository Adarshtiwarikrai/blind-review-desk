"""Projects, their members, the rubric and the audit trail."""

from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Numeric,
    SmallInteger,
    Text,
    UniqueConstraint,
    false,
    func,
    text,
    true,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, BigIntPk, CreatedAt

project_status = Enum("draft", "active", "archived", name="project_status")
member_role = Enum("owner", "reviewer", "adjudicator", name="member_role")
criterion_kind = Enum("ordinal", "nominal", name="criterion_kind")


class Project(Base):
    __tablename__ = "projects"
    __table_args__ = (
        CheckConstraint("char_length(name) BETWEEN 3 AND 80", name="name_length"),
        CheckConstraint("reviews_per_item BETWEEN 1 AND 5", name="reviews_per_item_range"),
        CheckConstraint("lease_minutes BETWEEN 5 AND 240", name="lease_minutes_range"),
        CheckConstraint(
            "adjudication_threshold BETWEEN 0 AND 1", name="adjudication_threshold_range"
        ),
    )

    id: Mapped[BigIntPk]
    name: Mapped[str] = mapped_column(Text, unique=True)
    description: Mapped[str] = mapped_column(Text, server_default=text("''"))
    status: Mapped[str] = mapped_column(project_status, server_default=text("'draft'"))
    reviews_per_item: Mapped[int] = mapped_column(SmallInteger, server_default=text("2"))
    lease_minutes: Mapped[int] = mapped_column(SmallInteger, server_default=text("30"))
    adjudication_threshold: Mapped[Decimal] = mapped_column(
        Numeric(4, 3), server_default=text("0.250")
    )
    blind_model_labels: Mapped[bool] = mapped_column(Boolean, server_default=true())
    stats_version: Mapped[int] = mapped_column(BigInteger, server_default=text("0"))
    created_by: Mapped[int] = mapped_column(BigInteger, ForeignKey("users.id", ondelete="RESTRICT"))
    created_at: Mapped[CreatedAt]


class ProjectMember(Base):
    __tablename__ = "project_members"
    __table_args__ = (Index("ix_project_members_user_id", "user_id"),)

    project_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    role: Mapped[str] = mapped_column(member_role)
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Criterion(Base):
    __tablename__ = "criteria"
    __table_args__ = (
        UniqueConstraint("project_id", "key"),
        UniqueConstraint("project_id", "position"),
        CheckConstraint("scale_max > scale_min", name="scale_order"),
        CheckConstraint("scale_max - scale_min <= 9", name="scale_width"),
        CheckConstraint("weight > 0", name="weight_positive"),
    )

    id: Mapped[BigIntPk]
    project_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("projects.id", ondelete="CASCADE")
    )
    position: Mapped[int] = mapped_column(SmallInteger)
    key: Mapped[str] = mapped_column(Text)
    title: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text, server_default=text("''"))
    kind: Mapped[str] = mapped_column(criterion_kind)
    scale_min: Mapped[int] = mapped_column(SmallInteger)
    scale_max: Mapped[int] = mapped_column(SmallInteger)
    labels: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, server_default=text("'[]'::jsonb"))
    weight: Mapped[Decimal] = mapped_column(Numeric(5, 2), server_default=text("1"))
    rationale_required: Mapped[bool] = mapped_column(Boolean, server_default=false())


class AuditEvent(Base):
    """Append-only record of who changed what; ``project_id`` is null for global actions."""

    __tablename__ = "audit_events"
    __table_args__ = (Index("ix_audit_events_project_id_id", "project_id", text("id DESC")),)

    id: Mapped[BigIntPk]
    project_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("projects.id", ondelete="CASCADE")
    )
    actor_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("users.id", ondelete="RESTRICT"))
    action: Mapped[str] = mapped_column(Text)
    entity: Mapped[str] = mapped_column(Text)
    entity_id: Mapped[int] = mapped_column(BigInteger)
    data: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    created_at: Mapped[CreatedAt]
