"""Import batches and items, with the claim and adjudication indexes.

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-24
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "import_batches",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("project_id", sa.BigInteger(), nullable=False),
        sa.Column("uploaded_by", sa.BigInteger(), nullable=False),
        sa.Column("filename", sa.Text(), nullable=False),
        sa.Column("total_lines", sa.Integer(), nullable=False),
        sa.Column("accepted", sa.Integer(), nullable=False),
        sa.Column("rejected", sa.Integer(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_import_batches_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["uploaded_by"],
            ["users.id"],
            name=op.f("fk_import_batches_uploaded_by_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_import_batches")),
    )
    op.create_index(
        "ix_import_batches_project_id_id", "import_batches", ["project_id", "id"], unique=False
    )
    op.create_table(
        "items",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("project_id", sa.BigInteger(), nullable=False),
        sa.Column("batch_id", sa.BigInteger(), nullable=False),
        sa.Column("external_id", sa.Text(), nullable=False),
        sa.Column("prompt", sa.Text(), nullable=False),
        sa.Column("response", sa.Text(), nullable=False),
        sa.Column("model_label", sa.Text(), nullable=False),
        sa.Column(
            "metadata",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("priority", sa.SmallInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("reviews_needed", sa.SmallInteger(), nullable=False),
        sa.Column("slots_taken", sa.SmallInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "submitted_count", sa.SmallInteger(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column(
            "status",
            sa.Enum("open", "needs_adjudication", "resolved", name="item_status"),
            server_default=sa.text("'open'"),
            nullable=False,
        ),
        sa.Column("disagreement", sa.Numeric(precision=5, scale=4), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "0 <= submitted_count AND submitted_count <= slots_taken"
            " AND slots_taken <= reviews_needed",
            name=op.f("ck_items_slot_counts"),
        ),
        sa.ForeignKeyConstraint(
            ["batch_id"],
            ["import_batches.id"],
            name=op.f("fk_items_batch_id_import_batches"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_items_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_items")),
        sa.UniqueConstraint(
            "project_id", "external_id", name=op.f("uq_items_project_id_external_id")
        ),
    )
    op.create_index(
        "ix_items_adjudication",
        "items",
        ["project_id", sa.literal_column("disagreement DESC"), "id"],
        unique=False,
        postgresql_where=sa.text("status = 'needs_adjudication'"),
    )
    op.create_index(
        "ix_items_claimable",
        "items",
        ["project_id", sa.literal_column("priority DESC"), "id"],
        unique=False,
        postgresql_where=sa.text("status = 'open' AND slots_taken < reviews_needed"),
    )
    op.create_index("ix_items_model", "items", ["project_id", "model_label"], unique=False)
    op.create_index("ix_items_project_id", "items", ["project_id", "id"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_items_project_id", table_name="items")
    op.drop_index("ix_items_model", table_name="items")
    op.drop_index(
        "ix_items_claimable",
        table_name="items",
        postgresql_where=sa.text("status = 'open' AND slots_taken < reviews_needed"),
    )
    op.drop_index(
        "ix_items_adjudication",
        table_name="items",
        postgresql_where=sa.text("status = 'needs_adjudication'"),
    )
    op.drop_table("items")
    op.drop_index("ix_import_batches_project_id_id", table_name="import_batches")
    op.drop_table("import_batches")
    op.execute("DROP TYPE item_status")
