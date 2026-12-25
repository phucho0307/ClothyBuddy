"""Dress graph: a brief + the user's wardrobe -> checked outfits.

    (read ->) fit -> compose -> check -> (repair ->) finish -> score

It sees the wardrobe, so it has no web access and no checkpointer: its state
lives only for the length of one request. Read runs only when the person added words
of their own under the brief: a small model picks out the pieces they name.

Fit and score are code, matching words with garment labels. Fit takes out what the person refuses,
so no later step has to work for it to stay out, then what the style avoids, and sends the model the
closest of the rest. Score puts the outfits that follow the brief best first.

When the person gave needs (show muscles, cold rain...), check also asks the model
which outfits go against them. A coat or accessory it flags is taken off by code; outfits still
wrong after repair are dropped.
"""

import asyncio
from collections import Counter
from collections.abc import Callable
from typing import TypedDict

from langgraph.graph import END, START, StateGraph
from langgraph.types import Command

from agent import stages
from agent.harness import AgentError, Run
from agent.schemas import ComposeRequest, Garment, NeedsCheck, Outfit, OutfitSet, Rule
from config import settings

MAX_PER_CATEGORY = 20  # the model sees at most this many pieces of each kind
COMPOSE_S = 30         # the best model thinks it through first; leaves time for others if it fails
TIMEOUT_S = 20         # repair changes little, so it thinks less; someone is waiting
READ_S = 15            # reading the added words must leave time to pick the clothes
OUTFITS = 3            # how many to offer when the wardrobe allows it

# Words a rule may use that no garment label does ("neon colours", "loud prints").
FILLER = {"colour", "print", "pattern", "silhouette", "fabric", "material", "fit", "tone", "shade"}
# How people say each fit.
FITS = {"fitted": "fitted tight slim skinny", "loose": "loose baggy oversized relaxed"}
# Size words match nothing alone: a long sleeve tee is not a long velvet coat.
SIZES = {"long", "short", "wide", "high", "low", "big", "small", "thick", "thin"}


def words(text: str) -> set[str]:
    return stages.words(text, FILLER)


def _personal(req: ComposeRequest) -> bool:
    """They asked for something beyond the style itself, so it is worth a second look."""
    return bool(req.context or words(req.said) - words(req.brief.style) or not req.said.isascii())


def _garment_words(g: Garment) -> set[str]:
    return words(f"{g.type} {g.colour} {g.fabric} {g.detail}")


def _names(phrases: list[str]) -> list[set[str]]:
    """The words a label must have to be each thing the person named."""
    return [w for p in phrases if (w := words(p) or stages.words(p))]


def _still(earlier: list[str], newer: list[str]) -> list[str]:
    """Earlier wishes, without those that a newer one is about."""
    new = _names(newer)
    return [p for p in earlier if not any(w <= n or n <= w for w in _names([p]) for n in new)]


def _split(rules: list[Rule], asked: list[set[str]] = []) -> tuple[list[set[str]], list[set[str]]]:
    """Words of the wanted and the avoided rules. An avoid rule is lifted only when something the
    person asked for covers all of it: "goth with neon" lifts neon, but comfortable shoes don't
    lift white athletic shoes."""
    want = [stages.words(r.text, FILLER | SIZES) or words(r.text) for r in rules if r.kind != "avoid"]
    avoid = [words(r.text) for r in rules if r.kind == "avoid"]
    return [w for w in want if w], [w for w in avoid if w and not any(w <= a for a in asked)]


def _match(worn: list[Garment], want: list[set[str]]) -> list[float]:
    """How much of each rule its best piece covers: all of "velvet coat" for a velvet coat, half for
    a velvet top."""
    labels = [_garment_words(g) for g in worn]
    return [max(len(r & label) for label in labels) / len(r) for r in want]


def _named(g: Garment, names: list[set[str]], fit: bool = False) -> bool:
    """Only when the label has every word: "athletic shoes" must not rule out leather shoes.
    The model reads the same words and judges the unclear cases. `fit` is for what the person said: a
    style that avoids tight clothes must not take them from someone who wants to show muscles."""
    label = stages.words(f"{g.type} {g.colour} {g.fabric} {g.detail} {g.category} {FITS.get(g.fit, '') if fit else ''}")
    return any(n <= label for n in names)


def _complete(garments: list[Garment]) -> bool:
    cats = {g.category for g in garments}
    return "onepiece" in cats or {"top", "bottom"} <= cats


def _without(garments: list[Garment], unwanted: Callable[[Garment], bool]) -> list[Garment]:
    """The garments nobody objects to. A kind that no outfit can be made without is put back."""
    kept = [g for g in garments if not unwanted(g)]
    if _complete(kept):
        return kept
    gone = {"top", "bottom", "onepiece"} - {g.category for g in kept}
    return [g for g in garments if g.category in gone or not unwanted(g)]


