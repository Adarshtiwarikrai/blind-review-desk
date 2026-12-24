"""Application factory."""

import re
from uuid import uuid4

from fastapi import FastAPI
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.errors import REQUEST_ID_HEADER, envelope, install_error_handlers
from app.routers import api_router

API_PREFIX = "/api/v1"
# The largest legitimate request is a 5 MB import file plus its multipart framing.
MAX_REQUEST_BYTES = 6 * 1024 * 1024
# How much of a refused body is still read (and thrown away) before the 413 is sent.
MAX_DRAINED_BYTES = 64 * 1024 * 1024

_SAFE_REQUEST_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


class RequestIdMiddleware:
    """Give every request an id, expose it as ``request.state.request_id`` and echo it back.

    A well-formed ``X-Request-ID`` from the caller is kept so a request can be traced across
    services; anything else is replaced, because the value ends up in logs.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        incoming = Headers(scope=scope).get(REQUEST_ID_HEADER, "")
        request_id = incoming if _SAFE_REQUEST_ID.fullmatch(incoming) else uuid4().hex
        scope.setdefault("state", {})["request_id"] = request_id

        async def send_with_request_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)[REQUEST_ID_HEADER] = request_id
            await send(message)

        await self.app(scope, receive, send_with_request_id)


class BodySizeLimitMiddleware:
    """Refuse request bodies larger than ``max_bytes`` with 413, before they are buffered.

    FastAPI parses a multipart body before it runs the route's dependencies, so without this an
    unauthenticated caller could make the server spool an arbitrarily large upload to disk. A
    declared ``Content-Length`` is refused up front; a streamed body is counted as it arrives.

    The refused body is never handed to the application, but it is read off the socket and
    discarded before the 413 goes out. Answering while the client is still sending makes the
    server close the connection under it: a browser then reports a network error, and a proxy
    in between (the Vite dev server) turns the 413 into its own 500. Draining is bounded by
    ``max_drained_bytes``; a client that sends more than that is cut off after all.
    """

    def __init__(
        self, app: ASGIApp, max_bytes: int, max_drained_bytes: int = MAX_DRAINED_BYTES
    ) -> None:
        self.app = app
        self.max_bytes = max_bytes
        self.max_drained_bytes = max_drained_bytes

    async def _drain(self, receive: Receive, already_read: int = 0) -> None:
        """Read and discard the rest of the request body, holding none of it in memory."""
        read = already_read
        while read <= self.max_drained_bytes:
            message = await receive()
            if message["type"] != "http.request":
                return
            read += len(message.get("body", b""))
            if not message.get("more_body", False):
                return

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        too_large = envelope(413, "payload_too_large", "The request body is too large.")
        declared = Headers(scope=scope).get("content-length", "")
        if declared.isdigit() and int(declared) > self.max_bytes:
            await self._drain(receive)
            await too_large(scope, receive, send)
            return

        received = 0
        exceeded = False
        body_complete = False

        async def counting_receive() -> Message:
            nonlocal received, exceeded, body_complete
            if exceeded:
                return {"type": "http.disconnect"}
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                body_complete = not message.get("more_body", False)
                if received > self.max_bytes:
                    # Stop feeding the application: to it, the client has gone away.
                    exceeded = True
                    return {"type": "http.disconnect"}
            return message

        async def send_unless_exceeded(message: Message) -> None:
            # Whatever the application answers to the "disconnect" is replaced by the 413 below.
            if not exceeded:
                await send(message)

        try:
            await self.app(scope, counting_receive, send_unless_exceeded)
        except Exception:
            if not exceeded:
                raise
        if exceeded:
            if not body_complete:
                await self._drain(receive, already_read=received)
            await too_large(scope, receive, send)


def create_app() -> FastAPI:
    app = FastAPI(
        title="kappa-desk API",
        version="0.2.0",
        openapi_url=f"{API_PREFIX}/openapi.json",
        # The bundled Swagger UI and ReDoc pages load assets from a CDN; the spec forbids that.
        docs_url=None,
        redoc_url=None,
    )
    # Added first, so it runs inside the request-id middleware and its 413 carries the id too.
    app.add_middleware(BodySizeLimitMiddleware, max_bytes=MAX_REQUEST_BYTES)
    app.add_middleware(RequestIdMiddleware)
    install_error_handlers(app)
    app.include_router(api_router, prefix=API_PREFIX)
    return app


app = create_app()
