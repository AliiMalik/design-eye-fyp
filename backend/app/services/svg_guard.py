"""Refuse SVGs whose ``<use>`` references multiply into an unbounded drawing.

A ``<use>`` draws another element again, and that element may itself be a
group of ``<use>`` elements. Ten references per level, nine levels deep, is a
2 KB file that asks for a hundred million shapes. cairosvg 2.7 rendered every
one of them; 2.9 stops at 100,000, which still cost about 30 s of CPU per
upload in a measurement on this project's SVG path. One account can upload
dozens a minute, so the shape count is checked here first, in milliseconds,
before cairo is involved.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET

from app.config import settings

_HREF_ATTRS = ("href", "{http://www.w3.org/1999/xlink}href")


class SvgTooComplex(Exception):
    """The drawing expands past settings.MAX_SVG_ELEMENTS."""


def _local_name(tag: object) -> str:
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def rendered_element_count(data: bytes, limit: int) -> int:
    """Elements the renderer would visit, ``<use>`` expansion included.

    Stops counting once ``limit`` is passed, so a hostile file costs no more
    than a legitimate one at the limit. Raises SvgTooComplex for that, and for
    a reference cycle. Returns 0 for anything that does not parse: the
    renderer reports those with its own message.
    """
    try:
        root = ET.fromstring(data)
    except ET.ParseError:
        return 0

    by_id = {el.get("id"): el for el in root.iter() if el.get("id")}
    memo: dict[int, int] = {}
    visiting: set[int] = set()

    def weight(el: ET.Element) -> int:
        key = id(el)
        if key in memo:
            return memo[key]
        if key in visiting:
            raise SvgTooComplex("reference cycle")
        visiting.add(key)
        total = 1 + sum(weight(child) for child in el)
        if _local_name(el.tag) == "use":
            ref = next((el.get(a) for a in _HREF_ATTRS if el.get(a)), "") or ""
            target = by_id.get(ref[1:]) if ref.startswith("#") else None
            if target is not None:
                total += weight(target)
        if total > limit:
            raise SvgTooComplex(f"more than {limit} elements")
        visiting.discard(key)
        memo[key] = total
        return total

    try:
        return weight(root)
    except RecursionError as exc:  # nesting deeper than any real export
        raise SvgTooComplex("nested too deeply") from exc


def check_svg_complexity(data: bytes) -> None:
    rendered_element_count(data, settings.MAX_SVG_ELEMENTS)
