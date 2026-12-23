"""BodySizeLimitMiddleware reads a refused body off the socket before it answers 413.

Answering while the client is still sending closes the connection under it, which a proxy in
between reports as its own 500 (QA defect D10).
"""

import asyncio
import json
from typing import Any

from starlette.types import Message, Receive, Scope, Send

from app.main import BodySizeLimitMiddleware

CHUNK = b"x" * 10


class Wire:
    """A client that sends ``chunks`` body chunks and records the order of events."""

    def __init__(self, chunks: int, *, hangs_up: bool = False) -> None:
        self.remaining = chunks
        # A client that hangs up never marks a chunk as the last one.
        self.hangs_up = hangs_up
        self.events: list[str] = []
        self.status: int | None = None
        self.body = b""

    async def receive(self) -> Message:
        if self.remaining == 0:
            return {"type": "http.disconnect"}
        self.remaining -= 1
        self.events.append("chunk")
        more_body = self.hangs_up or self.remaining > 0
        return {"type": "http.request", "body": CHUNK, "more_body": more_body}

    async def send(self, message: Message) -> None:
        if message["type"] == "http.response.start":
            self.events.append("response")
            self.status = message["status"]
        elif message["type"] == "http.response.body":
            self.body += message.get("body", b"")


async def reading_app(scope: Scope, receive: Receive, send: Send) -> None:
    """Reads the whole body, as FastAPI does for a multipart upload, then answers 200."""
    while True:
        message = await receive()
        if message["type"] == "http.disconnect":
            raise RuntimeError("client disconnected")
        if not message.get("more_body", False):
            break
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": b"ok"})


async def stubborn_app(scope: Scope, receive: Receive, send: Send) -> None:
    """Ignores the disconnect, asks for more and answers 200 regardless."""
    while (await receive())["type"] != "http.disconnect":
        pass
    assert (await receive())["type"] == "http.disconnect"
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": b"ok"})


def call(wire: Wire, *, declared: int | None, app: Any = reading_app, **limits: Any) -> None:
    headers = [] if declared is None else [(b"content-length", str(declared).encode())]
    scope: Scope = {"type": "http", "method": "POST", "path": "/", "headers": headers}
    middleware = BodySizeLimitMiddleware(app, **limits)
    asyncio.run(middleware(scope, wire.receive, wire.send))


def error_code(wire: Wire) -> str:
    code: str = json.loads(wire.body)["error"]["code"]
    return code


def test_a_body_within_the_limit_passes_through() -> None:
    wire = Wire(chunks=3)

    call(wire, declared=30, max_bytes=30)

    assert (wire.status, wire.body) == (200, b"ok")


def test_a_declared_oversized_body_is_drained_before_the_413() -> None:
    wire = Wire(chunks=5)

    call(wire, declared=50, max_bytes=30)

    assert wire.events == ["chunk"] * 5 + ["response"]
    assert (wire.status, error_code(wire)) == (413, "payload_too_large")


def test_a_streamed_oversized_body_is_drained_before_the_413() -> None:
    wire = Wire(chunks=5)

    call(wire, declared=None, max_bytes=30)

    assert wire.events == ["chunk"] * 5 + ["response"]
    assert (wire.status, error_code(wire)) == (413, "payload_too_large")


def test_a_streamed_body_that_ends_on_the_chunk_over_the_limit_is_not_read_further() -> None:
    wire = Wire(chunks=4)

    call(wire, declared=None, max_bytes=30)

    assert wire.events == ["chunk"] * 4 + ["response"]
    assert wire.status == 413


def test_draining_stops_at_its_own_cap() -> None:
    wire = Wire(chunks=100)

    call(wire, declared=1000, max_bytes=30, max_drained_bytes=200)

    assert wire.events.count("chunk") == 21
    assert wire.events[-1] == "response"
    assert wire.status == 413


def test_a_client_that_hangs_up_while_being_drained_still_ends_the_request() -> None:
    wire = Wire(chunks=2, hangs_up=True)

    call(wire, declared=1000, max_bytes=30)

    assert wire.events == ["chunk", "chunk", "response"]


def test_an_application_that_answers_after_the_cut_off_is_overruled() -> None:
    wire = Wire(chunks=5)

    call(wire, declared=None, app=stubborn_app, max_bytes=30)

    assert wire.events == ["chunk"] * 5 + ["response"]
    assert (wire.status, error_code(wire)) == (413, "payload_too_large")
