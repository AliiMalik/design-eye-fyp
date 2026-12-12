"""Download headers for files named after user uploads."""

from __future__ import annotations

import re
from urllib.parse import quote


def attachment(stem: str, extension: str) -> dict[str, str]:
    """A Content-Disposition that survives any file name a user can upload.

    Headers are Latin-1, so a design called "设计.png" raised UnicodeEncodeError
    and every download of it -- report, GIF, MP4 -- failed with a 500; a quote
    in the name broke the header's syntax. The plain ``filename`` is an ASCII
    rendering; ``filename*`` (RFC 6266) carries the real name for browsers.
    """
    ascii_stem = re.sub(r"[^A-Za-z0-9._-]+", "-", stem).strip("-.")[:120] or "designeye"
    real = quote(f"{stem[:200]}.{extension}", safe="")
    return {"Content-Disposition":
            f"attachment; filename=\"{ascii_stem}.{extension}\"; filename*=UTF-8''{real}"}
