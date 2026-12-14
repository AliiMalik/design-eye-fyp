"""Upload validation and rasterisation (BUILD.md section 4).

Accepts PNG / JPG / JPEG / WEBP directly, rasterises SVG at 2x and page 1 of a
PDF at 150 DPI. The SDS restricts uploads to SVG/PDF; that is overridden here
because the model consumes raster images -- see docs/DEVIATIONS.md.

Content type is sniffed from the actual bytes. The client-supplied filename and
content-type header are never trusted.
"""

from __future__ import annotations

import io
import logging
import math

from PIL import Image

from app.config import settings
from app.models.domain import AssetFormat
from app.services.svg_guard import SvgTooComplex, check_svg_complexity

logger = logging.getLogger(__name__)

SVG_TOO_COMPLEX = ("This SVG is too complex to render. Export the design as PNG "
                   "and upload that instead.")

SVG_RASTER_SCALE = 2.0
PDF_RASTER_DPI = 150
# A Figma "export frames to PDF" can carry dozens of screens. Cap the fan-out so
# one upload cannot pin a worker for minutes.
MAX_PDF_PAGES = 30
# Every page of a flow is held in memory together before any is stored, so the
# pages share one budget: 30 screens at the single-design limit would be 1.4 GB.
FLOW_PIXEL_BUDGET = 60_000_000
# Pillow's own bomb guard, kept as a backstop. The real limit is
# settings.MAX_DECODE_PIXELS, checked from the header before decoding.
Image.MAX_IMAGE_PIXELS = 200_000_000
# PyMuPDF's native unit: PDF pages are measured in points, 72 to the inch.
_PDF_POINTS_PER_INCH = 72.0


class UnsupportedFileError(ValueError):
    """Raised for any upload we cannot or will not process."""


SUPPORTED_LABEL = "PNG, JPG, JPEG, WEBP, SVG, or PDF"


def sniff_format(data: bytes) -> AssetFormat:
    """Identify the real format from magic bytes. Never trusts the extension."""
    if len(data) < 12:
        raise UnsupportedFileError(f"File is empty or truncated. Supported: {SUPPORTED_LABEL}.")

    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return AssetFormat.PNG
    if data.startswith(b"\xff\xd8\xff"):
        return AssetFormat.JPEG
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return AssetFormat.WEBP
    if data.startswith(b"%PDF"):
        return AssetFormat.PDF

    head = data[:1024].lstrip()
    if head.startswith(b"<?xml") or head.startswith(b"<svg") or b"<svg" in data[:4096].lower():
        return AssetFormat.SVG

    raise UnsupportedFileError(
        f"Invalid file format. Supported formats are {SUPPORTED_LABEL}."
    )


def size_limit_mb(fmt: AssetFormat | None = None) -> int:
    """The ceiling that applies to this format.

    A PDF gets more headroom than an image: a genuine multi-screen export is
    routinely larger than any single mockup, and the PDF is never stored -- only
    the pages rasterised out of it are.
    """
    if fmt == AssetFormat.PDF:
        return max(settings.MAX_PDF_UPLOAD_MB, settings.MAX_UPLOAD_MB)
    return settings.MAX_UPLOAD_MB


def validate_size(data: bytes, fmt: AssetFormat | None = None) -> None:
    """Enforce the upload size ceiling for this format."""
    if not data:
        raise UnsupportedFileError("Uploaded file is empty.")
    limit_mb = size_limit_mb(fmt)
    if len(data) > limit_mb * 1024 * 1024:
        raise UnsupportedFileError(f"File size exceeds {limit_mb}MB limit.")


def _check_dimensions(width: int, height: int) -> None:
    """Refuse a design we cannot analyse. Cheap: callers use header sizes."""
    if min(width, height) > settings.MAX_IMAGE_LONG_SIDE:
        raise UnsupportedFileError(
            f"This design is {width}x{height}, which is too big to "
            f"analyse. Its shorter side needs to be under "
            f"{settings.MAX_IMAGE_LONG_SIDE}px."
        )
    if max(width, height) > settings.MAX_SCROLL_LONG_SIDE:
        raise UnsupportedFileError(
            f"This design is {width}x{height}, which is longer than we "
            f"can analyse. Split it up, or keep the longer side under "
            f"{settings.MAX_SCROLL_LONG_SIDE}px."
        )
    if width * height > settings.MAX_DECODE_PIXELS:
        raise UnsupportedFileError(
            f"This design is {width}x{height} ({width * height / 1e6:.0f} megapixels), "
            f"which is too big to analyse. Keep it under "
            f"{settings.MAX_DECODE_PIXELS // 1_000_000} megapixels -- exporting at 1x "
            f"usually does it."
        )
    if width < 16 or height < 16:
        raise UnsupportedFileError("Image is too small to analyse (minimum 16x16).")


