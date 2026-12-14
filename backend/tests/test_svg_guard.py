"""SVG <use> amplification is refused before cairo sees it (DEVIATIONS 23)."""

from __future__ import annotations

import time

import pytest

from app.config import settings
from app.services.images import SVG_TOO_COMPLEX, UnsupportedFileError, load_image
from app.services.svg_guard import SvgTooComplex, rendered_element_count

SVG_HEAD = ('<svg xmlns="http://www.w3.org/2000/svg" '
            'xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="100">')


def _use_bomb(levels: int, fan_out: int = 10, attr: str = "href") -> bytes:
    """Each level draws the previous one ``fan_out`` times: fan_out**levels shapes."""
    groups = ['<g id="l0"><rect width="1" height="1"/></g>']
    for i in range(1, levels):
        uses = f'<use {attr}="#l{i - 1}"/>' * fan_out
        groups.append(f'<g id="l{i}">{uses}</g>')
    body = f'<defs>{"".join(groups)}</defs><use {attr}="#l{levels - 1}"/>'
    return f"{SVG_HEAD}{body}</svg>".encode()


@pytest.mark.parametrize("attr", ["href", "xlink:href"])
def test_a_use_bomb_is_refused_in_milliseconds(attr: str) -> None:
    bomb = _use_bomb(9, attr=attr)  # 2 KB asking for 10**8 shapes
    assert len(bomb) < 4096
    t0 = time.perf_counter()
    with pytest.raises(UnsupportedFileError) as info:
        load_image(bomb)
    assert time.perf_counter() - t0 < 1.0
    assert str(info.value) == SVG_TOO_COMPLEX


def test_a_reference_cycle_is_refused() -> None:
    cycle = f'{SVG_HEAD}<g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></svg>'
    with pytest.raises(SvgTooComplex):
        rendered_element_count(cycle.encode(), settings.MAX_SVG_ELEMENTS)


def test_nesting_deeper_than_any_export_is_refused() -> None:
    deep = SVG_HEAD + "<g>" * 5000 + "</g>" * 5000 + "</svg>"
    with pytest.raises(SvgTooComplex):
        rendered_element_count(deep.encode(), settings.MAX_SVG_ELEMENTS)


def test_ordinary_svgs_pass_with_their_true_count() -> None:
    icons = (f'{SVG_HEAD}<defs><g id="icon"><circle r="4"/><path d="M0 0h4"/></g></defs>'
             + '<use href="#icon"/>' * 40 + "</svg>")
    # svg + defs + icon(3) + 40 uses each drawing the 3-element icon again
    assert rendered_element_count(icons.encode(), settings.MAX_SVG_ELEMENTS) == 1 + 1 + 3 + 40 * 4

    flat = SVG_HEAD + '<rect width="1" height="1"/>' * 5000 + "</svg>"
    assert rendered_element_count(flat.encode(), settings.MAX_SVG_ELEMENTS) == 5001


def test_unparseable_svg_is_left_to_the_renderer() -> None:
    assert rendered_element_count(b"<svg><g></svg>", settings.MAX_SVG_ELEMENTS) == 0
