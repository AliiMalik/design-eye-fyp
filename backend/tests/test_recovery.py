"""A restart must not leave analyses spinning forever."""

import pytest

from app.db.mongo import Collections
from app.models.domain import AssetStatus, TaskStatus
from app.services.recovery import INTERRUPTED, fail_interrupted_analyses

pytestmark = pytest.mark.asyncio(loop_scope="session")


async def test_open_jobs_are_failed_and_finished_ones_untouched(db) -> None:
    tasks, assets = db[Collections.INFERENCE_TASKS], db[Collections.MOCKUP_ASSETS]
    await tasks.insert_many([
        {"task_id": "rec-t1", "asset_id": "rec-a1", "status": TaskStatus.PROCESSING.value},
        {"task_id": "rec-t2", "asset_id": "rec-a2", "status": TaskStatus.PENDING.value},
        {"task_id": "rec-t3", "asset_id": "rec-a3", "status": TaskStatus.COMPLETE.value},
    ])
    await assets.insert_many([
        {"asset_id": "rec-a1", "status": AssetStatus.PROCESSING.value},
        {"asset_id": "rec-a2", "status": AssetStatus.PENDING.value},
        {"asset_id": "rec-a3", "status": AssetStatus.COMPLETE.value},
    ])
    try:
        assert await fail_interrupted_analyses(db) >= 2
        for tid in ("rec-t1", "rec-t2"):
            doc = await tasks.find_one({"task_id": tid})
            assert doc["status"] == TaskStatus.FAILED.value and doc["error"] == INTERRUPTED
        for aid in ("rec-a1", "rec-a2"):
            assert (await assets.find_one({"asset_id": aid}))["status"] == AssetStatus.FAILED.value
        assert (await tasks.find_one({"task_id": "rec-t3"}))["status"] == TaskStatus.COMPLETE.value
        assert (await assets.find_one({"asset_id": "rec-a3"}))["status"] == AssetStatus.COMPLETE.value
    finally:
        await tasks.delete_many({"task_id": {"$regex": "^rec-"}})
        await assets.delete_many({"asset_id": {"$regex": "^rec-"}})
