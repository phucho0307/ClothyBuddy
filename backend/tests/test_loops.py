"""Fuzz tests for the agent loops. Hypothesis plays the model, the search and the network:
it returns anything the schemas allow and fails at any point. Whatever happens, a run must
end, stay in budget, and never lose a good answer it already had.

    FUZZ=2000 pytest tests/test_loops.py    # a deeper run than the default"""

import asyncio
import os

import pytest
from hypothesis import HealthCheck, given, settings as fuzz, strategies as st

from agent import dress_graph, knowledge, plan, stages, store, style_graph
from agent.harness import AgentError, Run
from agent.schemas import ComposeRequest, GateVerdict, NeedsCheck, OutfitSet, PlanRequest, PlanSet
from tests.test_agent import BRIEF, PAGES, draft, isolated, rule, strong  # noqa: F401 (fixture)

many = fuzz(max_examples=int(os.environ.get("FUZZ", 100)), deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
BUSY = AgentError("busy", 503)


def play(monkeypatch, script):
    """`script` maps a stage to a function returning its answer or an error. Counts calls."""
    calls = []

    async def ask(self, stage, contents, schema, system, timeout_s=15, models=None):
        calls.append(stage)
        out = script(stage)
        if isinstance(out, Exception):
            raise out
        return out

    monkeypatch.setattr(Run, "ask", ask)
    return calls


# --- Style graph -----------------------------------------------------------

def said(kind, style="", needs="", question="", options=()):
    return GateVerdict(kind=kind, style=style, show="", hide="", body=needs, plans="", question=question, options=list(options))


# Mostly sensible answers, so runs get deep into the loop; the rest is anything the schema allows.
gates = st.one_of(
    st.sampled_from([said("style", "goth"), said("style", "goth", "tall"), said("style", "90s"),
                     said("vague", question="Which?", options=["goth", "y2k"])]),
    st.sampled_from([said("vague", question="Which?", options=["goth", "y2k"]), said("style", "goth")]),
    st.builds(said, st.sampled_from(["style", "vague", "nonsense", "unsafe"]), st.sampled_from(["", "goth", "x"]),
              st.sampled_from(["", "tall"]), st.sampled_from(["", "Which?"]),
              st.lists(st.sampled_from(["", "goth", "y2k"]), max_size=4)))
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
        typed = data.draw(st.sampled_from(["goth", "something nice", "90s", "sooooo cute"]), label="typed")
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
        assert calls.count("gate") <= 2 and calls.count("extract") <= 2 and len(searches) <= 3
        assert not style_graph._saver.storage and not style_graph._paused   # nothing left in memory
        assert ends[0]["type"] == "brief" or not any(showable), "had a confirmed brief, returned an error"
        if ends[0]["type"] == "brief":
            rules = ends[0]["brief"]["rules"]
            assert len(rules) >= stages.CONFIRMED_TO_SHOW and all(len(r["sources"]) >= 2 for r in rules)
            assert not questions or store.get_alias(style_graph._alias({"typed": typed})) is None   # an answer is one person's, not everyone's


# --- Dress graph -----------------------------------------------------------

CATS = ["top", "bottom", "onepiece", "outerwear", "shoes", "accessory"]
wardrobes = st.lists(st.sampled_from(CATS), min_size=1, max_size=9).map(
    lambda cats: [{"id": f"g{n}", "category": c, "type": f"{c} {n}", "colour": "black"} for n, c in enumerate(cats)])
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
       data=st.data())
def test_dress_loop_never_loses_a_good_outfit(garments, needs, said, data):
    with pytest.MonkeyPatch.context() as mp:
        req = ComposeRequest.model_validate({"brief": BRIEF, "garments": garments, "context": needs, "said": said})
        first = []

        def script(stage):
            out = data.draw(st.one_of(checks if stage == "needs" else answers, st.just(BUSY)), label=stage)
            if stage == "compose" and out is not BUSY:
                first.extend(o for o in out.outfits if not stages.outfit_problems(OutfitSet(outfits=[o]), req))
            return out

        calls = play(mp, script)
        try:
            made = asyncio.run(dress_graph.dress(req)).outfits
        except AgentError:
            made = None
        assert len(calls) <= 4
        if first:
            assert made, "had a wearable outfit, returned an error"
        if made:
            assert 1 <= len(made) <= 3 and len({frozenset(o.item_ids) for o in made}) == len(made)
            assert not stages.outfit_problems(OutfitSet(outfits=made), req)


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
