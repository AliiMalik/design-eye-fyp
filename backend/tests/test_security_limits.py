"""Open-house abuse limits: per-user rate limits, the sign-up cap, the per-email
login lockout and the global LLM cap.

Limits are set per test through ``settings`` (read per request), and every test
uses fresh accounts, so the in-memory counters never leak between tests.
"""

from __future__ import annotations

import uuid
from datetime import timedelta

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.api.v1.auth import LOGIN_LOCKED
from app.config import settings
from app.core.ratelimit import TOO_MANY_REQUESTS
from app.db.mongo import Collections
from app.models.domain import utcnow
from app.services.login_guard import _key as lockout_key
from app.services.quota import GLOBAL_USAGE_ID, QuotaBlock, consume_llm_quota

ASYNC = pytest.mark.asyncio(loop_scope="session")
FAKE = "00000000-0000-0000-0000-000000000000"
JUNK = {"file": ("junk.png", b"definitely not an image file", "image/png")}


def _assert_429(resp) -> None:
    assert resp.status_code == 429, (resp.status_code, resp.text[:200])
    assert resp.json() == {"detail": TOO_MANY_REQUESTS}
    assert int(resp.headers["retry-after"]) >= 1


# --- per-user limits ---------------------------------------------------------------
# (method, path, setting, request kwargs). Every expensive route is listed, so a
# route that loses its limit fails here rather than at the open house.
LIMITED_ROUTES = [
    ("POST", "/upload", "UPLOAD_RATE_LIMIT", {"files": JUNK}),
    ("POST", "/upload/batch", "BATCH_UPLOAD_RATE_LIMIT", {"files": JUNK}),
    ("POST", f"/results/{FAKE}/rerun", "RERUN_RATE_LIMIT", {}),
    ("POST", "/compare", "COMPARE_RATE_LIMIT", {"json": {"asset_id_a": FAKE, "asset_id_b": "b"}}),
    ("POST", f"/results/{FAKE}/suggestions", "SUGGESTIONS_RATE_LIMIT", {"json": {}}),
    ("POST", f"/batches/{FAKE}/suggestions", "SUGGESTIONS_RATE_LIMIT", {"json": {}}),
    ("GET", f"/results/{FAKE}/report.pdf", "EXPORT_RATE_LIMIT", {}),
    ("GET", f"/results/{FAKE}/scanpath.gif", "EXPORT_RATE_LIMIT", {}),
    ("GET", f"/results/{FAKE}/scanpath.mp4", "EXPORT_RATE_LIMIT", {}),
    ("GET", f"/compare/{FAKE}/report.pdf", "EXPORT_RATE_LIMIT", {}),
    ("GET", f"/batches/{FAKE}/report.pdf", "EXPORT_RATE_LIMIT", {}),
    ("POST", "/auth/me/avatar", "AVATAR_RATE_LIMIT", {"files": JUNK}),
    ("POST", "/auth/change-password", "PASSWORD_CHANGE_RATE_LIMIT",
     {"json": {"current_password": "Wrong@1234", "new_password": "Fresh@12345"}}),
]


@ASYNC
@pytest.mark.parametrize("method,path,setting,kwargs", LIMITED_ROUTES,
                         ids=[f"{m} {p.replace(FAKE, '{id}')}" for m, p, _, _ in LIMITED_ROUTES])
async def test_expensive_routes_are_limited_per_user(client, user, other_user, monkeypatch,
                                                     method, path, setting, kwargs) -> None:
    monkeypatch.setattr(settings, setting, "2/minute")

    for _ in range(2):
        first = await client.request(method, path, headers=user["headers"], **kwargs)
        assert first.status_code not in (429, 500), first.text[:200]
    _assert_429(await client.request(method, path, headers=user["headers"], **kwargs))

    # Keyed by account, not address: the next visitor on the same IP is fine.
    other = await client.request(method, path, headers=other_user["headers"], **kwargs)
    assert other.status_code != 429


