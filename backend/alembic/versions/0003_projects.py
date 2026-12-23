"""Projects, members, rubric criteria and the audit trail.

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-24
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "projects",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column(
            "status",
            sa.Enum("draft", "active", "archived", name="project_status"),
            server_default=sa.text("'draft'"),
            nullable=False,
        ),
        sa.Column(
            "reviews_per_item", sa.SmallInteger(), server_default=sa.text("2"), nullable=False
        ),
        sa.Column("lease_minutes", sa.SmallInteger(), server_default=sa.text("30"), nullable=False),
        sa.Column(
            "adjudication_threshold",
            sa.Numeric(precision=4, scale=3),
            server_default=sa.text("0.250"),
            nullable=False,
        ),
        sa.Column(
            "blind_model_labels", sa.Boolean(), server_default=sa.text("true"), nullable=False
        ),
        sa.Column("stats_version", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("created_by", sa.BigInteger(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "adjudication_threshold BETWEEN 0 AND 1",
            name=op.f("ck_projects_adjudication_threshold_range"),
        ),
        sa.CheckConstraint(
            "char_length(name) BETWEEN 3 AND 80", name=op.f("ck_projects_name_length")
        ),
        sa.CheckConstraint(
            "lease_minutes BETWEEN 5 AND 240", name=op.f("ck_projects_lease_minutes_range")
        ),
        sa.CheckConstraint(
            "reviews_per_item BETWEEN 1 AND 5", name=op.f("ck_projects_reviews_per_item_range")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_projects_created_by_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_projects")),
        sa.UniqueConstraint("name", name=op.f("uq_projects_name")),
    )
    op.create_table(
        "audit_events",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("project_id", sa.BigInteger(), nullable=True),
        sa.Column("actor_id", sa.BigInteger(), nullable=False),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column("entity", sa.Text(), nullable=False),
        sa.Column("entity_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "data",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["actor_id"],
            ["users.id"],
            name=op.f("fk_audit_events_actor_id_users"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_audit_events_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_audit_events")),
    )
    op.create_index(
        "ix_audit_events_project_id_id",
        "audit_events",
        ["project_id", sa.literal_column("id DESC")],
        unique=False,
    )
    op.create_table(
        "criteria",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("project_id", sa.BigInteger(), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.Column("key", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column("kind", sa.Enum("ordinal", "nominal", name="criterion_kind"), nullable=False),
        sa.Column("scale_min", sa.SmallInteger(), nullable=False),
        sa.Column("scale_max", sa.SmallInteger(), nullable=False),
        sa.Column(
            "labels",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "weight", sa.Numeric(precision=5, scale=2), server_default=sa.text("1"), nullable=False
        ),
        sa.Column(
            "rationale_required", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
        sa.CheckConstraint("scale_max - scale_min <= 9", name=op.f("ck_criteria_scale_width")),
        sa.CheckConstraint("scale_max > scale_min", name=op.f("ck_criteria_scale_order")),
        sa.CheckConstraint("weight > 0", name=op.f("ck_criteria_weight_positive")),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_criteria_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_criteria")),
        sa.UniqueConstraint("project_id", "key", name=op.f("uq_criteria_project_id_key")),
        sa.UniqueConstraint("project_id", "position", name=op.f("uq_criteria_project_id_position")),
    )
    op.create_table(
        "project_members",
        sa.Column("project_id", sa.BigInteger(), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "role", sa.Enum("owner", "reviewer", "adjudicator", name="member_role"), nullable=False
        ),
        sa.Column(
            "added_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_project_members_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_project_members_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("project_id", "user_id", name=op.f("pk_project_members")),
    )
    op.create_index("ix_project_members_user_id", "project_members", ["user_id"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_project_members_user_id", table_name="project_members")
    op.drop_table("project_members")
    op.drop_table("criteria")
    op.drop_index("ix_audit_events_project_id_id", table_name="audit_events")
    op.drop_table("audit_events")
    op.drop_table("projects")
    # Dropping a table does not drop the enum types its columns used.
    op.execute("DROP TYPE member_role")
    op.execute("DROP TYPE criterion_kind")
    op.execute("DROP TYPE project_status")
