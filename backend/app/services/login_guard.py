"""Per-email login lockout.

The per-IP auth limit cannot stop a password guesser who rotates addresses,
and it cannot be tight at a venue where every visitor shares one. This counts
failed logins against the EMAIL instead: after LOGIN_LOCKOUT_ATTEMPTS failures
inside LOGIN_LOCKOUT_MINUTES, that address is refused until the window ends.

Applied identically whether or not an account exists -- the key is the address
the caller typed, not a user id -- so the lockout cannot be used to discover
which addresses are registered. Only a digest of the address is stored.

The trade-off is deliberate: anyone who knows your email can hold your login
shut for one window. A guesser who could otherwise try passwords forever is the
worse outcome, and a successful login clears the counter.
"""

from __future__ import annotations

import hashlib
import math
from datetime import timedelta, timezone

from motor.motor_asyncio import AsyncIOMotorDatabase
from pymongo.errors import DuplicateKeyError

from app.config import settings
from app.db.mongo import Collections
from app.models.domain import utcnow


def _key(email: str) -> str:
    return hashlib.sha256(email.strip().lower().encode("utf-8")).hexdigest()


async def login_locked(db: AsyncIOMotorDatabase, email: str) -> int:
    """Seconds until this address may try again; 0 when it is not locked.

    ``expires_at`` is compared here rather than left to the TTL index, which
    only sweeps about once a minute.
    """
    now = utcnow()
    doc = await db[Collections.LOGIN_FAILURES].find_one(
        {"key": _key(email), "expires_at": {"$gt": now}},
        {"_id": 0, "count": 1, "expires_at": 1})
    if not doc or int(doc.get("count", 0)) < settings.LOGIN_LOCKOUT_ATTEMPTS:
        return 0
    expires = doc["expires_at"]
    if expires.tzinfo is None:  # a client without tz_aware hands back naive UTC
        expires = expires.replace(tzinfo=timezone.utc)
    return max(1, math.ceil((expires - now).total_seconds()))


async def record_failed_login(db: AsyncIOMotorDatabase, email: str) -> None:
    """Count one failure, opening a new window if the last one has ended.

    One pipeline update, so concurrent failures cannot both read "no window"
    and each start the count again at one.
    """
    now = utcnow()
    live = {"$gt": ["$expires_at", now]}  # a missing field sorts below any date
    update = [{"$set": {
        "count": {"$cond": [live, {"$add": ["$count", 1]}, 1]},
        "expires_at": {"$cond": [
            live, "$expires_at", now + timedelta(minutes=settings.LOGIN_LOCKOUT_MINUTES)]},
    }}]
    try:
        await db[Collections.LOGIN_FAILURES].update_one({"key": _key(email)}, update, upsert=True)
    except DuplicateKeyError:
        # Two first failures raced to insert; the document exists now, so the
        # second attempt is a plain update.
        await db[Collections.LOGIN_FAILURES].update_one({"key": _key(email)}, update)


async def clear_failed_logins(db: AsyncIOMotorDatabase, email: str) -> None:
    await db[Collections.LOGIN_FAILURES].delete_one({"key": _key(email)})