def _varied(closest: list[Garment]) -> list[Garment]:
    """One of each type and colour before another of the same, so that when there are too many, a drawer
    of graphic tees doesn't keep out the only shirt."""
    seen, turns = Counter(), []
    for g in closest:
        noun = g.type.lower().strip().rsplit(" ", 1)[-1]
        turns.append((seen[noun, g.colour], seen[noun]))
        seen.update([noun, (noun, g.colour)])
    return [closest[n] for n in sorted(range(len(closest)), key=turns.__getitem__)]


def _plain_pick(garments: list[Garment]) -> Outfit:
    """The closest pieces that make an outfit, for when the model couldn't name one."""
    closest = {g.category: g.id for g in reversed(garments)}
    wear = ["top", "bottom", "shoes"] if {"top", "bottom"} <= closest.keys() else ["onepiece", "shoes"]
    return Outfit(name="Simple pick", why="The closest pieces you own.", missing="",
                  item_ids=[closest[c] for c in wear if c in closest])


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

async def read(state: State) -> State:
    """What they typed under the brief since the gate read their first text ("no jeans", "neon is fine")
    counts like that text, and outranks it."""
    req = state["req"]
    if not req.context or req.context == req.brief.needs:
        return {}
    try:
        new = await asyncio.wait_for(stages.wishes(state["run"], req.context), READ_S)
    except (AgentError, TimeoutError):
        state["run"].skipped("wishes")
        return {}   # the model that picks the clothes reads the text too
    brief = req.brief.model_copy(update={"wants": _still(req.brief.wants, new.refuses) + new.wants,
                                         "refuses": _still(req.brief.refuses, new.wants) + new.refuses})
    return {"req": req.model_copy(update={"brief": brief})}


async def fit(state: State) -> State:
    req = state["req"]
    # What they rule out goes first, by code: no later step has to work for it to stay out. Then what
    # the style avoids, except the pieces they ask for.
    asked, refused = _names(req.brief.wants), _names(req.brief.refuses)
    want, avoid = _split(req.brief.rules, asked)
    kept = _without(req.garments, lambda g: _named(g, refused, fit=True))
    kept = _without(kept, lambda g: _named(g, avoid) and not _named(g, asked, fit=True))
    # What they ask for first, then the best matches, capped per category.
    kept.sort(key=lambda g: (_named(g, asked, fit=True), sum(_match([g], want))), reverse=True)
    trimmed = [g for category in dict.fromkeys(g.category for g in kept)
               for g in _varied([g for g in kept if g.category == category])[:MAX_PER_CATEGORY]]
    req = req.model_copy(update={"garments": trimmed})

    rules = "\n".join(f"- {r.kind}: {r.text}" for r in req.brief.rules)
    wardrobe = "\n".join(map(stages.garment_line, trimmed))
    forced = ", ".join(f"{g.type} ({g.id})" for g in trimmed if _named(g, refused, fit=True))
    prompt = (f"SAID: {req.said or 'nothing more'}\nNEEDS: {req.context or 'none'}\nWEARS: {stages.WEARS[req.wear]}\n"
              + (f"RULED OUT, BUT NO OUTFIT IS POSSIBLE WITHOUT ONE, SO USE IT: {forced}\n" if forced else "") + "\n"
              f"BRIEF: {req.brief.style}\n{req.brief.summary}\n{rules}\n\n"
              f"GARMENTS {stages.GARMENTS}\n{wardrobe}")
    return {"req": req, "prompt": prompt}


async def compose(state: State) -> State:
    result = await state["run"].ask("compose", [state["prompt"]], OutfitSet, stages.COMPOSE_SYSTEM,
                                    COMPOSE_S, settings.agent_dress_models, careful=True)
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

    looks = "\n".join(f"Outfit {n}: {', '.join(worn)}" for n, worn in outfits.items())
    try:
        verdict = await state["run"].ask(
            "needs", [f"OCCASION: {req.brief.style}\nSAID: {req.said}\nNEEDS: {req.context or 'none'}\n\n{looks}\n\nWARDROBE {stages.GARMENTS}\n"
                      + "\n".join(map(stages.garment_line, req.garments))], NeedsCheck, stages.NEEDS_SYSTEM)
    except AgentError:
        state["run"].skipped("needs")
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