@ASYNC
async def test_anonymous_requests_are_401_and_spend_nothing(client, user, monkeypatch) -> None:
    monkeypatch.setattr(settings, "UPLOAD_RATE_LIMIT", "1/minute")
    for _ in range(3):
        assert (await client.post("/upload", files=JUNK)).status_code == 401
    assert (await client.post("/upload", headers=user["headers"], files=JUNK)).status_code == 400


@ASYNC
async def test_slowapi_429s_use_the_normal_error_shape() -> None:
    from limits import parse
    from slowapi.errors import RateLimitExceeded
    from slowapi.wrappers import Limit
    from starlette.requests import Request

    from app.core.ratelimit import rate_limit_exceeded_handler

    request = Request({"type": "http", "headers": [], "client": ("203.0.113.1", 1)})
    exc = RateLimitExceeded(Limit(parse("30/minute"), lambda: "k", None, False, None,
                                  None, None, 1, False))
    resp = await rate_limit_exceeded_handler(request, exc)
    assert resp.status_code == 429
    assert resp.body == b'{"detail":"' + TOO_MANY_REQUESTS.encode() + b'"}'
    assert b"30 per" not in resp.body  # the limit itself is not advertised


# --- sign-up cap per IP --------------------------------------------------------------
@pytest_asyncio.fixture(loop_scope="session")
async def venue_client(client):
    """Same app, another client address (``client`` keeps the lifespan running)."""
    from app.main import app

    address = f"198.51.100.{uuid.uuid4().int % 250 + 1}"
    transport = ASGITransport(app=app, client=(address, 4321))
    async with AsyncClient(transport=transport, base_url="http://test/api/v1") as ac:
        yield ac


@ASYNC
async def test_registration_is_capped_per_ip(client, venue_client, monkeypatch) -> None:
    monkeypatch.setattr(settings, "REGISTER_RATE_LIMIT", "2/hour")

    def body() -> dict:
        return {"email": f"cap-{uuid.uuid4().hex[:10]}@designeye.dev", "password": "Valid@1234"}

    for _ in range(2):
        assert (await venue_client.post("/auth/register", json=body())).status_code == 201
    _assert_429(await venue_client.post("/auth/register", json=body()))
    # Another address is unaffected.
    assert (await client.post("/auth/register", json=body())).status_code == 201


# --- per-email lockout ---------------------------------------------------------------
async def _login(client, email: str, password: str):
    return await client.post("/auth/login", json={"email": email, "password": password})


@ASYNC
async def test_lockout_is_identical_for_real_and_unknown_accounts(client, user, monkeypatch) -> None:
    monkeypatch.setattr(settings, "LOGIN_LOCKOUT_ATTEMPTS", 3)
    ghost = f"ghost-{uuid.uuid4().hex[:10]}@designeye.dev"

    replies = {}
    for email in (user["email"], ghost):
        codes = [(await _login(client, email, "Wrong@9999")).status_code for _ in range(3)]
        assert codes == [401, 401, 401], (email, codes)
        locked = await _login(client, email, "Wrong@9999")
        assert locked.status_code == 429
        replies[email] = locked.json()
        retry = int(locked.headers["retry-after"])
        assert 0 < retry <= settings.LOGIN_LOCKOUT_MINUTES * 60

    assert replies[user["email"]] == replies[ghost] == {"detail": LOGIN_LOCKED}

    # Locked means locked: the right password, any letter case.
    assert (await _login(client, user["email"], user["password"])).status_code == 429
    assert (await _login(client, user["email"].upper(), user["password"])).status_code == 429
    # Per email, not per caller: someone else on this IP signs in normally.
    other = f"x-{uuid.uuid4().hex[:8]}@designeye.dev"
    assert (await _login(client, other, "Wrong@9999")).status_code == 401


