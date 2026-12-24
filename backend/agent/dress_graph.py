"""Dress graph: a brief + the user's wardrobe -> checked outfits.

    fit -> compose -> check -> (repair ->) finish -> score

It sees the wardrobe, so it has no web access and no checkpointer: its state
lives only for the length of one request. Fit and score are code: they match
the brief's rule words against garment words, so the model reads only the
relevant clothes and off-style outfits are dropped before anyone sees them.
When the person gave needs (show muscles, cold rain...), check also asks the model
which outfits go against them, and those still wrong after repair are dropped.
"""

import re
from typing import TypedDict

from langgraph.graph import END, START, StateGraph
from langgraph.types import Command

from agent import stages
from agent.harness import AgentError, Run
from agent.schemas import ComposeRequest, Garment, NeedsCheck, Outfit, OutfitSet, Rule

MAX_PER_CATEGORY = 8   # the model sees at most this many pieces of each kind
MAX_WITH_NEEDS = 20    # more when there are needs: the piece that meets them may not match the brief
OUTFITS = 3            # how many to offer when the wardrobe allows it

# Sites and wardrobe labels name the same thing in different English.
SAME = {"pant": "trouser", "sneaker": "trainer", "gray": "grey", "jumper": "sweater", "pullover": "sweater",
        "jewelry": "jewellery", "tee": "tshirt"}
# Words a rule may use that no garment label does ("neon colours", "loud prints").
FILLER = {"colour", "color", "print", "pattern", "silhouette", "fabric", "material", "fit", "tone", "shade"}


def words(text: str) -> set[str]:
    """A t-shirt is its own word, so a rule about t-shirts never touches a dress shirt."""
    return {SAME.get(w, w) for w in stages.words(re.sub(r"\bt-?\s?shirt", "tshirt", text.lower()))} - FILLER


def _garment_words(g: Garment) -> set[str]:
    return words(f"{g.type} {g.colour} {g.fabric} {g.detail}")


def _split(rules: list[Rule]) -> tuple[list[set[str]], list[set[str]]]:
    want = [words(r.text) for r in rules if r.kind != "avoid"]
    avoid = [words(r.text) for r in rules if r.kind == "avoid"]
    return [w for w in want if w], [w for w in avoid if w]


def _hits(gw: set[str], rule_sets: list[set[str]]) -> int:
    """How many rules these clothes touch: any word in common counts."""
    return sum(bool(gw & r) for r in rule_sets)


def _avoided(g: Garment, avoid: list[set[str]]) -> bool:
    """Only when the label has every word: "athletic shoes" must not rule out leather shoes.
    The model reads the same rule and judges the unclear cases."""
    return any(r <= _garment_words(g) for r in avoid)


class State(TypedDict, total=False):
    run: Run                 # one budget for the whole request
    req: ComposeRequest      # with the wardrobe trimmed by fit
    prompt: str
    result: OutfitSet
    problems: list[str]
    against: dict[frozenset, str]   # outfits that go against the person's needs, and why
    outfits: OutfitSet


# --- Nodes -----------------------------------------------------------------

