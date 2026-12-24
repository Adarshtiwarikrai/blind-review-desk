"""Find the items a reviewer skipped without asking every item of the project.

Revision ID: 0008
Revises: 0007
Create Date: 2026-12-24
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # The queue summary counts how many of the available items the caller released before. It
    # asked that of every available item (50,000 index probes on a 50,000-item project); it now
    # starts from the caller's released assignments, which this index holds and nothing else.
    op.create_index(
        "ix_assign_released",
        "assignments",
        ["reviewer_id", "project_id", "item_id"],
        unique=False,
        postgresql_where=sa.text("status = 'released'"),
    )


def downgrade() -> None:
    op.drop_index(
        "ix_assign_released",
        table_name="assignments",
        postgresql_where=sa.text("status = 'released'"),
    )