def _fit_scale(width: float, height: float, preferred: float,
               pixel_budget: int | None = None) -> float:
    """The largest scale <= preferred that keeps a render inside every limit."""
    if width <= 0 or height <= 0:
        return preferred
    budget = min(pixel_budget or settings.MAX_ANALYSIS_PIXELS, settings.MAX_ANALYSIS_PIXELS)
    return min(
        preferred,
        math.sqrt(budget / (width * height)),
        settings.MAX_IMAGE_LONG_SIDE / min(width, height),
        settings.MAX_SCROLL_LONG_SIDE / max(width, height),
    )


def _within_analysis_budget(img: Image.Image) -> Image.Image:
    """Scale a decoded design down, aspect kept, so analysis fits in memory."""
    scale = _fit_scale(img.width, img.height, 1.0)
    if scale >= 1.0:
        return img
    size = (max(16, round(img.width * scale)), max(16, round(img.height * scale)))
    logger.info("Scaling %sx%s down to %sx%s for analysis", img.width, img.height, *size)
    return img.resize(size, Image.LANCZOS, reducing_gap=3.0)


class _SvgMeasured(Exception):
    def __init__(self, width: float, height: float) -> None:
        super().__init__()
        self.width, self.height = width, height


def _rasterise_svg(data: bytes) -> Image.Image:
    try:
        check_svg_complexity(data)
    except SvgTooComplex as exc:
        raise UnsupportedFileError(SVG_TOO_COMPLEX) from exc
    try:
        import cairosvg
        from cairosvg.surface import PNGSurface
    except (ImportError, OSError) as exc:  # cairo native libs may be absent
        raise UnsupportedFileError(
            "SVG rasterisation is unavailable on this server. "
            "Export the mockup as PNG and upload that instead."
        ) from exc

    # cairosvg allocates the whole canvas before drawing, from sizes the file
    # declares. Ask it for the size first -- the surface hook fires before any
    # allocation -- so a few bytes declaring 15000x15000 never reach cairo.
    class _Measure(PNGSurface):
        def _create_surface(self, width: float, height: float):  # noqa: ANN202
            raise _SvgMeasured(width, height)

    try:
        _Measure.convert(bytestring=data, scale=1)
    except _SvgMeasured as size:
        width, height = size.width, size.height
    else:  # pragma: no cover - convert always creates a surface
        raise UnsupportedFileError("The SVG has no size.")
    _check_dimensions(math.ceil(width), math.ceil(height))
    scale = _fit_scale(width, height, SVG_RASTER_SCALE)
    png_bytes = cairosvg.svg2png(bytestring=data, scale=scale)
    return Image.open(io.BytesIO(png_bytes)).convert("RGB")


LOCKED_PDF = ("This PDF is password-protected. Save a copy without the password "
              "and upload that.")


def _open_pdf(data: bytes):  # noqa: ANN202 - fitz.Document; fitz is imported lazily
    """Open a PDF, turning every way it can be unreadable into a client error."""
    import fitz

    try:
        doc = fitz.open(stream=data, filetype="pdf")
    except Exception as exc:  # noqa: BLE001 - corrupt bytes are the client's problem
        raise UnsupportedFileError(
            f"The file could not be read as a PDF. Supported: {SUPPORTED_LABEL}.") from exc
    if doc.needs_pass:  # every page call would raise "document closed or encrypted"
        doc.close()
        raise UnsupportedFileError(LOCKED_PDF)
    return doc


def _pdf_pixmap(page, preferred_dpi: float = PDF_RASTER_DPI,  # noqa: ANN001
                pixel_budget: int | None = None) -> Image.Image:
    """Rasterise a PDF page at the highest DPI <= preferred that fits the limits.

    Pages are vector, so a huge one is simply drawn smaller. A 200-inch page
    at 150 DPI would have been a 2.7 GB pixmap.
    """
    rect = page.rect
    width_in = rect.width / _PDF_POINTS_PER_INCH
    height_in = rect.height / _PDF_POINTS_PER_INCH
    dpi = _fit_scale(width_in, height_in, preferred_dpi, pixel_budget)
    pix = page.get_pixmap(dpi=max(1, int(dpi)))
    return Image.open(io.BytesIO(pix.tobytes("png"))).convert("RGB")