def _same_in_all(outfits: list[Outfit], req: ComposeRequest) -> list[str]:
    """The one top or bottom that every outfit wears, although there are others to choose from
    and it isn't what they asked to wear."""
    if len(outfits) < 2:
        return []
    shared = set.intersection(*(set(o.item_ids) for o in outfits))
    kinds = Counter(g.category for g in req.garments)
    asked = _names(req.brief.wants)
    return [f"Every outfit wears {g.type} ({g.id}): give at least one a different {g.category} that suits the needs "
            "and the occasion, if there is one."
            for g in req.garments if g.id in shared and g.category in ("top", "bottom") and kinds[g.category] > 1
            and not _named(g, asked, fit=True)]


async def check(state: State) -> Command:
    req = state["req"]
    result, against = await _second_look(state, state["result"])
    problems = stages.outfit_problems(result, req) + [fix for fix, _ in (against or {}).values()]
    problems += _same_in_all(_valid(result, req), req)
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
        return {}   # finish makes do with the first answer
    old = {frozenset(o.item_ids) for o in first}
    new, again = await _second_look(state, OutfitSet(
        outfits=[o for o in _valid(fixed, state["req"]) if frozenset(o.item_ids) not in old]))
    if again is None and against is not None and old - against.keys():
        return {}   # the new ones could not be checked, and some of the first passed: keep to those
    return {"result": OutfitSet(outfits=new.outfits + first), "against": (against or {}) | (again or {})}


async def finish(state: State) -> State:
    """Drop what is still broken, and what goes against the needs. If nothing else is left, show it
    and say what is wrong with it."""
    good = _valid(state["result"], state["req"]) or [_plain_pick(state["req"].garments)]
    against = state["against"] or {}
    fine = [o for o in good if frozenset(o.item_ids) not in against]
    return {"result": OutfitSet(outfits=fine or [
        o.model_copy(update={"why": against[frozenset(o.item_ids)][1]}) for o in good])}


async def score(state: State) -> State:
    """Drop outfits that wear something the style avoids. The rest are all shown, best match first,
    and different before similar."""
    req = state["req"]
    asked, refused = _names(req.brief.wants), _names(req.brief.refuses)
    want, avoid = _split(req.brief.rules, asked)
    by_id = {g.id: g for g in req.garments}
    rated = []
    for o in state["result"].outfits:
        worn = [by_id[i] for i in o.item_ids]
        if forced := " and ".join(g.type for g in worn if _named(g, refused, fit=True)):
            o = o.model_copy(update={"why": f"You ruled out {forced}, but nothing else you own completes the outfit."})
        rated.append((o, _match(worn, want), any(_named(g, avoid) and not _named(g, asked, fit=True) for g in worn)))
    kept = [r for r in rated if not r[2]] or rated
    if not any(m >= .5 for _, match, _ in kept for m in match):   # not the style yet: say what would get them closer
        wanted = next((r.text for r in req.brief.rules if r.kind == "garment"), "")
        kept = [(o.model_copy(update={"missing": o.missing or wanted}), m, a) for o, m, a in kept]
    pool, best, worn = [o for o, _, _ in sorted(kept, key=lambda r: -sum(r[1]))], [], Counter()
    while pool and len(best) < OUTFITS:
        # The best match that repeats the least of those already chosen: other shoes don't make a new look.
        core = {id(o): [i for i in o.item_ids if by_id[i].category in ("top", "bottom", "onepiece")] for o in pool}
        best.append(min(pool, key=lambda o: sum(worn[i] for i in core[id(o)]) / len(core[id(o)])))
        pool.remove(best[-1])
        worn.update(core[id(best[-1])])
    return {"outfits": OutfitSet(outfits=best)}


def _build():
    g = StateGraph(State)
    for name, node in [("read", read), ("fit", fit), ("compose", compose), ("check", check), ("repair", repair),
                       ("finish", finish), ("score", score)]:
        g.add_node(name, node)
    g.add_edge(START, "read")
    g.add_edge("read", "fit")
    g.add_edge("fit", "compose")
    g.add_edge("compose", "check")
    g.add_edge("repair", "finish")
    g.add_edge("finish", "score")
    g.add_edge("score", END)
    return g


graph = _build().compile()   # no checkpointer: nothing about a wardrobe is kept


async def dress(req: ComposeRequest) -> OutfitSet:
    if not _complete(req.garments):
        raise AgentError("Add at least a top and a bottom, or a dress, to your wardrobe first.", 422)
    short = stages.short_ids([g.id for g in req.garments])
    own = {s: i for i, s in short.items()}
    req = req.model_copy(update={"garments": [g.model_copy(update={"id": short[g.id]}) for g in req.garments]})
    state = await graph.ainvoke({"run": Run("compose", 12, 40_000, seconds=65), "req": req})
    return OutfitSet(outfits=[o.model_copy(update={"item_ids": [own[i] for i in o.item_ids]})
                              for o in state["outfits"].outfits])
