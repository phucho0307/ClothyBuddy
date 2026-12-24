"""Dress graph: a brief + the user's wardrobe -> checked outfits.

    fit -> compose -> check -> (repair ->) finish -> score

It sees the wardrobe, so it has no web access and no checkpointer: its state
lives only for the length of one request. Fit and score are code: they match
the brief's rule words against garment words, so the model reads only the
relevant clothes and off-style outfits are dropped before anyone sees them.
When the person gave needs (show muscles, cold rain...), check also asks the model
which outfits go against them. A coat or accessory it flags is taken off by code; outfits still
wrong after repair are dropped.
"""

from typing import TypedDict

from langgraph.graph import END, START, StateGraph
from langgraph.types import Command

from agent import stages
from agent.harness import AgentError, Run
from agent.schemas import ComposeRequest, Garment, NeedsCheck, Outfit, OutfitSet, Rule
from config import settings

MAX_PER_CATEGORY = 8   # the model sees at most this many pieces of each kind
MAX_WITH_NEEDS = 20    # more when there are needs: the piece that meets them may not match the brief
TIMEOUT_S = 20         # the best model thinks a little before it answers; someone is waiting
OUTFITS = 3            # how many to offer when the wardrobe allows it

# Words a rule may use that no garment label does ("neon colours", "loud prints").
FILLER = {"colour", "print", "pattern", "silhouette", "fabric", "material", "fit", "tone", "shade"}


def words(text: str) -> set[str]:
    return stages.words(text) - FILLER


def _personal(req: ComposeRequest) -> bool:
    """They asked for something beyond the style itself, so it is worth a second look."""
    return bool(req.context or words(req.said) - words(req.brief.style) or not req.said.isascii())


def _garment_words(g: Garment) -> set[str]:
    return words(f"{g.type} {g.colour} {g.fabric} {g.detail}")


def _split(rules: list[Rule], said: str = "") -> tuple[list[set[str]], list[set[str]]]:
    """Words of the wanted and the avoided rules. An avoid rule about something they mention
    themselves is left to the model: "goth but with neon" outranks a style that avoids neon."""
    want = [words(r.text) for r in rules if r.kind != "avoid"]
    avoid = [words(r.text) for r in rules if r.kind == "avoid"]
    return [w for w in want if w], [w for w in avoid if w and not w & words(said)]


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
    against: dict[frozenset, tuple[str, str]] | None   # outfits against the needs -> (fix, reason);
                                                       # None when that check could not run
    outfits: OutfitSet


# --- Nodes -----------------------------------------------------------------

async def fit(state: State) -> State:
    req = state["req"]
    want, avoid = _split(req.brief.rules, f"{req.said} {req.context}")

    def complete(garments: list[Garment]) -> bool:
        cats = {g.category for g in garments}
        return "onepiece" in cats or {"top", "bottom"} <= cats

    if not complete(req.garments):
        raise AgentError("Add at least a top and a bottom, or a dress, to your wardrobe first.", 422)

    scored = [(g, _hits(_garment_words(g), want), _avoided(g, avoid)) for g in req.garments]

    # Drop pieces the style avoids, unless that leaves no complete outfit.
    kept = [s for s in scored if not s[2]]
    if not complete([g for g, _, _ in kept]):
        kept = scored
    # Best matches first, capped per category.
    trimmed, per_cat = [], {}
    most = MAX_WITH_NEEDS if _personal(req) else MAX_PER_CATEGORY
    for g, h, _ in sorted(kept, key=lambda s: -s[1]):
        if per_cat.get(g.category, 0) < most:
            per_cat[g.category] = per_cat.get(g.category, 0) + 1
            trimmed.append(g)
    req = req.model_copy(update={"garments": trimmed})

    rules = "\n".join(f"- {r.kind}: {r.text}" for r in req.brief.rules)
    wardrobe = "\n".join(f"{g.id}|{g.category}|{g.colour} {g.type}|{g.fabric}|{g.detail}|{g.warmth}"
                         for g in trimmed)
    prompt = (f"SAID: {req.said or 'nothing more'}\nNEEDS: {req.context or 'none'}\nWEARS: {stages.WEARS[req.wear]}\n\n"
              f"BRIEF: {req.brief.style}\n{req.brief.summary}\n{rules}\n\n"
              f"GARMENTS (id|category|item|fabric|detail|warmth)\n{wardrobe}")
    return {"req": req, "prompt": prompt}


async def compose(state: State) -> State:
    result = await state["run"].ask("compose", [state["prompt"]], OutfitSet, stages.COMPOSE_SYSTEM,
                                    TIMEOUT_S, settings.agent_dress_models)
    return {"result": result}


def _can_replace(item: Garment, garments: list[Garment]) -> bool:
    """False for the only top, bottom or shoes the user has: nothing to swap them for."""
    if item.category not in ("top", "bottom", "shoes"):
        return True
    swaps = {item.category} if item.category == "shoes" else {item.category, "onepiece"}
    return any(g.category in swaps and g.id != item.id for g in garments)


