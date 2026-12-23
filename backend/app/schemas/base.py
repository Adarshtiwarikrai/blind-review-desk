"""Building blocks shared by the request and response schemas."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints

Role = Literal["owner", "reviewer", "adjudicator"]

# Emails are identifiers typed by an admin, not addresses we send mail to (there is no email in
# this product), so the check is structural only and reserved test domains stay usable.
Email = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, max_length=254, pattern=r"^[^@\s\x00]+@[^@\s\x00]+\.[^@\s\x00]+$"
    ),
]
# PostgreSQL text cannot hold NUL, so no free-text field accepts it.
_NO_NUL = r"^[^\x00]*$"
DisplayName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80, pattern=_NO_NUL)
]
Password = Annotated[str, StringConstraints(min_length=10, max_length=128, pattern=_NO_NUL)]


class RequestModel(BaseModel):
    """Base of every request body: unknown fields are rejected instead of silently dropped."""

    model_config = ConfigDict(extra="forbid")


class ItemList[T](BaseModel):
    """A complete, unpaginated list. It is wrapped in an object, like a page, so fields can be
    added later without breaking clients."""

    items: list[T]


class ResponseModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


def no_nul_text(*, min_length: int = 0, max_length: int) -> StringConstraints:
    """Constraints for multi-line free text."""
    return StringConstraints(min_length=min_length, max_length=max_length, pattern=_NO_NUL)
