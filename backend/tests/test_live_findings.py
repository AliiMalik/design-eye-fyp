"""Regressions for what the adversarial suite found on the live deployment."""

import pytest
from starlette.requests import Request

from app.api.v1.auth import client_address
from app.config import settings
from app.core.downloads import attachment
from app.services.images import LOCKED_PDF
from tests.conftest import make_png, upload_and_wait

ASYNC = pytest.mark.asyncio(loop_scope="session")


def _request(xff: str | None, host: str = "203.0.113.9") -> Request:
    headers = [(b"x-forwarded-for", xff.encode())] if xff else []
    return Request({"type": "http", "headers": headers, "client": (host, 50000)})


def test_download_header_survives_any_name() -> None:
    header = attachment('designeye-Q&A <draft> 设计 ✓ "quoted"', "pdf")["Content-Disposition"]
    header.encode("latin-1")  # raised UnicodeEncodeError before -> 500
    assert 'filename="designeye-Q-A-draft-quoted.pdf"' in header
    assert "filename*=UTF-8''" in header and "%E8%AE%BE" in header


def test_rate_limit_key_ignores_caller_written_forwarded_for(monkeypatch) -> None:
    monkeypatch.setattr(settings, "APP_ENV", "production")
    assert client_address(_request("10.9.9.9, 198.51.100.7:51234")) == "198.51.100.7"
    assert client_address(_request("1.1.1.1, 2.2.2.2, [2001:db8::1]:443")) == "2001:db8::1"
    assert client_address(_request(None)) == "203.0.113.9"
    monkeypatch.setattr(settings, "APP_ENV", "development")
    assert client_address(_request("10.9.9.9")) == "203.0.113.9"  # no proxy locally


@ASYNC
async def test_absurd_page_numbers_are_rejected_not_500(client, user) -> None:
    for path in ("/results", "/batches", "/compare", "/projects"):
        resp = await client.get(f"{path}?page=9223372036854775807", headers=user["headers"])
        assert resp.status_code == 422, (path, resp.status_code)


def _locked_pdf() -> bytes:
    fitz = pytest.importorskip("fitz")
    doc = fitz.open()
    doc.new_page()
    doc.new_page()
    return doc.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, user_pw="a1", owner_pw="b2")


@ASYNC
async def test_password_protected_pdf_is_a_clear_400(client, user) -> None:
    for path in ("/upload", "/upload/batch"):
        resp = await client.post(path, headers=user["headers"],
                                 files={"file": ("locked.pdf", _locked_pdf(), "application/pdf")})
        assert resp.status_code == 400, (path, resp.text)
        assert resp.json()["detail"] == LOCKED_PDF


@ASYNC
async def test_downloads_work_for_a_non_latin_file_name(client, user) -> None:
    asset_id, status = await upload_and_wait(client, user["headers"], make_png(),
                                             filename="设计 ✓ \"v2\".png")
    assert status["status"] == "complete"
    for part in ("report.pdf", "scanpath.gif"):
        resp = await client.get(f"/results/{asset_id}/{part}", headers=user["headers"])
        assert resp.status_code == 200, (part, resp.status_code)
