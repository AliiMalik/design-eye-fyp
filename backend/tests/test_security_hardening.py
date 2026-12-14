"""Open-house hardening: response headers, request-size cap, JWT and config checks.

See docs/DEVIATIONS.md section 23 for what each measure is for.
"""

from __future__ import annotations

import io
import time
import uuid

import jwt
import pytest
from fastapi import UploadFile
from pydantic import ValidationError
from starlette.requests import Request

from app.config import Settings, settings
from app.core.upload_io import read_capped
from app.services.storage import LocalStorage
from tests.conftest import make_png, upload_and_wait

ASYNC = pytest.mark.asyncio(loop_scope="session")
BASE_HEADERS = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
}


def _assert_base_headers(resp) -> None:
    for name, value in BASE_HEADERS.items():
        assert resp.headers.get(name) == value, (name, dict(resp.headers))
    assert "frame-ancestors 'none'" in resp.headers.get("content-security-policy", "")
    # Would stop the web app and the extension loading API-served images.
    assert "cross-origin-resource-policy" not in resp.headers


# --- security headers --------------------------------------------------------
@ASYNC
async def test_api_responses_carry_security_headers(client, user) -> None:
    for resp in (await client.get("/health"),
                 await client.get("/auth/me", headers=user["headers"]),
                 await client.get("/results/nope", headers=user["headers"]),
                 await client.get("/projects")):  # a 401
        _assert_base_headers(resp)
        assert resp.headers.get("cache-control") == "no-store", resp.request.url
    # HSTS only means something over HTTPS, which only production has.
    assert "strict-transport-security" not in (await client.get("/health")).headers


@ASYNC
async def test_hsts_is_sent_in_production(client, monkeypatch) -> None:
    monkeypatch.setattr(settings, "APP_ENV", "production")
    resp = await client.get("/health")
    assert resp.headers["strict-transport-security"].startswith("max-age=31536000")


