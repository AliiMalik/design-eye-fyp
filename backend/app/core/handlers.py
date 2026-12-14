"""Application-wide exception handlers. Client-facing detail stays generic."""

from __future__ import annotations

import logging

from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.core.middleware import apply_security_headers

logger = logging.getLogger(__name__)


async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Log the detail server-side, return an opaque 500 to the client.

    Starlette runs this outside every user middleware, so the security headers
    are added here or this response would be the one that lacks them.
    """
    logger.error("Unhandled error on %s %s: %s", request.method, request.url.path, exc,
                 exc_info=True)
    response = JSONResponse(
        status_code=500,
        content={"detail": "An internal error occurred. Please try again."},
    )
    apply_security_headers(response.headers, request.url.path)
    return response


async def validation_exception_handler(request: Request,
                                       exc: RequestValidationError) -> JSONResponse:
    """FastAPI's 422, minus the echo of what was sent.

    The default body repeats every invalid ``input`` -- a mistyped password,
    or the whole megabyte of an oversized field -- plus pydantic's internal
    ``ctx`` and documentation ``url``. The client needs where and why.
    """
    errors = [
        {"loc": list(err.get("loc", ())), "msg": str(err.get("msg", "")),
         "type": str(err.get("type", ""))}
        for err in exc.errors()
    ]
    return JSONResponse(status_code=422, content={"detail": errors})
