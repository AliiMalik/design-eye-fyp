"""Close out analyses a restart orphaned.

With DEV_MODE the analysis runs inside the API process. If that process dies --
a redeploy, a platform restart, running out of memory -- every job it was
holding stays "pending" or "processing" forever: the upload page polls a task
that will never finish and the dashboard shows a design stuck mid-analysis.
At startup nothing can be running yet, so anything still open is orphaned.

Not used with Celery: there the jobs belong to the worker, which may well still
be running them.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone

from motor.motor_asyncio import AsyncIOMotorDatabase

from app.db.mongo import Collections
from app.models.domain import AssetStatus, TaskStatus

logger = logging.getLogger(__name__)

INTERRUPTED = "The server restarted during this analysis. Please run it again."


async def fail_interrupted_analyses(db: AsyncIOMotorDatabase) -> int:
    """Mark every open task and asset failed. Returns how many tasks were closed."""
    tasks = await db[Collections.INFERENCE_TASKS].update_many(
        {"status": {"$in": [TaskStatus.PENDING.value, TaskStatus.PROCESSING.value]}},
        {"$set": {"status": TaskStatus.FAILED.value, "stage": "failed",
                  "error": INTERRUPTED, "completed_at": datetime.now(timezone.utc)}},
    )
    await db[Collections.MOCKUP_ASSETS].update_many(
        {"status": {"$in": [AssetStatus.PENDING.value, AssetStatus.PROCESSING.value]}},
        {"$set": {"status": AssetStatus.FAILED.value}},
    )
    if tasks.modified_count:
        logger.warning("Closed %d analyses interrupted by a restart", tasks.modified_count)
    return tasks.modified_count
