"""Fuzz tests for the agent loops. Hypothesis plays the model, the search and the network:
it returns anything the schemas allow and fails at any point. Whatever happens, a run must
end, stay in budget, and never lose a good answer it already had.

    FUZZ=2000 pytest tests/test_loops.py    # a deeper run than the default"""

import asyncio
import io
import os

import pytest
from hypothesis import HealthCheck, given, settings as fuzz, strategies as st
from PIL import Image

from agent import dress_graph, harness, knowledge, photos, plan, stages, store, style_graph
from agent.harness import AgentError, Run
from agent.schemas import ComposeRequest, FinishedSet, GateVerdict, NeedsCheck, OutfitSet, PlanRequest, PlanSet, Seen, Wishes
from tests.conftest import make_image_bytes
from tests.test_agent import BRIEF, GOTH_SHOTS, PAGES, REAL_SHOOT, draft, isolated, rule, strong  # noqa: F401 (fixture)

many = fuzz(max_examples=int(os.environ.get("FUZZ", 100)), deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
BUSY = AgentError("busy", 503)


def play(monkeypatch, script):
    """`script` maps a stage to a function returning its answer or an error. Counts calls."""
    calls = []

    async def ask(self, stage, contents, schema, system, timeout_s=15, models=None, careful=False):
        calls.append(stage)
        out = script(stage)
        if isinstance(out, Exception):
            raise out
        return out

    monkeypatch.setattr(Run, "ask", ask)
    return calls


# --- Style graph -----------------------------------------------------------

def said(kind, style="", needs="", question="", options=(), broader=""):
    return GateVerdict(kind=kind, style=style, broader=broader, show="", hide="", body=needs, plans="", wants=[], refuses=[], question=question, options=list(options))


# Mostly sensible answers, so runs get deep into the loop; the rest is anything the schema allows.
gates = st.one_of(
    st.sampled_from([said("style", "goth"), said("style", "goth", "tall"), said("style", "90s"),
                     said("style", "whimsygoth", broader="goth"), said("style", "goth", broader="goth"),
                     said("vague", question="Which?", options=["goth", "y2k"])]),
    st.sampled_from([said("vague", question="Which?", options=["goth", "y2k"]), said("style", "goth")]),
    st.builds(said, st.sampled_from(["style", "open", "vague", "nonsense", "unsafe"]), st.sampled_from(["", "goth", "x"]),
              st.sampled_from(["", "tall"]), st.sampled_from(["", "Which?"]),
              st.lists(st.sampled_from(["", "goth", "y2k"]), max_size=4), st.sampled_from(["", "goth", "x"])))
nearly = strong(3).model_copy(update={"follow_up_query": "more"})   # enough to show, asks for a second round
drafts = st.sampled_from([strong(), strong(3), strong(2), draft(), draft(follow_up="more"), nearly, nearly, nearly,
                          strong(1).model_copy(update={"follow_up_query": "more"}),
                          draft(rule("Red cape", (0, "nowhere to be found")), follow_up="more")])


def drive(events):
    """Everything a run yields; an AgentError ends it. Any other exception is a bug."""
    async def go():
        out = []
        try:
            async for e in events:
                out.append(e)
        except AgentError as e:
            out.append({"type": "error", "message": e.message})
        return out
    return asyncio.run(go())


@many
@given(data=st.data())
def test_style_loop_always_ends_well(data):
    with pytest.MonkeyPatch.context() as mp:
        with knowledge._connect() as db, store.connect() as db2:   # every example starts with nothing saved
            db.execute("DELETE FROM chunks")
            db.commit()
            db2.executescript("DELETE FROM briefs; DELETE FROM aliases; DELETE FROM shoots;")
        mp.setattr(stages, "shoot", REAL_SHOOT)
        style_graph._saver.storage.clear()   # an example Hypothesis abandons midway leaves its paused run
        style_graph._paused.clear()
        showable = []   # rounds that were already good enough to show
        unread = []     # whether no model could read the text, each time it was asked

        def script(stage):
            if stage == "gate":
                out = data.draw(st.one_of(gates, gates, gates, st.just(BUSY)), label="gate")
                unread.append(out is BUSY)
                return out
            if stage == "shoot":
                return data.draw(st.sampled_from([GOTH_SHOTS, GOTH_SHOTS, GOTH_SHOTS.model_copy(update={"shots": []}), BUSY]), label=stage)
            out = data.draw(st.one_of(drafts, drafts, st.just(BUSY)), label=stage)
            if out is not BUSY:
                showable.append(len(out.rules) >= stages.CONFIRMED_TO_SHOW and all_pages[0])
            return out

        all_pages = [False]   # the first search found both sites the strong drafts quote
        calls = play(mp, script)
        searches = []

        async def search(self, query):
            searches.append(query)
            out = data.draw(st.sampled_from([PAGES, PAGES, PAGES, PAGES[:1], [], BUSY]), label="search")
            if out is BUSY:
                raise BUSY
            all_pages[0] = all_pages[0] or (out is PAGES and "poses" not in query)
            return out

        mp.setattr(Run, "search", search)
        typed = data.draw(st.sampled_from(["goth", "something nice", "90s", "sooooo cute", "2000", "👗👠", "surprise me", "anything nice"]), label="typed")
        got = drive(style_graph.run(typed))
        questions = [e for e in got if e["type"] == "question"]
        assert questions or got[-1].get("message") != stages.NOT_A_STYLE, "turned away without a question"
        if questions:
            reply = data.draw(st.sampled_from([*questions[0]["options"], "no idea", " "]), label="reply")
            assert questions[0]["question"] and len(questions[0]["options"]) >= 2
            got += drive(style_graph.answer(questions[0]["thread"], typed, reply))

        ends = [e for e in got if e["type"] in ("brief", "error")]
        assert len(ends) == 1 and got[-1] is ends[0]
        assert sum(e["type"] == "question" for e in got) <= 1
        styles = 1 + sum("Trying" in e.get("text", "") for e in got)   # a wider one is tried once at most
        assert styles <= 2 and calls.count("gate") <= 2
        assert calls.count("extract") <= 2 * styles and len(searches) <= 4 * styles and calls.count("shoot") <= styles
        assert not style_graph._saver.storage and not style_graph._paused   # nothing left in memory
        assert ends[0]["type"] == "brief" or not any(showable), "had a confirmed brief, returned an error"
        assert (ends[0]["type"] == "brief" and bool(ends[0]["brief"]["error"])) == any(unread)
        if ends[0]["type"] == "error":   # unsafe, or not about clothes after a question. Never a service that is down
            assert ends[0]["message"] in (harness.CANT_HELP, stages.NOT_A_STYLE)
        elif any(unread):   # nobody checked what they typed, so none of it goes any further
            assert ends[0]["brief"] == {**ends[0]["brief"], "style": stages.SIMPLE, "error": BUSY.message, "summary": "",
                                        "rules": [], "needs": "", "wants": [], "refuses": [], "note": "", "verified": False}
        elif ends[0]["brief"]["style"] == stages.SURPRISE:   # the look was left to us: nothing is looked up
            assert not searches and "extract" not in calls and not (questions and reply in questions[0]["options"])
            assert not ends[0]["brief"]["rules"] and not ends[0]["brief"]["note"]
        else:
            rules, note = ends[0]["brief"]["rules"], ends[0]["brief"]["note"]
            assert typed != "surprise me"
            assert all(len(r["sources"]) >= 2 for r in rules)
            thin = len(rules) < stages.CONFIRMED_TO_SHOW
            assert bool(note) == (styles == 2 or thin) and ("your own words" in note) == thin   # and the user is told
            if questions or note:   # an answer is one person's, and a weak round may be bad luck: neither is remembered
                assert store.get_alias(style_graph._alias({"typed": typed})) is None


# --- Dress graph -----------------------------------------------------------

CATS = ["top", "bottom", "onepiece", "outerwear", "shoes", "accessory"]
wardrobes = st.lists(st.tuples(st.sampled_from(CATS), st.sampled_from(["black", "red"])), min_size=1, max_size=9).map(
    lambda pieces: [{"id": f"g{n}", "category": c, "type": f"{c} {n}", "colour": hue} for n, (c, hue) in enumerate(pieces)])
ids = st.sampled_from([*(f"g{n}" for n in range(9)), "ghost"])
def answers(looks):
    return st.tuples(looks, st.sampled_from(["", "red bottom"]), st.lists(ids, max_size=3)).map(lambda out: FinishedSet.model_validate(
        {"outfits": [{"name": "L", "why": "", "missing": out[1], "item_ids": i, "accessories": out[2]} for i in out[0]]}))


anything = answers(st.lists(st.lists(ids, max_size=5), max_size=4))
checks = st.lists(st.fixed_dictionaries({"outfit": st.integers(-1, 6), "reason": st.just("r"),
                                         "covers": st.lists(ids, max_size=2),
                                         "against": st.lists(ids, max_size=2), "lacks": st.lists(ids, max_size=2)}),
                  max_size=4).flatmap(lambda looks: st.booleans().map(
                      lambda cold: NeedsCheck.model_validate({"cold": cold, "looks": looks})))


def cores(garments):
    of = {c: [g["id"] for g in garments if g["category"] == c] for c in CATS}
    return [[t, b] for t in of["top"] for b in of["bottom"]] + [[d] for d in of["onepiece"]]


def sensible(garments, must):
    """Outfits a good model could return, most of them with what the person must wear, some without a top or bottom."""
    extra = [g["id"] for g in garments if g["category"] in ("outerwear", "shoes", "accessory")]
    core = st.tuples(st.sampled_from(cores(garments)), st.sampled_from([0, 0, 0, 1, -1])).map(
        lambda pick: pick[0] if len(pick[0]) == 1 or not pick[1] else pick[0][:pick[1]])
    look = st.tuples(core, st.lists(st.sampled_from(extra), max_size=3) if extra else st.just([]),
                     st.sampled_from([must, must, []])).map(lambda parts: [*dict.fromkeys(sum(parts, []))])
    return answers(st.lists(look, min_size=1, max_size=4))


def finished(look, garments, must):
    """Whether an outfit is good once it has a top, a bottom and shoes, as far as they own them."""
    kinds = {g["id"]: g["category"] for g in garments}
    worn = {kinds.get(i) for i in look}
    if None in worn or not worn & {"top", "bottom", "onepiece", "outerwear"}:
        return False
    for kind in {"shoes"} if "onepiece" in worn else {"top", "bottom", "shoes"}:
        if kind not in worn and (own := sorted((i for i in kinds if kinds[i] == kind), key=lambda i: i not in must)):
            look = [*look, own[0]]
    return not stages.look_problems(look, kinds, "") and {*must} <= {*look}


def possible(garments, must):
    """Whether some outfit with all of `must` can be made of these, by trying every one."""
    kinds = {g["id"]: g["category"] for g in garments}
    return any(not stages.look_problems([*dict.fromkeys(core + must)], kinds, "") for core in cores(garments))


@many
@given(garments=wardrobes, needs=st.sampled_from(["", "show my arms"]), said=st.sampled_from(["", "goth, no jeans"]),
       refuses=st.sampled_from([[], ["red"]]), wants=st.sampled_from([[], ["black"], ["shoes"]]), data=st.data(),
       pressed=st.lists(ids, max_size=5), never=st.sampled_from([[], ["red"]]),
       added=st.sampled_from([BUSY, Wishes(wants=[], refuses=[]), Wishes(wants=[], refuses=["red"]), Wishes(wants=["red"], refuses=[])]),
       seen=st.one_of(st.just(BUSY), st.builds(Seen, show=st.sampled_from(["", "arms"]), cold=st.booleans(), covers=st.lists(ids, max_size=5))))
def test_there_are_always_outfits_that_follow_the_person_or_say_why_not(garments, needs, said, refuses, wants, pressed, never, added, seen, data):
    with pytest.MonkeyPatch.context() as mp:
        req = ComposeRequest.model_validate({"brief": BRIEF | {"refuses": refuses, "wants": wants}, "garments": garments,
                                             "context": needs, "said": said, "must_wear": pressed, "never": never})
        refuses = refuses or never
        if needs and added is not BUSY:   # what they wrote under the brief is newer than the brief
            refuses, wants = [] if added.wants else added.refuses or refuses, wants + added.wants
        must = []
        for i in pressed:   # what they pressed, unless it can't be worn with what they pressed before
            alone = [k for k in must if garments[int(k[1:])]["category"] != "accessory"]
            if i not in must and i in {g["id"] for g in garments} and possible(garments, [*must, i]) and not (
                    garments[int(i[1:])]["category"] == "top" and any(garments[int(k[1:])]["category"] == "top" for k in alone)):
                must.append(i)
        red = {g["id"] for g in garments if refuses and g["colour"] == "red"} - {*must}
        needed = not possible([g for g in garments if g["id"] not in red], must)   # none without a refused piece
        asked = {g["id"] for g in garments if g["id"] not in red and {g["colour"], g["category"]} & {*wants}}
        # What hides the part they want seen, but for a coat in the cold and what they chose themselves.
        kinds = {g["id"]: g["category"] for g in garments}
        hides = set() if not needs or seen is BUSY or not seen.show else {
            i for i in seen.covers if i in kinds and not (seen.cold and kinds[i] == "outerwear")
            and kinds[i] not in ("shoes", "accessory")} - {*must} - asked
        if not possible([g for g in garments if g["id"] not in red | hides], must):
            hides = set()   # they own nothing that shows it
        first, down = [], []

        def script(stage):
            if stage in ("wishes", "seen"):
                return added if stage == "wishes" else seen
            some = [checks, checks] if stage == "needs" else [sensible(garments, must), sensible(garments, must), anything]
            out = data.draw(st.one_of(*some, st.just(BUSY)), label=stage)
            if stage == "compose":
                down.append(out is BUSY)
                first.extend([] if out is BUSY or needed else [
                    o for o in out.outfits if finished(o.item_ids, [g for g in garments if g["id"] not in red | hides], must)])
            return out

        calls = play(mp, script)
        if not possible(garments, []):
            with pytest.raises(AgentError, match="Add at least"):
                asyncio.run(dress_graph.dress(req))
            assert not calls
            return
        res = asyncio.run(dress_graph.dress(req))
        made = res.outfits
        assert len(calls) <= 6
        assert not hides & {i for o in made for i in o.item_ids}, "hid what they want to show"
        assert 1 <= len(made) <= 3 and len({frozenset(o.item_ids) for o in made}) == len(made)
        assert not stages.outfit_problems(OutfitSet(outfits=made), req.model_copy(update={"must_wear": must}))
        assert bool(res.error) == down[0] == ("simple picks without AI" in res.note)
        assert not (first and any(o.why == "The closest pieces you own." for o in made)), "code's pick replaced a good one"
        for o in made:   # a refused piece is worn only when no outfit is possible without one, and it says so
            assert bool(red & {*o.item_ids}) == needed == ("ruled out" in o.why)
        assert needed == ("You said no red" in res.note)
        assert len({bool(asked & {*o.item_ids}) for o in made}) == 1, "some have what they asked for, some don't"
        shoes = {g["id"] for g in garments if g["category"] == "shoes"} - red
        assert not shoes or all(shoes & {*o.item_ids} for o in made), "left the shoes out"
        assert "No red bottom" not in res.note or not {("bottom", "red")} & {(g["category"], g["colour"]) for g in garments}


# --- Week planner ----------------------------------------------------------

EVENTS = [{"id": f"e{d}", "day": d, "start": "09:00", "end": "17:00", "title": "Work"} for d in range(3)]
plans = st.lists(st.tuples(st.sampled_from(["e0", "e1", "e2", "nope"]), st.lists(ids, max_size=4)), max_size=5).map(
    lambda looks: PlanSet.model_validate({"looks": [{"event_id": e, "item_ids": i, "why": "", "missing": ""}
                                                    for e, i in looks]}))


@many
@given(garments=wardrobes, never=st.sampled_from([[], ["red"]]), data=st.data())
def test_plan_dresses_every_event_and_never_loses_a_good_look(garments, never, data):
    with pytest.MonkeyPatch.context() as mp:
        req = PlanRequest.model_validate({"events": EVENTS, "garments": garments, "never": never})
        red = {g["id"] for g in garments if never and g["colour"] == "red"}
        rest = [g for g in garments if g["id"] not in red]
        needed = not possible(rest, [])   # none without what they never wear, so the kinds that are missing come back
        back = {"top", "bottom", "onepiece"} - {g["category"] for g in rest} if needed else set()
        kinds = {g["id"]: g["category"] for g in garments if g["id"] not in red or g["category"] in back}
        dressed, down = set(), []

        def script(stage):
            out = data.draw(st.one_of(plans, plans, st.just(BUSY)), label=stage)
            down.append(out is BUSY)
            if out is not BUSY:
                dressed.update(k.event_id for k in out.looks
                               if k.event_id != "nope" and not stages.look_problems(k.item_ids, kinds, ""))
            return out

        calls = play(mp, script)
        if not possible(garments, []):
            with pytest.raises(AgentError, match="Add at least"):
                asyncio.run(plan.plan_week(req))
            assert not calls
            return
        res = asyncio.run(plan.plan_week(req))
        assert len(calls) <= 2
        assert sorted(k.event_id for k in res.looks) == ["e0", "e1", "e2"]
        assert {*res.simple} == {"e0", "e1", "e2"} - dressed   # code dresses only what no model did
        assert all(not stages.look_problems(k.item_ids, kinds, "") for k in res.looks)
        assert all(bool(red & {*k.item_ids}) == needed for k in res.looks) and needed == ("You said no red" in res.note)
        assert bool(res.note) == bool(res.simple or needed) and bool(res.error) == ("without AI" in res.note)
        assert not down[0] or res.error == BUSY.message


# --- Drawing ---------------------------------------------------------------

@many
@given(size=st.tuples(st.integers(1, 1100), st.integers(1, 1100)), box=st.lists(st.integers(-300, 1300), max_size=5))
def test_any_box_leaves_a_photo_that_can_be_drawn_from(size, box):
    photo = (make_image_bytes(size=size), "image/jpeg")
    cut = photos.cut_out(photo, box)
    if cut != photo:
        w, h = Image.open(io.BytesIO(cut[0])).size
        assert max(w, h) >= photos.MIN_CUT and max(w, h) <= 2 * min(w, h) + 1