@ASYNC
async def test_cors_preflight_and_simple_requests_keep_working(client) -> None:
    origin = settings.cors_origin_list[0]
    pre = await client.options("/auth/login", headers={
        "Origin": origin, "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,authorization"})
    assert pre.status_code == 200, pre.text
    assert pre.headers["access-control-allow-origin"] == origin
    _assert_base_headers(pre)

    simple = await client.get("/health", headers={"Origin": origin})
    assert simple.headers["access-control-allow-origin"] == origin
    _assert_base_headers(simple)

    refused = await client.options("/auth/login", headers={
        "Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
    assert refused.headers.get("access-control-allow-origin") != "https://evil.example"


@ASYNC
@pytest.mark.slow
async def test_downloads_and_static_files_survive_the_middleware(client, user) -> None:
    asset_id, status = await upload_and_wait(client, user["headers"], make_png())
    assert status["status"] == "complete"

    for part, magic, mime in (("report.pdf", b"%PDF", "application/pdf"),
                              ("scanpath.gif", b"GIF8", "image/gif")):
        resp = await client.get(f"/results/{asset_id}/{part}", headers=user["headers"])
        assert resp.status_code == 200, (part, resp.text[:200])
        assert resp.content.startswith(magic)
        assert resp.headers["content-type"].startswith(mime)
        assert resp.headers["content-disposition"].startswith("attachment;")
        _assert_base_headers(resp)

    result = (await client.get(f"/results/{asset_id}", headers=user["headers"])).json()
    path = "/storage/" + result["heatmap_url"].split("/storage/", 1)[1]
    static = await client.get(f"http://test{path}")
    assert static.status_code == 200
    assert static.headers["content-type"] == "image/png"
    assert static.headers.get("x-content-type-options") == "nosniff"
    # Public, content-addressed images: the browser may cache them.
    assert static.headers.get("cache-control") != "no-store"


@ASYNC
async def test_unhandled_errors_stay_opaque_and_keep_headers() -> None:
    from app.core.handlers import unhandled_exception_handler

    request = Request({"type": "http", "method": "GET", "path": "/api/v1/x",
                       "headers": [], "query_string": b""})
    resp = await unhandled_exception_handler(request, RuntimeError("db password=hunter2"))
    assert resp.status_code == 500
    assert b"hunter2" not in resp.body
    assert resp.headers["x-content-type-options"] == "nosniff"


@ASYNC
async def test_validation_errors_do_not_echo_the_input(client, unique_email) -> None:
    resp = await client.post("/auth/register",
                             json={"email": unique_email, "password": "Secretpassword"})
    assert resp.status_code == 422
    assert "Secretpassword" not in resp.text
    first = resp.json()["detail"][0]
    assert set(first) == {"loc", "msg", "type"} and first["msg"]


# --- request size --------------------------------------------------------------
@ASYNC
async def test_declared_oversize_upload_is_413_before_anything_is_read(client) -> None:
    too_big = settings.max_upload_request_bytes + 1
    resp = await client.post("/upload", content=b"x",
                             headers={"Content-Length": str(too_big),
                                      "Content-Type": "multipart/form-data; boundary=x"})
    assert resp.status_code == 413
    assert f"{settings.MAX_PDF_UPLOAD_MB}MB" in resp.json()["detail"]
    _assert_base_headers(resp)


@ASYNC
async def test_json_routes_have_a_much_smaller_cap(client) -> None:
    body = b'{"email": "a@designeye.dev", "password": "' + b"x" * (2 * 1024 * 1024) + b'"}'
    resp = await client.post("/auth/login", content=body,
                             headers={"Content-Type": "application/json"})
    assert resp.status_code == 413
    assert resp.json() == {"detail": "The request is too large."}


@ASYNC
async def test_chunked_body_is_cut_off_past_the_cap(client, user, monkeypatch) -> None:
    monkeypatch.setattr(settings, "MAX_UPLOAD_MB", 1)
    monkeypatch.setattr(settings, "MAX_PDF_UPLOAD_MB", 1)
    monkeypatch.setattr(settings, "REQUEST_BODY_OVERHEAD_KB", 4)

    async def stream():
        yield b"--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.png\"\r\n\r\n"
        for _ in range(40):  # 2.5 MB, never announced in a Content-Length
            yield b"\x00" * 65536

    resp = await client.post("/upload", content=stream(), headers={
        **user["headers"], "Content-Type": "multipart/form-data; boundary=x"})
    assert "content-length" not in resp.request.headers
    assert resp.status_code == 413, resp.text
    assert "too large" in resp.json()["detail"]


@ASYNC
async def test_a_maximum_size_pdf_is_not_refused_by_the_cap(client, user) -> None:
    """The cap must sit above the largest legitimate request, framing included."""
    limit = settings.MAX_PDF_UPLOAD_MB * 1024 * 1024
    exact = b"%PDF-1.4\n" + b"0" * (limit - 9)
    resp = await client.post("/upload/batch", headers=user["headers"],
                             data={"project_title": "t" * 160},
                             files={"file": ("max.pdf", exact, "application/pdf")})
    assert resp.status_code == 400, resp.status_code  # not a real PDF, but read in full
    assert "too large" not in resp.json()["detail"]


@ASYNC
async def test_just_over_the_pdf_ceiling_gets_the_handlers_400(client, user) -> None:
    over = b"%PDF-1.4\n" + b"0" * (settings.MAX_PDF_UPLOAD_MB * 1024 * 1024 + 100_000)
    resp = await client.post("/upload/batch", headers=user["headers"],
                             files={"file": ("over.pdf", over, "application/pdf")})
    assert resp.status_code == 400
    assert f"{settings.MAX_PDF_UPLOAD_MB}MB" in resp.json()["detail"]


@ASYNC
async def test_read_capped_never_reads_past_one_byte_over() -> None:
    upload = UploadFile(io.BytesIO(b"a" * (3 * 1024 * 1024)), filename="x.bin")
    data = await read_capped(upload, 1)
    assert len(data) == 1024 * 1024 + 1

    small = UploadFile(io.BytesIO(b"abc"), filename="y.bin")
    assert await read_capped(small, 1) == b"abc"


# --- JWT -------------------------------------------------------------------------
def _signed(claims: dict, alg: str = "HS256") -> dict[str, str]:
    token = jwt.encode(claims, settings.JWT_SECRET, algorithm=alg)
    return {"Authorization": f"Bearer {token}"}


def _claims(user_id: str, **drop: bool) -> dict:
    now = int(time.time())
    full = {"sub": user_id, "type": "access", "jti": str(uuid.uuid4()),
            "iat": now, "exp": now + 600}
    return {k: v for k, v in full.items() if not drop.get(k)}


@ASYNC
@pytest.mark.parametrize("missing", ["exp", "iat", "jti", "type"])
async def test_tokens_missing_a_required_claim_are_refused(client, user, missing) -> None:
    resp = await client.get("/auth/me", headers=_signed(_claims(user["user_id"], **{missing: True})))
    assert resp.status_code == 401, missing


@ASYNC
async def test_algorithm_is_pinned(client, user) -> None:
    assert (await client.get("/auth/me", headers=_signed(_claims(user["user_id"])))).status_code == 200
    # Right secret, other HMAC algorithm: still refused.
    assert (await client.get("/auth/me", headers=_signed(_claims(user["user_id"]), "HS512"))
            ).status_code == 401
    unsigned = jwt.encode(_claims(user["user_id"]), key=None, algorithm="none")
    assert (await client.get("/auth/me", headers={"Authorization": f"Bearer {unsigned}"})
            ).status_code == 401


@ASYNC
async def test_access_token_cannot_refresh(client, user) -> None:
    resp = await client.post("/auth/refresh", json={"refresh_token": user["access_token"]})
    assert resp.status_code == 401


@ASYNC
async def test_login_spends_bcrypt_time_on_unknown_emails(monkeypatch) -> None:
    from app.core import security

    calls: list[str] = []
    monkeypatch.setattr(security, "verify_password",
                        lambda plain, hashed: calls.append(hashed) or False)
    assert security.verify_password_or_decoy("Whatever1", None) is False
    assert calls and calls[0].startswith("$2b$")


@ASYNC
async def test_overlong_login_password_is_422_not_hashed(client) -> None:
    resp = await client.post("/auth/login",
                             json={"email": "x@designeye.dev", "password": "a1" * 600})
    assert resp.status_code == 422


@ASYNC
async def test_reset_token_is_never_exposed_in_production(client, user, monkeypatch) -> None:
    assert settings.EXPOSE_RESET_TOKEN  # the suite turns it on (conftest)
    monkeypatch.setattr(settings, "APP_ENV", "production")
    resp = await client.post("/auth/reset-password", json={"email": user["email"]})
    assert resp.status_code == 200
    assert resp.json()["reset_token"] is None


# --- configuration ---------------------------------------------------------------
@pytest.mark.parametrize("secret", ["", "change-me-in-production",
                                    "replace-with-a-random-48-byte-secret", "x" * 31])
def test_production_refuses_a_weak_jwt_secret(secret: str) -> None:
    loaded = Settings(_env_file=None, APP_ENV="production", JWT_SECRET=secret)
    with pytest.raises(RuntimeError) as info:
        loaded.check_production_safety()
    assert secret not in str(info.value) or not secret


def test_production_accepts_a_real_secret() -> None:
    live_shape = "Q" * 63 + "="  # 64 base64 characters, like the live one
    Settings(_env_file=None, APP_ENV="production", JWT_SECRET=live_shape).check_production_safety()
    Settings(_env_file=None, APP_ENV="development", JWT_SECRET="").check_production_safety()


@pytest.mark.parametrize("field,value", [("JWT_ALGORITHM", "none"), ("JWT_ALGORITHM", "RS256"),
                                         ("UPLOAD_RATE_LIMIT", "lots"), ("AUTH_RATE_LIMIT", "")])
def test_bad_security_settings_fail_at_startup(field: str, value: str) -> None:
    with pytest.raises(ValidationError):
        Settings(_env_file=None, **{field: value})


def test_local_storage_refuses_paths_outside_its_root(tmp_path) -> None:
    store = LocalStorage(root=tmp_path / "storage", base_url="http://x")
    (tmp_path / "storage-evil").mkdir()
    for key in ("../storage-evil/x.png", "../x.png", "", "a/../../x.png"):
        with pytest.raises(ValueError):
            store.save_bytes(key, b"data")
    assert store.save_bytes("user/uploads/a.png", b"ok").endswith("/storage/user/uploads/a.png")
