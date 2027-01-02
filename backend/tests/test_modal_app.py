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


SKIN = (150, 105, 80)


def prepared(waist, legs=520, hips=150):
    """Someone as their prepared photo shows them: a white T-shirt, grey trousers, bare arms close to the body."""
    page = Image.new("RGB", (600, 1300), (225, 225, 225))
    draw, x, chin, hip = ImageDraw.Draw(page), 300, 260, 620
    feet = hip + legs
    draw.rectangle((x - 45, 100, x + 45, chin), fill=SKIN)
    draw.rectangle((x - 125, chin, x + 125, 400), fill="white")          # with the sleeves
    for side in (-1, 1):
        inner = side * waist / 2
        left, right = sorted((x + inner, x + inner + side * 38))
        draw.rectangle((left, 400, right, 660), fill=SKIN)
    draw.rectangle((x - waist / 2, 400, x + waist / 2, 600), fill="white")
    draw.rectangle((x - hips / 2, 600, x + hips / 2, feet), fill=(170, 170, 170))
    at = {0: 200, 1: 180, 2: 180, 3: 180, 4: 180, 5: 300, 6: 300, 11: hip, 12: hip, 15: feet - 40, 16: feet - 40}
    return page, [(x + {5: 105, 6: -105}.get(i, 0), at.get(i, 500)) for i in range(17)]


def wide(page, y, colour):
    near = lambda p: max(abs(a - b) for a, b in zip(p, colour)) < 25
    return sum(near(page.getpixel((x, y))) for x in range(page.width))


WHITE = (255, 255, 255)


@pytest.mark.parametrize("waist_cm, wider", [(70, .85), (88, None), (99, 1.1), (150, 1)])   # most, same, some, a mistake
def test_a_waist_is_drawn_as_wide_as_it_was_measured(server, waist_cm, wider):
    page, joints = prepared(waist=216)   # 1040 px for 172 cm and hair: 36 cm of shirt, so a waist of 88
    drawn = server.to_size(page, joints, SURE, {"height": 172, "waist": waist_cm})
    if wider in (None, 1):
        assert drawn is page
        return
    assert wide(drawn, 520, WHITE) / 216 == pytest.approx(wider, abs=.03)
    assert wide(drawn, 520, SKIN) == pytest.approx(76, abs=4)      # the arms only move along
    assert wide(drawn, 200, SKIN) == pytest.approx(91, abs=3)      # the head stays
    assert drawn.size == page.size


@pytest.mark.parametrize("inseam, longer", [(68, .9), (78, 1.07), (100, 1.15)])
def test_legs_are_as_long_as_they_were_measured_for_the_height(server, inseam, longer):
    page, joints = prepared(waist=216, legs=420)
    drawn = server.to_size(page, joints, SURE, {"height": 172, "inseam": inseam})
    trousers = lambda of: sum(max(of.getpixel((300, y))) < 180 and min(of.getpixel((300, y))) > 160 for y in range(of.height))
    assert trousers(drawn) / trousers(page) == pytest.approx(longer, abs=.02)
    assert wide(drawn, 200, SKIN) == pytest.approx(91, abs=3)


@pytest.mark.parametrize("shoulders, wider", [(39, .87), (45, None), (50, 1.11), (90, None)])
def test_shoulders_are_as_broad_as_they_were_measured(server, shoulders, wider):
    page, joints = prepared(waist=216)   # 210 px from joint to joint: 35 cm, so shoulders of 45
    drawn = server.to_size(page, joints, SURE, {"height": 172, "shoulders": shoulders})
    if not wider:
        assert drawn is page
        return
    moved = (wider - 1) * 105   # the sleeves beyond the joints only move along
    assert wide(drawn, 300, WHITE) == pytest.approx(250 + 2 * moved, abs=5)
    assert wide(drawn, 200, SKIN) == pytest.approx(91, abs=3) and wide(drawn, 900, (170,) * 3) == pytest.approx(150, abs=3)


@pytest.mark.parametrize("back, longer", [(40, .91), (44, None), (48, 1.09), (54, 1.15)])
def test_a_back_is_as_long_as_it_was_measured(server, back, longer):
    page, joints = prepared(waist=216)   # 320 px from shoulders to hips: 54 cm, so a back of 44
    drawn = server.to_size(page, joints, SURE, {"height": 172, "back": back})
    if not longer:
        assert drawn is page
        return
    assert drawn.height - page.height == pytest.approx((longer - 1) * 320, abs=6)
    face = lambda of: sum(wide(of, y, SKIN) > 80 and wide(of, y, WHITE) == 0 for y in range(100, 250))
    assert face(drawn) == pytest.approx(face(page), abs=3)   # the head and the legs keep their length
    trousers = lambda of: sum(wide(of, y, (170,) * 3) > 100 for y in range(700, of.height))
    assert trousers(drawn) == pytest.approx(trousers(page) + (longer - 1) * 320, abs=12)   # only further down