@ASYNC
async def test_lockout_lifts_when_the_window_ends(client, user, db, monkeypatch) -> None:
    monkeypatch.setattr(settings, "LOGIN_LOCKOUT_ATTEMPTS", 2)
    for _ in range(2):
        await _login(client, user["email"], "Wrong@9999")
    assert (await _login(client, user["email"], user["password"])).status_code == 429

    # Simulate the 15 minutes passing (the TTL sweep would delete it later).
    await db[Collections.LOGIN_FAILURES].update_one(
        {"key": lockout_key(user["email"])},
        {"$set": {"expires_at": utcnow() - timedelta(seconds=1)}})
    ok = await _login(client, user["email"], user["password"])
    assert ok.status_code == 200
    # ...and the successful login removed this address's window entirely.
    assert await db[Collections.LOGIN_FAILURES].find_one(
        {"key": lockout_key(user["email"])}) is None


@ASYNC
async def test_a_successful_login_resets_the_count(client, user, db, monkeypatch) -> None:
    monkeypatch.setattr(settings, "LOGIN_LOCKOUT_ATTEMPTS", 3)
    for _ in range(2):
        await _login(client, user["email"], "Wrong@9999")
    assert (await _login(client, user["email"], user["password"])).status_code == 200
    for _ in range(2):
        assert (await _login(client, user["email"], "Wrong@9999")).status_code == 401
    assert (await _login(client, user["email"], user["password"])).status_code == 200


@ASYNC
async def test_lockout_store_holds_no_email_and_expires(client, user, db) -> None:
    await _login(client, user["email"], "Wrong@9999")
    docs = await db[Collections.LOGIN_FAILURES].find({}, {"_id": 0}).to_list(1000)
    assert docs and all(user["email"] not in str(d) for d in docs)

    indexes = await db[Collections.LOGIN_FAILURES].index_information()
    assert any(i.get("expireAfterSeconds") == 0 for i in indexes.values())


# --- global LLM cap ------------------------------------------------------------------
async def _global_count(db) -> int:
    day = utcnow().strftime("%Y-%m-%d")
    doc = await db[Collections.LLM_USAGE].find_one({"user_id": GLOBAL_USAGE_ID, "day": day})
    return int((doc or {}).get("count", 0))


@ASYNC
async def test_global_llm_cap_blocks_every_account(client, db, monkeypatch) -> None:
    monkeypatch.setattr(settings, "LLM_GLOBAL_DAILY_CAP", await _global_count(db) + 1)
    first, second = f"u-{uuid.uuid4()}", f"u-{uuid.uuid4()}"

    assert await consume_llm_quota(db, first) is None
    assert await consume_llm_quota(db, second) is QuotaBlock.GLOBAL

    # The refused user is not charged for a call that never happened.
    day = utcnow().strftime("%Y-%m-%d")
    doc = await db[Collections.LLM_USAGE].find_one({"user_id": second, "day": day})
    assert int(doc["count"]) == 0


@ASYNC
async def test_a_user_over_their_own_cap_does_not_drain_the_global_one(db, monkeypatch) -> None:
    monkeypatch.setattr(settings, "LLM_RATE_LIMIT_PER_DAY", 0)
    monkeypatch.setattr(settings, "LLM_GLOBAL_DAILY_CAP", 10**9)
    before = await _global_count(db)
    assert await consume_llm_quota(db, f"u-{uuid.uuid4()}") is QuotaBlock.USER
    assert await _global_count(db) == before


@ASYNC
@pytest.mark.slow
async def test_global_cap_degrades_suggestions_without_calling_the_provider(
        client, user, db, monkeypatch) -> None:
    from app.api.v1 import suggestions
    from tests.conftest import make_png, upload_and_wait

    asset_id, status = await upload_and_wait(client, user["headers"], make_png())
    assert status["status"] == "complete"

    async def _never(*_args, **_kwargs):
        raise AssertionError("the provider was called past the global cap")

    monkeypatch.setattr(suggestions, "generate_suggestions", _never)
    monkeypatch.setattr(settings, "LLM_GLOBAL_DAILY_CAP", await _global_count(db))

    resp = await client.post(f"/results/{asset_id}/suggestions", headers=user["headers"], json={})
    assert resp.status_code == 200
    body = resp.json()
    assert body["llm_status"] == "rate_limited"
    assert "everyone" in body["summary"]