async def fit(state: State) -> State:
    req = state["req"]
    want, avoid = _split(req.brief.rules)

    def complete(garments: list[Garment]) -> bool:
        cats = {g.category for g in garments}
        return "onepiece" in cats or {"top", "bottom"} <= cats

    if not complete(req.garments):
        raise AgentError("Add at least a top and a bottom, or a dress, to your wardrobe first.", 422)

    scored = [(g, _hits(_garment_words(g), want), _avoided(g, avoid)) for g in req.garments]
    if want and not req.context and not any(h for _, h, _ in scored):   # needs alone are enough to go on
        shown = ", ".join(r.text for r in req.brief.rules if r.kind != "avoid")[:160]
        raise AgentError(f"None of your clothes match {req.brief.style} yet. It’s built on: {shown}.", 422)

    # Drop pieces the style avoids, unless that leaves no complete outfit.
    kept = [s for s in scored if not s[2]]
    if not complete([g for g, _, _ in kept]):
        kept = scored
    # Best matches first, capped per category.
    trimmed, per_cat = [], {}
    most = MAX_WITH_NEEDS if req.context else MAX_PER_CATEGORY
    for g, h, _ in sorted(kept, key=lambda s: -s[1]):
        if per_cat.get(g.category, 0) < most:
            per_cat[g.category] = per_cat.get(g.category, 0) + 1
            trimmed.append(g)
    req = req.model_copy(update={"garments": trimmed})

    rules = "\n".join(f"- {r.kind}: {r.text}" for r in req.brief.rules)
    wardrobe = "\n".join(f"{g.id}|{g.category}|{g.colour} {g.type}|{g.fabric}|{g.detail}|{g.warmth}"
                         for g in trimmed)
    prompt = (f"NEEDS (come first): {req.context or 'none'}\nWEARS: {stages.WEARS[req.wear]}\n\n"
              f"BRIEF: {req.brief.style}\n{req.brief.summary}\n{rules}\n\n"
              f"GARMENTS (id|category|item|fabric|detail|warmth)\n{wardrobe}")
    return {"req": req, "prompt": prompt}


async def compose(state: State) -> State:
    result = await state["run"].ask("compose", [state["prompt"]], OutfitSet, stages.COMPOSE_SYSTEM)
    return {"result": result}


def _can_replace(item: Garment, garments: list[Garment]) -> bool:
    """False for the only top, bottom or shoes the user has: nothing to swap them for."""
    if item.category not in ("top", "bottom", "shoes"):
        return True
    swaps = {item.category} if item.category == "shoes" else {item.category, "onepiece"}
    return any(g.category in swaps and g.id != item.id for g in garments)


async def _needs_problems(state: State, result: OutfitSet) -> dict[frozenset, str]:
    """Outfits that go against the person's needs, and what to change. The brief's rules pull
    hard, so this second look sees the needs and never the brief."""
    req = state["req"]
    by_id = {g.id: g for g in req.garments}
    valid = {frozenset(o.item_ids) for o in _valid(result, req)}
    # Numbered as in the model's own answer, so the repair prompt points at the right one.
    outfits = {n: o.item_ids for n, o in enumerate(result.outfits, 1) if frozenset(o.item_ids) in valid}
    if not req.context or not outfits:
        return {}

    def line(i: str) -> str:
        g = by_id[i]
        return f"{i}|{g.category}|{g.colour} {g.type}|{g.fabric}|{g.detail}|{g.warmth}"

    looks = "\n".join(f"Outfit {n}: {', '.join(worn)}" for n, worn in outfits.items())
    try:
        verdict = await state["run"].ask(
            "needs", [f"NEEDS: {req.context}\n\n{looks}\n\nWARDROBE (id|category|item|fabric|detail|warmth)\n"
                      + "\n".join(map(line, by_id))], NeedsCheck, stages.NEEDS_SYSTEM)
    except AgentError:
        return {}   # a second look is a bonus: never lose good outfits because it failed
    found = {}
    for v in verdict.looks:
        worn = outfits.get(v.outfit, [])
        fix = [f"drop {by_id[i].type} ({i})" for i in v.against
               if i in worn and i in by_id and _can_replace(by_id[i], req.garments)]
        fix += [f"add {by_id[i].type} ({i})" for i in v.lacks if i in by_id and i not in worn]
        if fix:
            found[frozenset(worn)] = f"Outfit {v.outfit}: {', '.join(fix)}. {v.reason}"
    return found


def _valid(result: OutfitSet, req: ComposeRequest) -> list[Outfit]:
    """Complete, distinct outfits made of real garments."""
    good, seen = [], set()
    for o in result.outfits:
        key = frozenset(o.item_ids)
        if key not in seen and not stages.outfit_problems(OutfitSet(outfits=[o]), req):
            seen.add(key)
            good.append(o)
    return good