def test_longer_legs_are_for_the_back_they_come_with(server):
    page, joints = prepared(waist=216, legs=420)
    tall = [server.to_size(page, joints, SURE, {"height": 172, "inseam": 78, "back": back}).height for back in (39, 50)]
    assert tall[1] - tall[0] > (1.1 - .9) * 320


@pytest.mark.parametrize("body, sure", [({"waist": 70}, SURE), ({"height": 172}, SURE), ({"height": 172, "waist": 70}, SURE[:15] + [-2.0] * 2)])
def test_without_enough_to_go_on_nobody_is_reshaped(server, body, sure):
    page, joints = prepared(waist=216)
    assert server.to_size(page, joints, sure, body) is page


def test_their_own_clothes_are_not_taken_for_the_plain_ones(server):
    """Their prepared photo could not be made: in a dark jumper nothing says where the waist is."""
    page, joints = prepared(waist=216)
    ImageDraw.Draw(page).rectangle((150, 260, 450, 600), fill="navy")
    assert server.to_size(page, joints, SURE, {"height": 172, "waist": 70}) is page


WORN = [{"name": "white shirt", "kind": "top", "under": 2}, {"name": "navy sweater", "kind": "top", "under": 0},
        {"name": "chinos", "kind": "bottom", "under": 0}, {"name": "gold watch", "kind": "accessory", "under": 0}]


def look(server, worn=WORN, missing=(), outside="B", sleeves=("A", "A"), barely=(), layers="B", doubted=()):
    """What is found wrong with a picture where these are missing, and the question about each layer and sleeve is
    answered like this: in the picture, and in the piece's own photo. Of `barely` only a little shows; `doubted` are
    known only beside their own photo."""
    asked = []

    def answer(question, piece=None, beside=False):
        asked.append(question)
        if "outside" in question:
            return outside
        if "How many" in question:
            return layers
        if "sleeves of" in question:
            return sleeves[piece is not None]
        assert beside is ("Image 1" in question)
        unseen = missing if "Under their" in question or beside else (*missing, *barely, *doubted)
        return "B" if any(name in question for name in unseen) else "A"

    return server.amiss(worn, answer), asked


def test_a_good_picture_has_nothing_wrong(server):
    wrong, asked = look(server)
    assert wrong == [] and len(asked) == 7   # the four pieces, which of the two is outside, how many, the sweater's sleeves


@pytest.mark.parametrize("seen, wrong", [
    ({"missing": ["gold watch"]}, [[4, "missing"]]),
    ({"outside": "A"}, [[1, "over"]]),                 # the shirt came out on top
    ({"sleeves": ("C", "A")}, [[2, "sleeves"]]),       # the sweater became a vest
    ({"sleeves": ("C", "C")}, []),                     # and a vest is one in its own photo too
    ({"sleeves": ("D", "A")}, []),                       # a jacket covers them
    ({"sleeves": ("C", "D")}, []),                       # a dress with straps
    ({"missing": ["navy sweater"], "outside": "A", "sleeves": ("C", "A")}, [[2, "missing"]]),   # said once
])
def test_what_is_wrong_with_a_picture_is_found(server, seen, wrong):
    assert look(server, **seen)[0] == wrong


def test_a_collar_is_enough_of_a_shirt_when_nobody_said_it_goes_under(server):
    """Looked for whole, it was "missing" from two good pictures; told so, the third drew it on top of the sweater."""
    unsaid = [{**piece, "under": 0} for piece in WORN]
    assert look(server, unsaid, barely=["white shirt"], sleeves=("C", "A"))[0] == [[2, "sleeves"]]   # the sweater's alone
    assert look(server, unsaid, missing=["white shirt"])[0] == [[1, "missing"]]


def test_a_piece_is_missing_only_after_a_second_look(server):
    """White sneakers on a white floor were "missing" three times, and drawn again for nothing."""
    assert look(server, doubted=["chinos", "gold watch"])[0] == []


def test_clothes_nobody_chose_are_found(server):
    """A white T-shirt came out under a shirt that was worn alone."""
    assert look(server, WORN[1:])[0] == [[1, "extra"]] and look(server, WORN[1:], layers="A")[0] == []
    assert look(server, layers="C")[0] == [[1, "extra"]] and look(server, layers="A")[0] == []   # one may be hidden
    assert look(server, WORN[2:])[0] == []   # no clothes to count


def test_a_sweater_that_went_under_is_not_missing(server):
    assert look(server, barely=["navy sweater"], outside="A")[0] == [[1, "over"]]
