"""Empty baseline.

Revision ID: 0001
Revises:
Create Date: 2026-12-24

The schema of docs/SPEC.md section 3.3 lands in Milestone 1 as revisions on top of this one.
"""

from collections.abc import Sequence

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
