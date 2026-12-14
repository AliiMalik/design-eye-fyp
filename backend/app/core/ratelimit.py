"""Rate limiting: the shared slowapi limiter plus per-user limits.

One limiter and one in-memory store serve both styles. The auth routes keep
slowapi's ``@limiter.limit`` decorator, keyed by client IP. The expensive
routes use ``limit_per_user`` instead, a dependency keyed by the signed-in
account: a venue full of visitors shares one Wi-Fi address, so an IP key there
would lock out the whole stand together.

Why a dependency rather than the decorator: ``@limiter.limit`` replaces the
route function, and FastAPI then resolves its annotations against slowapi's
module, which breaks every module that uses ``from __future__ import
annotations`` (see CLAUDE.md). The routers that need these limits all do.

The store is per process. The API runs as one uvicorn process; with several,
each would count separately and the effective limit would multiply.
"""

import math
import time
from functools import lru_cache

from fastapi import Depends, Request
from fastapi.params import Depends as DependsParam
from fastapi.responses import JSONResponse
from limits import RateLimitItem, parse_many
from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address
from starlette.exceptions import HTTPException

from app.config import settings
from app.core.deps import CurrentUser

TOO_MANY_REQUESTS = "Too many requests. Please wait a moment and try again."


def client_address(request: Request) -> str:
    """The address to rate-limit: the caller as our own front end saw it.

    In production the API sits behind Azure's front end, which APPENDS the
    caller's address to X-Forwarded-For. Everything to its left was written by
    the caller. Keying on the left-most entry (what uvicorn's proxy headers do)
    let a script send a new fake address with every request and never be
    limited. The right-most entry is the one the caller cannot choose. Azure
    writes it as "ip:port"; the port changes per connection, so it is dropped.
    """
    forwarded = request.headers.get("x-forwarded-for", "")
    if settings.APP_ENV == "production" and forwarded:
        last = forwarded.split(",")[-1].strip()
        if last.startswith("["):  # [v6]:port
            return last[1:].split("]", 1)[0]
        if last.count(":") == 1:  # v4:port
            return last.split(":", 1)[0]
        if last:
            return last
    return get_remote_address(request)


def limit_key(request: Request) -> str:
    """The signed-in account when there is one, the client address otherwise."""
    user_id = getattr(request.state, "user_id", None)
    return f"user:{user_id}" if user_id else f"ip:{client_address(request)}"


limiter = Limiter(key_func=client_address)


@lru_cache(maxsize=64)
def _items(limit_value: str) -> tuple[RateLimitItem, ...]:
    return tuple(parse_many(limit_value))


def _too_many(retry_after: int) -> HTTPException:
    return HTTPException(status_code=429, detail=TOO_MANY_REQUESTS,
                         headers={"Retry-After": str(retry_after)})


def enforce(limit_value: str, key: str, scope: str) -> None:
    """Charge one request against every window in ``limit_value``; 429 if any is full."""
    if not limiter.enabled:
        return
    strategy = limiter.limiter
    for item in _items(limit_value):
        if not strategy.hit(item, key, scope):
            reset_at = strategy.get_window_stats(item, key, scope).reset_time
            raise _too_many(max(1, math.ceil(reset_at - time.time())))


def limit_per_user(scope: str, setting: str) -> DependsParam:
    """A route dependency enforcing ``settings.<setting>`` for each account.

    It depends on CurrentUser, so authentication runs first: a request with no
    valid token is a 401 and never touches anyone's allowance. The setting is
    read per request, which is what lets a test (or an operator, after a
    restart) change it without touching code.
    """
    async def _check(request: Request, user: CurrentUser) -> None:
        request.state.user_id = user["user_id"]
        enforce(getattr(settings, setting), limit_key(request), scope)

    return Depends(_check)


def limit_per_ip(scope: str, setting: str) -> DependsParam:
    """The same, keyed by client address, for routes nobody is signed in to."""
    async def _check(request: Request) -> None:
        enforce(getattr(settings, setting), f"ip:{client_address(request)}", scope)

    return Depends(_check)


async def rate_limit_exceeded_handler(request: Request, exc: RateLimitExceeded) -> JSONResponse:
    """slowapi's own handler answers ``{"error": "Rate limit exceeded: 30 per 1
    minute"}`` -- a different shape from every other error, which the frontend
    cannot read, and it advertises the exact limit to whoever is probing it."""
    retry_after = 60
    current = getattr(request.state, "view_rate_limit", None)
    if current is not None:
        item, args = current
        reset_at = limiter.limiter.get_window_stats(item, *args).reset_time
        retry_after = max(1, math.ceil(reset_at - time.time()))
    return JSONResponse(status_code=429, content={"detail": TOO_MANY_REQUESTS},
                        headers={"Retry-After": str(retry_after)})
