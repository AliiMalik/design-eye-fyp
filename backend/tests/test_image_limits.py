"""Uploads must never be able to exhaust the host's memory.

Measured on a container capped at the live host's 1.75 GB before these limits:
a 587 KB PNG declaring 14000x14000 was OOM-killed while decoding, and an
in-limits 1280x30000 page was killed mid-analysis.
"""

import io
import time
import zlib
from struct import pack

import pytest
from PIL import Image

from app.config import settings
from app.services import images
from app.services.images import UnsupportedFileError, load_image, load_pdf_pages


def _header_only_png(w: int, h: int) -> bytes:
    def chunk(t: bytes, data: bytes) -> bytes:
        return pack(">I", len(data)) + t + data + pack(">I", zlib.crc32(t + data) & 0xFFFFFFFF)
    ihdr = pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", zlib.compress(b"\x00" * 64)) + chunk(b"IEND", b""))


def _png(w: int, h: int) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), "white").save(buf, "PNG")
    return buf.getvalue()


@pytest.mark.parametrize("size", [(14000, 14000), (7999, 24000), (30001, 500), (9000, 9000)])
def test_oversized_header_is_refused_before_decoding(size: tuple[int, int]) -> None:
    t0 = time.perf_counter()
    with pytest.raises(UnsupportedFileError):
        load_image(_header_only_png(*size))
    assert time.perf_counter() - t0 < 1.0  # no full decode happened


def test_long_page_is_scaled_into_the_analysis_budget() -> None:
    img, _ = load_image(_png(1280, 30000))
    assert img.width * img.height <= settings.MAX_ANALYSIS_PIXELS
    assert abs(img.height / img.width - 30000 / 1280) < 0.05  # aspect kept


def test_ordinary_designs_are_untouched() -> None:
    img, _ = load_image(_png(2880, 1800))
    assert img.size == (2880, 1800)


def test_large_jpeg_is_decoded_reduced() -> None:
    buf = io.BytesIO()
    Image.new("RGB", (6000, 4000), "white").save(buf, "JPEG")
    img, _ = load_image(buf.getvalue())
    assert img.width * img.height <= settings.MAX_ANALYSIS_PIXELS


def _pdf(pages: int, points: float) -> bytes:
    fitz = pytest.importorskip("fitz")
    doc = fitz.open()
    for _ in range(pages):
        doc.new_page(width=points, height=points)
    return doc.tobytes()


def test_giant_pdf_page_is_drawn_within_budget() -> None:
    img, _ = load_image(_pdf(1, 14400))  # 200 x 200 inches
    assert img.width * img.height <= settings.MAX_ANALYSIS_PIXELS


def test_flow_pages_share_one_budget() -> None:
    pages = load_pdf_pages(_pdf(31, 3000))
    assert len(pages) == images.MAX_PDF_PAGES
    assert sum(p.width * p.height for p in pages) <= images.FLOW_PIXEL_BUDGET


def test_svg_declaring_a_huge_canvas_is_refused_cheaply() -> None:
    # importorskip only catches ImportError. With cairosvg installed but no
    # native libcairo (a Windows dev box), importing cairosvg raises OSError.
    try:
        import cairocffi  # noqa: F401
        import cairosvg  # noqa: F401
    except ImportError:
        pytest.skip("cairosvg not installed")
    except OSError:
        pytest.skip("cairo native library unavailable")
    svg = b'<svg xmlns="http://www.w3.org/2000/svg" width="15000" height="15000"/>'
    with pytest.raises(UnsupportedFileError):
        load_image(svg)
    big = b'<svg xmlns="http://www.w3.org/2000/svg" width="5000" height="5000"><rect width="10" height="10"/></svg>'
    img, _ = load_image(big)
    assert img.width * img.height <= settings.MAX_ANALYSIS_PIXELS
