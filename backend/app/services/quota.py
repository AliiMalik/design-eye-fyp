"""Daily LLM allowances: one per user, and one across every user together.

Shared by the single-screen and flow reviewers so the two can never drift into
counting differently. A whole flow is deliberately one unit: reviewing twelve
screens in one provider call costs one call, so it should cost one unit.

The per-user allowance alone does not bound the bill: an open-house visitor
can make as many accounts as they like. The global cap does, and it lives in
the same collection under a reserved id that no real user id can equal.
"""

from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum

from app.config import settings
from app.db.mongo import Collections

GLOBAL_USAGE_ID = "__all_users__"


class QuotaBlock(str, Enum):
    """Why a request was refused. Truthy, so ``if await consume_llm_quota(...)``
    still reads as "blocked"."""

    USER = "user"
    GLOBAL = "global"


def _today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


async def _charge(db, owner: str, day: str, amount: int = 1) -> int:
    doc = await db[Collections.LLM_USAGE].find_one_and_update(
        {"user_id": owner, "day": day},
        {"$inc": {"count": amount}},
        upsert=True, return_document=True,
    )
    return int((doc or {}).get("count", 0))


async def consume_llm_quota(db, user_id: str) -> QuotaBlock | None:
    """Charge one unit and report whether either allowance is now exceeded.

    Each increment happens first and unconditionally: an atomic
    find-and-increment is the only way to make the check race-free across
    concurrent requests. A user already over their own cap is refused before
    the global counter is touched, so one account cannot drain everyone's
    allowance; a refusal from the global cap hands the user's unit back.
    """
    day = _today()
    if await _charge(db, user_id, day) > settings.LLM_RATE_LIMIT_PER_DAY:
        return QuotaBlock.USER

    cap = settings.LLM_GLOBAL_DAILY_CAP
    if cap > 0 and await _charge(db, GLOBAL_USAGE_ID, day) > cap:
        await _charge(db, user_id, day, -1)
        return QuotaBlock.GLOBAL
    return None


def quota_message(block: QuotaBlock) -> str:
    if block is QuotaBlock.GLOBAL:
        return ("AI suggestions have reached today's limit for everyone. Your heatmap "
                "and scores are unaffected. Try again tomorrow.")
    return "Daily suggestion limit reached. Try again tomorrow."
