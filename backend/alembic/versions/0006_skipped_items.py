"""Remember which items a reviewer skipped, so a claim can hand them out last.

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-24
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Every assignment a reviewer ever had on an item, whatever its status: the claim asks
    # "did this reviewer release this item before?" once per candidate row. A reviewer has a
    # handful of assignments per item at most, so the status is read from the rows found.
    op.create_index(
        "ix_assign_item_reviewer", "assignments", ["item_id", "reviewer_id", "id"], unique=False
    )
    op.add_column(
        "assignments",
        sa.Column("skipped_before", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("assignments", "skipped_before")
    op.drop_index("ix_assign_item_reviewer", table_name="assignments")