def _possible(garments: list[Garment]) -> int:
    """How many outfits to expect: up to OUTFITS, fewer from a small wardrobe."""
    cats = [g.category for g in garments]
    return min(OUTFITS, cats.count("top") * cats.count("bottom") + cats.count("onepiece"))


async def check(state: State) -> Command:
    req, result = state["req"], state["result"]
    against = await _needs_problems(state, result)
    problems = stages.outfit_problems(result, req) + list(against.values())
    if (n := len(_valid(result, req))) < (most := _possible(req.garments)):
        problems.append(f"Only {n} of {most} outfits are usable; the wardrobe can make {most} different ones.")
    return Command(goto="repair" if problems else "finish", update={"problems": problems, "against": against})


async def repair(state: State) -> State:
    """Ask once for better outfits. The first ones stay in the pool, so repair can only help."""
    first = _valid(state["result"], state["req"])
    try:
        fixed = await state["run"].ask(
            "repair",
            [f"{state['prompt']}\n\nYour last answer: {state['result'].model_dump_json()}\n"
             f"Fix these, and return {_possible(state['req'].garments)} outfits: {' '.join(state['problems'])}"],
            OutfitSet, stages.COMPOSE_SYSTEM)
    except AgentError:
        if not first:
            raise
        return {}
    old = {frozenset(o.item_ids) for o in first}
    new = [o for o in _valid(fixed, state["req"]) if frozenset(o.item_ids) not in old]
    return {"result": OutfitSet(outfits=new + first),
            "against": state["against"] | await _needs_problems(state, OutfitSet(outfits=new))}


async def finish(state: State) -> State:
    """Drop what is still broken, and what goes against the needs unless nothing else is left."""
    good = _valid(state["result"], state["req"])
    if not good:
        raise AgentError("Couldn't build a complete outfit from these clothes. Try again.")
    fine = [o for o in good if frozenset(o.item_ids) not in state["against"]]
    return {"result": OutfitSet(outfits=fine or good)}


async def score(state: State) -> State:
    """Drop outfits that wear something the style avoids, or that follow no rule when
    others do. Best first, and different before similar."""
    req = state["req"]
    want, avoid = _split(req.brief.rules)
    by_id = {g.id: g for g in req.garments}
    rated = []
    for o in state["result"].outfits:
        worn = [by_id[i] for i in o.item_ids]
        rated.append((o, _hits(set().union(*map(_garment_words, worn)), want), any(_avoided(g, avoid) for g in worn)))
    kept = [r for r in rated if not r[2]] or rated
    if any(h for _, h, _ in kept):
        kept = [r for r in kept if r[1]]
    best, again, seen = [], [], set()
    for o, _, _ in sorted(kept, key=lambda r: -r[1]):
        # Same clothes with other shoes is a weaker third option than a different look.
        core = frozenset(i for i in o.item_ids if by_id[i].category in ("top", "bottom", "onepiece"))
        (again if core in seen else best).append(o)
        seen.add(core)
    return {"outfits": OutfitSet(outfits=(best + again)[:OUTFITS])}


def _build():
    g = StateGraph(State)
    for name, node in [("fit", fit), ("compose", compose), ("check", check), ("repair", repair),
                       ("finish", finish), ("score", score)]:
        g.add_node(name, node)
    g.add_edge(START, "fit")
    g.add_edge("fit", "compose")
    g.add_edge("compose", "check")
    g.add_edge("repair", "finish")
    g.add_edge("finish", "score")
    g.add_edge("score", END)
    return g


graph = _build().compile()   # no checkpointer: nothing about a wardrobe is kept


async def dress(req: ComposeRequest) -> OutfitSet:
    state = await graph.ainvoke({"run": Run("compose", 8, 40_000), "req": req})
    return state["outfits"]
