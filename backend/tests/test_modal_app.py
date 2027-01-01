"""The drawing server's own sums. Modal and the models on it are not needed here."""
import sys
from unittest.mock import MagicMock

import pytest
from PIL import Image, ImageDraw


@pytest.fixture
def server(monkeypatch):
    monkeypatch.setitem(sys.modules, "modal", MagicMock())
    monkeypatch.delitem(sys.modules, "modal_app", raising=False)
    import modal_app
    yield modal_app
    sys.modules.pop("modal_app", None)


def someone(head, legs, size=(600, 1200)):
    """A figure on grey with a red head, a green body and blue legs, and where its joints are."""
    page = Image.new("RGB", size, (225, 225, 225))
    draw, top, middle = ImageDraw.Draw(page), 100, size[0] // 2
    chin = top + head
    hips, feet = chin + 350, chin + 350 + legs
    draw.rectangle((middle - head * .35, top, middle + head * .35, chin), fill="red")
    draw.rectangle((middle - 120, chin, middle + 120, hips), fill="green")
    draw.rectangle((middle - 90, hips, middle + 90, feet), fill="blue")
    nose, shoulders = chin - head * .4, chin + head * .4 * .55 / .45
    joints = [(middle, nose)] + [(middle, top + head * .5)] * 4 + [(middle, shoulders)] * 2
    return page, joints + [(middle, hips)] * 6 + [(middle, hips + legs * .5)] * 2 + [(middle, feet - 30)] * 2


def parts(page):
    """Top, chin, hips and feet, and how wide the head and the body are, as drawn."""
    rows = [page.getpixel((page.width // 2, y)) for y in range(page.height)]
    of = lambda strong: [y for y, p in enumerate(rows) if p[strong] > 90 and p[strong] == max(p) and min(p) < 90]
    wide = lambda y: sum(min(page.getpixel((x, y))) < 90 for x in range(page.width))
    red, green, blue = of(0), of(1), of(2)
    return red[0], red[-1], blue[0], blue[-1], wide((red[0] + red[-1]) // 2), wide((green[0] + green[-1]) // 2)


SURE = [9.0] * 17


def test_a_head_made_big_by_a_near_phone_is_put_right(server):
    page, joints = someone(head=200, legs=500)   # 5.3 heads tall
    top, chin, hips, feet, face, body = parts(server.straighten(page, joints, SURE, 100, 1150))
    assert 6.1 < (feet - top) / (chin - top) < 6.6
    assert face / 140 == pytest.approx((chin - top) / 200, abs=.02)   # smaller, not squeezed
    assert body == pytest.approx(240, abs=8)                          # no thinner or wider
    assert 1.05 < (feet - hips) / 500 < 1.11


@pytest.mark.parametrize("why, head, legs, sure", [
    ("already well proportioned", 140, 500, SURE),
    ("legs out of the photo", 200, 500, SURE[:13] + [-3.0] * 4),
    ("sitting", 200, 250, SURE),
])
def test_anyone_else_is_left_as_they_are(server, why, head, legs, sure):
    page, joints = someone(head, legs)
    assert server.straighten(page, joints, sure, 100, 450 + head + legs) is page


def test_it_is_put_right_once_not_again_in_every_picture(server):
    page, joints = someone(head=175, legs=520)   # 6 heads
    once = server.straighten(page, joints, SURE, 100, 1145)
    top, chin, hips, feet, *_ = parts(once)
    again, where = someone(chin - top, feet - hips)
    assert once is not page and server.straighten(again, where, SURE, 100, 450 + chin - top + feet - hips) is again