async def _second_look(state: State, result: OutfitSet) -> tuple[OutfitSet, dict | None]:
    """The outfits without the coats and accessories that go against the person's needs, and which
    outfits need more than that. The brief's rules pull hard, so this second look sees the needs
    and the occasion, never the rules."""
    req = state["req"]
    by_id = {g.id: g for g in req.garments}
    valid = {frozenset(o.item_ids) for o in _valid(result, req)}
    # Numbered as in the model's own answer, so the repair prompt points at the right one.
    outfits = {n: o.item_ids for n, o in enumerate(result.outfits, 1) if frozenset(o.item_ids) in valid}
    if not _personal(req) or not outfits:
        return result, {}

    def line(i: str) -> str:
        g = by_id[i]
        return f"{i}|{g.category}|{g.colour} {g.type}|{g.fabric}|{g.detail}|{g.warmth}"

    looks = "\n".join(f"Outfit {n}: {', '.join(worn)}" for n, worn in outfits.items())
    try:
        verdict = await state["run"].ask(
            "needs", [f"OCCASION: {req.brief.style}\nSAID: {req.said}\nNEEDS: {req.context or 'none'}\n\n{looks}\n\nWARDROBE (id|category|item|fabric|detail|warmth)\n"
                      + "\n".join(map(line, by_id))], NeedsCheck, stages.NEEDS_SYSTEM)
    except AgentError:
        return result, None   # a second look is a bonus: never lose good outfits because it failed
    # A coat stays on in the cold, even over what they want to show: it comes off indoors. Asking for
    # one on any outfit says the same as `cold`, which the model sometimes forgets to set.
    coats = {g.id for g in req.garments if g.category == "outerwear"}
    coat_weather = verdict.cold or any(coats & set(v.lacks) for v in verdict.looks)
    looks, found = list(result.outfits), {}
    for v in verdict.looks:
        if v.outfit not in outfits:
            continue
        look = looks[v.outfit - 1]
        excused = coats & set(v.covers) if coat_weather else set()
        flagged = [i for i in dict.fromkeys(v.covers + v.against) if i in look.item_ids and i not in excused]
        # An outfit stands without its coat or accessories, so take those off rather than lose it.
        off = {i for i in flagged if by_id[i].category in ("outerwear", "accessory")}
        if off:
            named = any(words(by_id[i].type) & words(look.why) for i in off)
            look = looks[v.outfit - 1] = look.model_copy(update={
                "item_ids": [i for i in look.item_ids if i not in off], "why": "" if named else look.why})
        fix = [f"drop {by_id[i].type} ({i})" for i in flagged if i not in off and _can_replace(by_id[i], req.garments)]
        fix += [f"add {by_id[i].type} ({i})" for i in v.lacks if i in by_id and i not in off and i not in look.item_ids]
        if fix:
            found[frozenset(look.item_ids)] = (f"Outfit {v.outfit}: {', '.join(fix)}. {v.reason}", v.reason)
    return OutfitSet(outfits=looks), found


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
    req = state["req"]
    result, against = await _second_look(state, state["result"])
    problems = stages.outfit_problems(result, req) + [fix for fix, _ in (against or {}).values()]
    if (n := len(_valid(result, req))) < (most := _possible(req.garments)):
        problems.append(f"Only {n} of {most} outfits are usable; the wardrobe can make {most} different ones.")
    return Command(goto="repair" if problems else "finish", update={"result": result, "problems": problems, "against": against})


async def repair(state: State) -> State:
    """Ask once for better outfits. The first ones stay in the pool, so repair can only help."""
    first, against = _valid(state["result"], state["req"]), state["against"]
    try:
        fixed = await state["run"].ask(
            "repair",
            [f"{state['prompt']}\n\nYour last answer: {state['result'].model_dump_json()}\n"
             f"Fix these, and return {_possible(state['req'].garments)} outfits, no two alike: "
             f"{' '.join(state['problems'])}"],
            OutfitSet, stages.COMPOSE_SYSTEM, TIMEOUT_S, settings.agent_dress_models)
    except AgentError:
        if not first:
            raise
        return {}
    old = {frozenset(o.item_ids) for o in first}
    new, again = await _second_look(state, OutfitSet(
        outfits=[o for o in _valid(fixed, state["req"]) if frozenset(o.item_ids) not in old]))
    if again is None and against is not None and old - against.keys():
        return {}   # the new ones could not be checked, and some of the first passed: keep to those
    return {"result": OutfitSet(outfits=new.outfits + first), "against": (against or {}) | (again or {})}


async def finish(state: State) -> State:
    """Drop what is still broken, and what goes against the needs. If nothing else is left, show it
    and say what is wrong with it."""
    good = _valid(state["result"], state["req"])
    if not good:
        raise AgentError("Couldn't build a complete outfit from these clothes. Try again.")
    against = state["against"] or {}
    fine = [o for o in good if frozenset(o.item_ids) not in against]
    return {"result": OutfitSet(outfits=fine or [
        o.model_copy(update={"why": against[frozenset(o.item_ids)][1]}) for o in good])}


async def score(state: State) -> State:
    """Drop outfits that wear something the style avoids, or that follow no rule when others do
    (unless the person asked for something: that outranks the style). Best first, and different
    before similar."""
    req = state["req"]
    want, avoid = _split(req.brief.rules, f"{req.said} {req.context}")
    by_id = {g.id: g for g in req.garments}
    rated = []
    for o in state["result"].outfits:
        worn = [by_id[i] for i in o.item_ids]
        rated.append((o, _hits(set().union(*map(_garment_words, worn)), want), any(_avoided(g, avoid) for g in worn)))
    kept = [r for r in rated if not r[2]] or rated
    if any(h for _, h, _ in kept):
        kept = [r for r in kept if r[1] or _personal(req)]
    else:   # nothing here is the style yet: say what would get them closer
        wanted = next((r.text for r in req.brief.rules if r.kind == "garment"), "")
        kept = [(o.model_copy(update={"missing": o.missing or wanted}), h, a) for o, h, a in kept]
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
    state = await graph.ainvoke({"run": Run("compose", 12, 40_000, seconds=45), "req": req})
    return state["outfits"]
