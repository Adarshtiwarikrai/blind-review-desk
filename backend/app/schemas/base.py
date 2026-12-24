"""Building blocks shared by the request and response schemas."""

from collections.abc import Mapping
from typing import Annotated, Any, ClassVar, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints, field_validator
from pydantic_core import PydanticCustomError

Role = Literal["owner", "reviewer", "adjudicator"]

NUL = "\x00"


def contains_nul(value: object) -> bool:
    """Whether a NUL character hides anywhere in ``value``: a string, or strings nested in
    containers (keys included). A nested :class:`RequestModel` has already checked itself."""
    if isinstance(value, str):
        return NUL in value
    if isinstance(value, RequestModel):
        return False
    if isinstance(value, BaseModel):
        return contains_nul(value.__dict__)
    if isinstance(value, Mapping):
        return any(contains_nul(key) or contains_nul(item) for key, item in value.items())
    if isinstance(value, list | tuple | set | frozenset):
        return any(contains_nul(item) for item in value)
    return False


def _nul_error() -> PydanticCustomError:
    return PydanticCustomError("nul_character", "must not contain NUL characters")


def reject_nul(value: str) -> str:
    if NUL in value:
        raise _nul_error()
    return value


# The type of every free-text query parameter. PostgreSQL text cannot hold NUL and psycopg
# refuses to send one, so a NUL that got as far as a query would be a 500 instead of a 422.
SafeText = Annotated[str, AfterValidator(reject_nul)]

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
    """Base of every request body.

    Unknown fields are rejected instead of silently dropped, and no field of any subclass can
    carry a NUL character, however it is typed: the check below runs on every field, so a field
    added later is covered without anyone remembering to constrain it.
    """

    model_config = ConfigDict(extra="forbid")

    # Only for a body that must answer a NUL itself instead of with a 422 (the login form).
    accepts_nul: ClassVar[bool] = False

    @field_validator("*", mode="after")
    @classmethod
    def _no_nul_in_any_field(cls, value: Any) -> Any:
        if not cls.accepts_nul and contains_nul(value):
            raise _nul_error()
        return value


class ItemList[T](BaseModel):
    """A complete, unpaginated list. It is wrapped in an object, like a page, so fields can be
    added later without breaking clients."""

    items: list[T]


class ResponseModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


def no_nul_text(*, min_length: int = 0, max_length: int) -> StringConstraints:
    """Constraints for multi-line free text."""
    return StringConstraints(min_length=min_length, max_length=max_length, pattern=_NO_NUL)


def trimmed_text(*, max_length: int) -> StringConstraints:
    """Free text that is stored without surrounding whitespace: trimmed first, then measured."""
    return StringConstraints(strip_whitespace=True, max_length=max_length, pattern=_NO_NUL)
