"""The NUL check every request body runs on every field (app.schemas.base)."""

from typing import Any

import pytest
from pydantic import BaseModel, Field, ValidationError

from app.schemas.base import RequestModel, contains_nul

NUL = "\x00"


class Plain(BaseModel):
    note: str


class Inner(RequestModel):
    note: str


class Body(RequestModel):
    """Deliberately unconstrained: nothing here mentions NUL."""

    text: str = ""
    tags: list[str] = Field(default_factory=list)
    extra: dict[str, Any] = Field(default_factory=dict)
    plain: Plain | None = None
    inner: Inner | None = None


@pytest.mark.parametrize(
    "value",
    [
        f"a{NUL}b",
        ["ok", f"a{NUL}"],
        ("ok", {f"k{NUL}": 1}),
        {"k": {"deep": [f"{NUL}"]}},
        {frozenset({f"a{NUL}"})},
        Plain(note=f"a{NUL}b"),
    ],
)
def test_contains_nul_finds_it_at_any_depth(value: object) -> None:
    assert contains_nul(value)


@pytest.mark.parametrize("value", ["", "plain", 7, None, 1.5, ["a", {"k": ["v"]}], Plain(note="x")])
def test_contains_nul_accepts_everything_else(value: object) -> None:
    assert not contains_nul(value)


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"text": f"a{NUL}b"}, ("text",)),
        ({"tags": ["ok", f"a{NUL}b"]}, ("tags",)),
        ({"extra": {"k": [{"deep": f"a{NUL}b"}]}}, ("extra",)),
        ({"extra": {f"k{NUL}": 1}}, ("extra",)),
        ({"plain": {"note": f"a{NUL}b"}}, ("plain",)),
        # A nested request model reports the exact field itself.
        ({"inner": {"note": f"a{NUL}b"}}, ("inner", "note")),
    ],
)
def test_a_request_model_rejects_nul_in_fields_that_declare_no_constraint(
    body: dict[str, Any], field: tuple[str, ...]
) -> None:
    with pytest.raises(ValidationError) as raised:
        Body.model_validate(body)

    assert [(error["loc"], error["type"]) for error in raised.value.errors()] == [
        (field, "nul_character")
    ]


def test_a_model_may_opt_out_to_answer_the_nul_itself() -> None:
    class Login(RequestModel):
        accepts_nul = True
        email: str

    assert Login(email=f"a{NUL}b").email == f"a{NUL}b"
