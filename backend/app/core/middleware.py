"""Pure-ASGI middleware: response security headers and an early body-size cap.

Pure ASGI rather than BaseHTTPMiddleware on purpose: the upload routes hand
analysis to BackgroundTasks, and downloads (PDF, GIF, MP4) are whole-body
responses. A pure middleware only edits the response-start message and wraps
``receive``, so neither is buffered, reordered or delayed.
"""

from __future__ import annotations

from collections.abc import Callable, Collection

from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.config import settings

# Nothing an API response contains should ever be rendered as a page, run as a
# script, framed or followed by a Referer.
API_CSP = "default-src 'none'; frame-ancestors 'none'"
HSTS = "max-age=31536000; includeSubDomains"
# Swagger UI loads its script and styles from a CDN; a strict CSP blanks it.
# These paths only exist when APP_ENV is not production.
_DOCS_PATHS = ("/docs", "/redoc")
_STATIC_PREFIX = "/storage/"


def apply_security_headers(headers: MutableHeaders, path: str) -> None:
    """Add the headers every response carries, without overriding a route's own.

    No Cross-Origin-Resource-Policy: the web app and the Chrome extension load
    heatmaps and mockups from /storage on another origin, and CORP would block
    exactly that.
    """
    headers.setdefault("X-Content-Type-Options", "nosniff")
    headers.setdefault("X-Frame-Options", "DENY")
    headers.setdefault("Referrer-Policy", "no-referrer")
    if not path.startswith(_DOCS_PATHS):
        headers.setdefault("Content-Security-Policy", API_CSP)
    if settings.APP_ENV == "production":
        headers.setdefault("Strict-Transport-Security", HSTS)
    # Tokens, profiles and every analysis are per-user. A shared proxy or the
    # browser's back-forward cache must not keep them. Stored images are
    # public, content-addressed and safe to cache.
    if not path.startswith(_STATIC_PREFIX):
        headers.setdefault("Cache-Control", "no-store")


class SecurityHeadersMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                apply_security_headers(MutableHeaders(scope=message), path)
            await send(message)

        await self.app(scope, receive, send_with_headers)


class RequestTooLarge(HTTPException):
    """Raised from ``receive`` when a streamed body passes the cap.

    An HTTPException on purpose: FastAPI turns any other error while reading a
    body into "400 There was an error parsing the body", but re-raises these,
    so the client gets the 413 and the normal JSON error shape.
    """

    def __init__(self, detail: str) -> None:
        super().__init__(status_code=413, detail=detail)


def upload_too_large_message() -> str:
    return (f"This file is too large. Images can be up to {settings.MAX_UPLOAD_MB}MB "
            f"and PDFs up to {max(settings.MAX_PDF_UPLOAD_MB, settings.MAX_UPLOAD_MB)}MB.")


JSON_TOO_LARGE = "The request is too large."


class BodySizeLimitMiddleware:
    """Refuse an oversized body before it is read, and stop a chunked one mid-stream.

    Upload paths get ``settings.max_upload_request_bytes``; everything else is
    JSON and gets MAX_JSON_BODY_KB. Both are read per request from settings.
    """

    def __init__(self, app: ASGIApp, upload_paths: Collection[str]) -> None:
        self.app = app
        self.upload_paths = frozenset(upload_paths)

    def _limit(self, path: str) -> tuple[int, Callable[[], str]]:
        if path in self.upload_paths:
            return settings.max_upload_request_bytes, upload_too_large_message
        return settings.MAX_JSON_BODY_KB * 1024, lambda: JSON_TOO_LARGE

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        limit, message = self._limit(scope.get("path", ""))
        declared = Headers(scope=scope).get("content-length")
        if declared is not None and declared.strip().isdigit() and int(declared) > limit:
            # Nothing has been read, and nothing will be: closing the
            # connection stops the client streaming the rest at us.
            response = JSONResponse({"detail": message()}, status_code=413,
                                    headers={"Connection": "close"})
            await response(scope, receive, send)
            return

        received = 0

        async def capped_receive() -> Message:
            nonlocal received
            event = await receive()
            if event["type"] == "http.request":
                received += len(event.get("body", b""))
                if received > limit:
                    raise RequestTooLarge(message())
            return event

        await self.app(scope, capped_receive, send)
