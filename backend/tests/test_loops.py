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
from agent.schemas import ComposeRequest, GateVerdict, NeedsCheck, OutfitSet, PlanRequest, PlanSet, Wishes
from tests.conftest import make_image_bytes
from tests.test_agent import BRIEF, PAGES, draft, isolated, rule, strong  # noqa: F401 (fixture)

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
    st.builds(said, st.sampled_from(["style", "vague", "nonsense", "unsafe"]), st.sampled_from(["", "goth", "x"]),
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
            db2.executescript("DELETE FROM briefs; DELETE FROM aliases;")
        style_graph._saver.storage.clear()   # an example Hypothesis abandons midway leaves its paused run
        style_graph._paused.clear()
        showable = []   # rounds that were already good enough to show

        def script(stage):
            if stage == "gate":
                return data.draw(gates, label="gate")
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
            all_pages[0] = all_pages[0] or out is PAGES
            return out

        mp.setattr(Run, "search", search)
        typed = data.draw(st.sampled_from(["goth", "something nice", "90s", "sooooo cute", "2000", "👗👠"]), label="typed")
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
        assert calls.count("extract") <= 2 * styles and len(searches) <= 3 * styles
        assert not style_graph._saver.storage and not style_graph._paused   # nothing left in memory
        assert ends[0]["type"] == "brief" or not any(showable), "had a confirmed brief, returned an error"
        if ends[0]["type"] == "error":   # unsafe, not about clothes after a question, or a service that is down
            assert ends[0]["message"] in (harness.CANT_HELP, stages.NOT_A_STYLE, BUSY.message)
        else:
            rules, note = ends[0]["brief"]["rules"], ends[0]["brief"]["note"]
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
answers = st.lists(st.lists(ids, max_size=5), max_size=4).map(lambda looks: OutfitSet.model_validate(
    {"outfits": [{"name": "L", "why": "", "missing": "", "item_ids": i} for i in looks]}))
checks = st.lists(st.fixed_dictionaries({"outfit": st.integers(-1, 6), "reason": st.just("r"),
                                         "covers": st.lists(ids, max_size=2),
                                         "against": st.lists(ids, max_size=2), "lacks": st.lists(ids, max_size=2)}),
                  max_size=4).flatmap(lambda looks: st.booleans().map(
                      lambda cold: NeedsCheck.model_validate({"cold": cold, "looks": looks})))


@many
@given(garments=wardrobes, needs=st.sampled_from(["", "show my arms"]), said=st.sampled_from(["", "goth, no jeans"]),
       refuses=st.sampled_from([[], ["red"]]), data=st.data(),
       added=st.sampled_from([BUSY, Wishes(wants=[], refuses=[]), Wishes(wants=[], refuses=["red"]), Wishes(wants=["red"], refuses=[])]))
def test_dress_loop_never_loses_a_good_outfit(garments, needs, said, refuses, added, data):
    with pytest.MonkeyPatch.context() as mp:
        req = ComposeRequest.model_validate({"brief": BRIEF | {"refuses": refuses}, "garments": garments, "context": needs,
                                             "said": said})
        if needs and added is not BUSY:   # what they wrote under the brief is newer than the brief
            refuses = [] if added.wants else added.refuses or refuses
        red = {g["id"]: g["category"] for g in garments if refuses and g["colour"] == "red"}
        allowed = {g["category"] for g in garments if g["id"] not in red}
        needed = set() if "onepiece" in allowed or {"top", "bottom"} <= allowed else {"top", "bottom", "onepiece"} - allowed
        first = []

        def script(stage):
            if stage == "wishes":
                return added
            out = data.draw(st.one_of(checks if stage == "needs" else answers, st.just(BUSY)), label=stage)
            if stage == "compose" and out is not BUSY:
                usable = req.model_copy(update={"garments": [g for g in req.garments if g.id not in red or g.category in needed]})
                first.extend(o for o in out.outfits if not stages.outfit_problems(OutfitSet(outfits=[o]), usable))
            return out

        calls = play(mp, script)
        try:
            made = asyncio.run(dress_graph.dress(req)).outfits
        except AgentError:
            made = None
        assert len(calls) <= 5
        cats = {g["category"] for g in garments}
        if "onepiece" in cats or {"top", "bottom"} <= cats:
            assert made or calls[-1] == "compose", "only a model that is down leaves someone with nothing to wear"
        if first:
            assert made, "had a wearable outfit, returned an error"
        if made:
            assert 1 <= len(made) <= 3 and len({frozenset(o.item_ids) for o in made}) == len(made)
            assert not stages.outfit_problems(OutfitSet(outfits=made), req)
            for o in made:   # a refused piece is worn only when no outfit is possible without one, and it says so
                worn = [i for i in o.item_ids if i in red]
                assert all(red[i] in needed for i in worn) and (not worn or "ruled out" in o.why)


# --- Week planner ----------------------------------------------------------

EVENTS = [{"id": f"e{d}", "day": d, "start": "09:00", "end": "17:00", "title": "Work"} for d in range(3)]
plans = st.lists(st.tuples(st.sampled_from(["e0", "e1", "e2", "nope"]), st.lists(ids, max_size=4)), max_size=5).map(
    lambda looks: PlanSet.model_validate({"looks": [{"event_id": e, "item_ids": i, "why": "", "missing": ""}
                                                    for e, i in looks]}))


@many
@given(garments=wardrobes, data=st.data())
def test_plan_never_loses_a_good_look(garments, data):
    with pytest.MonkeyPatch.context() as mp:
        req = PlanRequest.model_validate({"events": EVENTS, "garments": garments})
        kinds = {g.id: g.category for g in req.garments}
        dressed = set()

        def script(stage):
            out = data.draw(st.one_of(plans, st.just(BUSY)), label=stage)
            if out is not BUSY:
                dressed.update(k.event_id for k in out.looks
                               if k.event_id != "nope" and not stages.look_problems(k.item_ids, kinds, ""))
            return out

        calls = play(mp, script)
        try:
            made = asyncio.run(plan.plan_week(req)).looks
        except AgentError:
            made = []
        assert len(calls) <= 2
        assert {k.event_id for k in made} == dressed
        assert len(made) == len(dressed) and all(not stages.look_problems(k.item_ids, kinds, "") for k in made)


# --- Drawing ---------------------------------------------------------------

@many
@given(size=st.tuples(st.integers(1, 1100), st.integers(1, 1100)), box=st.lists(st.integers(-300, 1300), max_size=5))
def test_any_box_leaves_a_photo_that_can_be_drawn_from(size, box):
    photo = (make_image_bytes(size=size), "image/jpeg")
    cut = photos.cut_out(photo, box)
    if cut != photo:
        w, h = Image.open(io.BytesIO(cut[0])).size
        assert max(w, h) >= photos.MIN_CUT and max(w, h) <= 2 * min(w, h) + 1