def count_pdf_pages(data: bytes) -> int:
    """Page count, or 0 when the bytes are not a readable PDF."""
    try:
        import fitz
    except ImportError:
        return 0
    try:
        doc = fitz.open(stream=data, filetype="pdf")
    except Exception:  # noqa: BLE001 - a malformed PDF is simply not countable
        return 0
    try:
        return int(doc.page_count)
    finally:
        doc.close()


def load_pdf_pages(data: bytes, limit: int = MAX_PDF_PAGES) -> list[Image.Image]:
    """Rasterise every page of a multi-screen PDF, in document order.

    ``load_image`` deliberately returns only page 1 to keep the single-upload
    contract; this is the fan-out path used by batch upload.
    """
    validate_size(data, AssetFormat.PDF)
    try:
        import fitz  # noqa: F401 - PyMuPDF; fail early with a clear message
    except ImportError as exc:
        raise UnsupportedFileError(
            "PDF rasterisation is unavailable on this server. "
            "Export the screens as PNG and upload them individually."
        ) from exc

    doc = _open_pdf(data)
    try:
        if doc.page_count == 0:
            raise UnsupportedFileError("PDF contains no pages.")

        pages: list[Image.Image] = []
        count = min(doc.page_count, limit)
        per_page = FLOW_PIXEL_BUDGET // max(1, count)
        for index in range(count):
            page = _pdf_pixmap(doc.load_page(index), pixel_budget=per_page)

            long_side = max(page.size)
            if long_side > settings.MAX_IMAGE_LONG_SIDE:
                scale = settings.MAX_IMAGE_LONG_SIDE / float(long_side)
                page = page.resize(
                    (max(1, int(page.width * scale)), max(1, int(page.height * scale))),
                    Image.LANCZOS,
                )
            if page.width < 16 or page.height < 16:
                continue  # blank or degenerate page, nothing to analyse
            pages.append(page)

        if not pages:
            raise UnsupportedFileError("No analysable pages found in this PDF.")
        return pages
    finally:
        doc.close()


def _rasterise_pdf(data: bytes) -> Image.Image:
    try:
        import fitz  # noqa: F401 - PyMuPDF; fail early with a clear message
    except ImportError as exc:
        raise UnsupportedFileError(
            "PDF rasterisation is unavailable on this server. "
            "Export the mockup as PNG and upload that instead."
        ) from exc

    doc = _open_pdf(data)
    try:
        if doc.page_count == 0:
            raise UnsupportedFileError("PDF contains no pages.")
        return _pdf_pixmap(doc.load_page(0))
    finally:
        doc.close()


def load_image(data: bytes, fmt: AssetFormat | None = None) -> tuple[Image.Image, AssetFormat]:
    """Validate and decode an upload into a PIL image.

    Returns ``(image, detected_format)``. Raises UnsupportedFileError with a
    client-safe message on anything we cannot process.
    """
    # Sniff before measuring: the ceiling depends on the real format, and the
    # filename is never trusted to tell us what that is.
    if not data:
        raise UnsupportedFileError("Uploaded file is empty.")
    fmt = fmt or sniff_format(data)
    validate_size(data, fmt)

    try:
        if fmt == AssetFormat.SVG:
            img = _rasterise_svg(data)
        elif fmt == AssetFormat.PDF:
            img = _rasterise_pdf(data)
        else:
            img = Image.open(io.BytesIO(data))
            # Opening reads only the header. Refuse oversized designs here,
            # before decoding allocates the full bitmap.
            _check_dimensions(*img.size)
            if fmt == AssetFormat.JPEG and img.width * img.height > settings.MAX_ANALYSIS_PIXELS:
                img.draft("RGB", (img.width // 2, img.height // 2))  # decode at reduced scale
            img.load()
            img = img.convert("RGB")
    except UnsupportedFileError:
        raise
    except Exception as exc:  # noqa: BLE001 - decoder errors become 400s
        logger.warning("Failed to decode upload (format=%s): %s", fmt, exc)
        raise UnsupportedFileError(
            f"The file could not be read as an image. Supported: {SUPPORTED_LABEL}."
        ) from exc

    # Width and length are bounded separately. A scrolling page is legitimately
    # very long, so only its narrow axis is held to the ordinary limit.
    _check_dimensions(*img.size)
    return _within_analysis_budget(img), fmt


def encode_png(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="PNG", optimize=True)
    return buf.getvalue()
