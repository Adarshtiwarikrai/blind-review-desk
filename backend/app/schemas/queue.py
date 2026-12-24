from pydantic import BaseModel


class QueueSummary(BaseModel):
    """What is waiting for one reviewer in one project."""

    # Items the caller could be handed by a claim, not counting the one they hold.
    available_to_me: int
    submitted_by_me: int
    # The caller's claim whose lease is still running, if any.
    active_assignment_id: int | None
