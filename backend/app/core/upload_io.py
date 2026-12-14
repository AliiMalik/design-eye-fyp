"""Bounded reads of uploaded files."""

from __future__ import annotations

from fastapi import UploadFile

_CHUNK = 1024 * 1024


async def read_capped(file: UploadFile, limit_mb: int) -> bytes:
    """Read at most one byte past ``limit_mb`` megabytes.

    A bare ``await file.read()`` pulls the whole spooled upload into memory
    before any size check runs. The request-size middleware already bounds the
    body; this keeps each handler honest on its own ceiling as well. The extra
    byte is what lets the caller's existing size check see "too big" and answer
    with its usual message.
    """
    limit = limit_mb * 1024 * 1024
    parts: list[bytes] = []
    taken = 0
    while taken <= limit:
        chunk = await file.read(min(_CHUNK, limit + 1 - taken))
        if not chunk:
            break
        parts.append(chunk)
        taken += len(chunk)
    return b"".join(parts)
