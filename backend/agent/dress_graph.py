"""Dress graph: a brief + the user's wardrobe -> checked outfits.

    (read ->) fit -> compose -> check -> (repair ->) finish -> score

It sees the wardrobe, so it has no web access and no checkpointer: its state
lives only for the length of one request. Read asks small models only about words that nobody
read yet: which pieces they name, and which of their clothes would hide what they want to show.

Fit and score are code, matching words with garment labels. Fit takes out what the person refuses,
so no later step has to work for it to stay out, then what hides the part they want to show and what the
style avoids, and sends the model the closest of the rest. Score puts the outfits that follow the brief
best first.

A small model leaves the trousers or shoes out when none suit the occasion. Check adds the closest they
own and asks the model whether another suits better, and a note names the piece they lack.

What the person must wear is in every outfit: one without it counts as broken. When the person gave
needs (show muscles, cold rain...), check also asks the model which outfits go against them. A coat or
accessory it flags is taken off by code; outfits still wrong after repair are dropped.

There are always outfits. When they can't be quite what was asked (only jeans, and "no jeans"), or no
model could choose them, a note says why.
"""

import asyncio
import random
import re
from collections import Counter, defaultdict
from itertools import product
from typing import TypedDict

from langgraph.graph import END, START, StateGraph
from langgraph.types import Command

from agent import stages
from agent.harness import CANT_HELP, AgentError, Run
from agent.schemas import ComposeRequest, Dressed, FinishedSet, Garment, NeedsCheck, Outfit, OutfitSet, Rule, StyleBrief
from config import settings

MAX_PER_CATEGORY = 20  # the model sees at most this many pieces of each kind
BEST_S = 60            # the best model thinks it through first; so far it took up to 22 s, or never answered
COMPOSE_S = 30         # the small models answer in seconds or not at all
TIMEOUT_S = 20         # repair changes little, so it thinks less; someone is waiting
READ_S = 15            # reading the added words must leave time to pick the clothes
OUTFITS = 3            # how many to offer when the wardrobe allows it
STUCK = "The AI got stuck on this one, so these are simple picks."

# Words a rule may use that no garment label does ("neon colours", "loud prints").
FILLER = {"colour", "print", "pattern", "silhouette", "fabric", "material", "fit", "tone", "shade"}
# How people say each fit.
FITS = {"fitted": "fitted tight slim skinny", "loose": "loose baggy oversized relaxed"}
# What some words say about a piece without saying it.
IMPLIED = {"pump": "heel", "stiletto": "heel", "wedg": "heel", "strapless": "bareshoulder", "halter": "bareshoulder"}
# Size words match nothing alone: a long sleeve tee is not a long velvet coat.
WOMENSWEAR = re.compile(r"(?:skirt|dress|gown|heels|pumps)\s*$", re.I)   # the last word: a dress shirt is menswear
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


def _label(g: Garment, fit: bool = False) -> set[str]:
    """Every word of a label. `fit` is for what the person said: a style that avoids tight clothes must not
    take them from someone who wants to show muscles."""
    kind = re.findall(r"[a-z]+", g.type.lower())
    joined = " ".join(a + b for a, b in zip(kind, kind[1:]))   # a mini skirt is a miniskirt too
    said = stages.words(f"{g.type} {g.colour} {g.fabric} {g.detail} {g.category} {FITS.get(g.fit, '') if fit else ''} {joined}")
    return said | {IMPLIED[w] for w in said & IMPLIED.keys()}


def _named(g: Garment, names: list[set[str]], fit: bool = False) -> bool:
    """Only when the label has every word: "athletic shoes" must not rule out leather shoes.
    The model reads the same words and judges the unclear cases."""
    label = _label(g, fit)
    return any(n <= label for n in names)


def _asked(req: ComposeRequest) -> dict[str, Garment]:
    """The clothes they own like the pieces they asked for in words."""
    names = _names(req.brief.wants)
    return {g.id: g for g in req.garments if _named(g, names, fit=True)}


def _refused(req: ComposeRequest) -> set[str]:
    """What the person rules out, by id. What they must wear stays, and so does what they name more closely
    than the refusal: "no black except my black boots"."""
    wants, refuses, out = _names(req.brief.wants), _names(req.brief.refuses), set()
    for g in req.garments:
        label = _label(g, fit=True)
        closer = [w for w in wants if w <= label]
        if g.id not in req.must_wear and any(r <= label and not any(r < w for w in closer) for r in refuses):
            out.add(g.id)
    return out


def refusing(req: ComposeRequest) -> StyleBrief:
    """The brief, which also rules out what they never wear, unless they ask for it now."""
    never = _still(req.never, req.brief.wants)
    return req.brief.model_copy(update={"refuses": [*dict.fromkeys(never + req.brief.refuses)]})


def nothing_else(refuses: list[str], worn: list[Garment], rest: str = "completes an outfit") -> str:
    """Why they get clothes they rule out."""
    said = " or ".join(p for p in refuses if any(_named(g, _names([p]), fit=True) for g in worn))
    return f"You said no {said}, but nothing else you own {rest}."


def _avoided(req: ComposeRequest) -> set[str]:
    """What the style avoids, by id. What the person must wear or asks for stays."""
    avoid = _split(req.brief.rules, _names(req.brief.wants))[1]
    return {g.id for g in req.garments if _named(g, avoid)} - {*req.must_wear, *_asked(req)}


def _lacks(garments: list[Garment], fixed: set[str] = frozenset()) -> set[str]:
    """The kinds still missing for an outfit, or none when one can be made. `fixed`: the kinds of what they
    must wear."""
    kinds = {g.category for g in garments}
    if "bottom" in fixed:   # no dress goes with it
        return {"top"} - kinds
    return set() if "onepiece" in kinds or {"top", "bottom"} <= kinds else {"top", "bottom", "onepiece"} - kinds


def womenswear(req) -> set[str]:
    """The skirts and dresses of someone who wears menswear, by id."""
    return {g.id for g in req.garments if req.wear == "men" and WOMENSWEAR.search(g.type)}


def _without(garments: list[Garment], unwanted: set[str], fixed: set[str]) -> list[Garment]:
    """The garments nobody objects to. A kind that no outfit can be made without is put back."""
    gone = _lacks([g for g in garments if g.id not in unwanted], fixed)
    return [g for g in garments if g.category in gone or g.id not in unwanted]


def _varied(closest: list[Garment], must: list[str]) -> list[Garment]:
    """What they must wear, then one of each type and colour before another of the same, so that when there
    are too many, a drawer of graphic tees doesn't keep out the only shirt."""
    seen, turns = Counter(), []
    for g in closest:
        noun = g.type.lower().strip().rsplit(" ", 1)[-1]
        turns.append((g.id not in must, seen[noun, g.colour], seen[noun]))
        seen.update([noun, (noun, g.colour)])
    return [closest[n] for n in sorted(range(len(closest)), key=turns.__getitem__)]


def _together(req: ComposeRequest) -> list[str]:
    """What they must wear, as far as it can be worn at once: one of each kind but accessories, no bottom
    with a dress, and none without a top to go with it."""
    kind, must = {g.id: g.category for g in req.garments}, []
    for i in dict.fromkeys(req.must_wear):
        worn = {kind[m] for m in must} - {"accessory"}
        if (i in kind and kind[i] not in worn and not {"bottom", "onepiece"} <= worn | {kind[i]}
                and (kind[i] != "bottom" or "top" in kind.values())):
            must.append(i)
    return must


def plain(garments: list[Garment], must_wear: list[str] = [], asked: list[Garment] = []) -> list[Outfit]:
    """Every outfit code can make, first pieces first: each top with each bottom and each dress, with what
    they must wear, shoes, and a layer or accessory they asked for."""
    must = [g for g in garments if g.id in must_wear]
    fixed = {g.category for g in must}
    of = defaultdict(list)
    for g in must + [g for g in garments if g.category not in fixed]:
        of[g.category].append(g)
    cores = [] if "onepiece" in fixed else [[*pair] for pair in product(of["top"], of["bottom"])]
    if "bottom" not in fixed and not ("top" in fixed and cores):   # a top goes over a dress when it has to
        cores += [[dress] for dress in of["onepiece"]]
    layers = [g for g in asked if g.category in {"outerwear", "accessory"} - fixed]
    extras = [*must, *of["shoes"][:1], *layers[:1]]
    return [Outfit(name=" and ".join(g.type for g in core), why="The closest pieces you own.", missing="",
                   item_ids=[*dict.fromkeys(g.id for g in core + extras)][:stages.MAX_PIECES]) for core in cores]


def _plain(req: ComposeRequest) -> list[Outfit]:
    return plain(req.garments, req.must_wear, [*_asked(req).values()])


class Whole(Outfit):
    """An outfit with a piece of every kind it needs."""
    guess: set[str] = set()   # those code added although there were others to choose from


class State(TypedDict, total=False):
    run: Run                 # one budget for the whole request
    req: ComposeRequest      # with the wardrobe trimmed by fit
    prompt: str
    result: OutfitSet
    hides: set[str]          # clothes that hide what they want to show
    off: str                 # which of those the brief names, for the person to read
    problems: list[str]
    against: dict[frozenset, tuple[str, str]] | None   # outfits against the needs -> (fix, reason);
                                                       # None when that check could not run
    notes: list[str]         # why the outfits can't be quite what was asked
    owned: list[Garment]     # all their clothes, also what fit took out
    unowned: list[str]       # pieces they asked for that no label of theirs names
    lacking: str             # the piece a model missed when it left out the top or bottom
    off_style: bool          # nothing they own is what the style asks for
    unmet: bool              # no outfit meets the needs
    error: str               # why no model could choose
    outfits: Dressed


# --- Nodes -----------------------------------------------------------------

async def read(state: State) -> State:
    """What they typed under the brief since the gate read their first text ("no jeans", "neon is fine")
    counts like that text, and outranks it. What they never wear is ruled out too, as the oldest wish of all.
    What hides the part they want to show is found here once, for every outfit."""
    req, run = state["req"], state["run"]
    brief = refusing(req)

    async def ask(stage, question):
        try:
            return await asyncio.wait_for(question, READ_S)
        except (AgentError, TimeoutError):
            run.skipped(stage)   # the model that picks the clothes reads the text too

    added = bool(req.context) and req.context != brief.needs
    new, hides = await asyncio.gather(
        ask("wishes", stages.wishes(run, req.context)) if added else asyncio.sleep(0),
        # The gate writes what they want to show first, so without it there is nothing to ask.
        ask("seen", stages.hiding(run, req)) if added or req.context.startswith("show ") else asyncio.sleep(0))
    if new:
        brief = brief.model_copy(update={"wants": _still(brief.wants, new.refuses) + new.wants,
                                         "refuses": _still(brief.refuses, new.wants) + new.refuses})
    return {"req": req.model_copy(update={"brief": brief}), "hides": hides or set()}


async def fit(state: State) -> State:
    req, owned, notes = state["req"], state["req"].garments, []
    must = _together(req)
    alone = [g.type for g in owned if g.id in req.must_wear and g.category == "bottom"]
    if alone and not any(g.category == "top" for g in owned):
        notes.append(f"You have no top to wear with the {alone[0]} yet, so it’s left out.")
    req, fixed = req.model_copy(update={"must_wear": must}), {g.category for g in owned if g.id in must}

    # What they rule out goes first, by code: no later step has to work for it to stay out. Then skirts and dresses
    # from menswear, what hides the part they want to show, and what the style avoids.
    refused, asked, want = _refused(req), _asked(req), _split(req.brief.rules)[0]
    hides = state["hides"] - {*must, *asked}
    others = womenswear(req) - {*must, *asked}
    kept = owned
    for unwanted in (refused, others, hides, _avoided(req)):
        kept = _without(kept, unwanted, fixed)
    if not want:
        random.shuffle(kept)   # nothing makes a piece the closest: don't offer the same ones every time
    # What they must wear and ask for first, then the best matches, capped per category.
    kept.sort(key=lambda g: (g.id in must, g.id in asked, sum(_match([g], want))), reverse=True)
    trimmed = [g for category in dict.fromkeys(g.category for g in kept)
               for g in _varied([g for g in kept if g.category == category], must)[:MAX_PER_CATEGORY]]
    req = req.model_copy(update={"garments": trimmed})
    # The brief names a denim jacket, they own one, and no outfit will have it: that wants a word.
    pieces, left = _split([r for r in req.brief.rules if r.kind == "garment"])[0], hides - refused - {g.id for g in kept}
    fits = [[g for g in owned if _match([g], [r]) == [1]] for r in pieces]
    off = dict.fromkeys(g.type for fit in fits if {g.id for g in fit} <= left for g in fit)

    forced = [g for g in trimmed if g.id in refused]
    if forced:
        rest = "completes an outfit" if _lacks([g for g in owned if g.id not in refused]) else "goes with what you must wear"
        notes.append(nothing_else(req.brief.refuses, forced, rest))

    def listed(title: str, garments: list[Garment]) -> str:
        return f"{title}: {', '.join(f'{g.type} ({g.id})' for g in garments)}\n" if garments else ""

    rules = "\n".join(f"- {r.kind}: {r.text}" for r in req.brief.rules)
    wardrobe = "\n".join(map(stages.garment_line, trimmed))
    prompt = (f"SAID: {req.said or 'nothing more'}\nNEEDS: {req.context or 'none'}\nWEARS: {stages.WEARS[req.wear]}\n"
              + stages.about(req, [p for p in req.never if p in req.brief.refuses])
              + listed("MUST WEAR IN EVERY OUTFIT, ABOVE ALL ELSE", [g for g in trimmed if g.id in must])
              + listed("RULED OUT, BUT NO OUTFIT IS POSSIBLE WITHOUT ONE, SO USE IT", forced) + "\n"
              f"BRIEF: {'an ordinary day out' if req.brief.style == stages.SURPRISE else req.brief.style}\n"
              f"{req.brief.summary}\n{rules}\n{stages.surprise(req)}\n"
              f"GARMENTS {stages.GARMENTS}\n{wardrobe}")
    return {"req": req, "prompt": prompt, "notes": notes, "owned": owned, "hides": hides,
            "off": f"No {' or '.join(off)}, because it would hide what you want to show." if off else "",
            "unowned": [p for p in req.brief.wants if _names([p]) and not any(_named(g, _names([p]), fit=True) for g in owned)],
            "off_style": bool(want) and max(_match(owned, [*want, words(req.brief.style) or {""}])) < .5}


async def compose(state: State) -> Command:
    if not (error := state["req"].brief.error):
        try:
            result = await state["run"].ask("compose", [state["prompt"]], FinishedSet, stages.COMPOSE_SYSTEM,
                                            COMPOSE_S, settings.agent_dress_models, careful=BEST_S)
            return Command(goto="check", update={"result": result})
        except AgentError as exc:
            if exc.message == CANT_HELP:   # refused, not down
                raise
            error = exc.message
    state["run"].skipped("compose")
    return Command(goto="finish", update={"result": OutfitSet(outfits=_plain(state["req"])), "error": error,
                                          "notes": [f"{error} {stages.WITHOUT_AI}", *state["notes"]]})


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
    asked = _asked(req)
    theirs = {*req.must_wear, *(asked if len(asked) == 1 else ())}   # their own choice, with nothing else like it
    looks, found = list(result.outfits), {}
    for v in verdict.looks:
        if v.outfit not in outfits:
            continue
        look = looks[v.outfit - 1]
        excused = theirs | (coats & set(v.covers) if coat_weather else set())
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


def _possible(req: ComposeRequest) -> int:
    """How many outfits to expect: up to OUTFITS, fewer from a small wardrobe or around what they must wear."""
    return min(OUTFITS, len(_plain(req)))


def _same_in_all(outfits: list[Outfit], req: ComposeRequest) -> list[str]:
    """The one top, bottom or jacket that every outfit wears, although there are others to choose from
    and it isn't what they asked to wear."""
    if len(outfits) < 2:
        return []
    shared = set.intersection(*(set(o.item_ids) for o in outfits)) - {*req.must_wear, *_asked(req)}
    kinds = Counter(g.category for g in req.garments)
    return [f"Every outfit wears {g.type} ({g.id}): give at least one a different {g.category} that suits the needs "
            "and the occasion, if there is one."
            for g in req.garments if g.id in shared and g.category in ("top", "bottom", "outerwear") and kinds[g.category] > 1]


def _not_asked(result: OutfitSet, req: ComposeRequest) -> list[str]:
    """The outfits with none of the pieces they asked for, although they own some."""
    asked = _asked(req)
    use = " or ".join(f"{g.type} ({g.id})" for g in list(asked.values())[:3])
    return [f"Outfit {n} wears nothing they asked for: use {use}."
            for n, o in enumerate(result.outfits, 1) if asked and not asked.keys() & set(o.item_ids)]


def _gaps(o: Outfit, req: ComposeRequest) -> dict[str, list[Garment]]:
    """The kinds an outfit still needs, with what could fill each: what they must wear, else what they asked
    for, else all they own of it. Empty for what is no outfit at all."""
    kinds, asked, gaps = {g.id: g.category for g in req.garments}, _asked(req), {}
    worn = {kinds.get(i) for i in o.item_ids}
    if None in worn or not worn & {"top", "bottom", "onepiece", "outerwear"}:
        return {}
    for kind in {"shoes"} - worn if "onepiece" in worn else [k for k in ("top", "bottom", "shoes") if k not in worn]:
        if own := [g for g in req.garments if g.category == kind]:
            gaps[kind] = [g for g in own if g.id in req.must_wear] or [g for g in own if g.id in asked] or own
    return gaps


def _whole(result: OutfitSet, req: ComposeRequest) -> tuple[OutfitSet, list[str]]:
    """The outfits, in the same order, each with its accessories and the closest piece of every kind it lacks. Also what
    to ask the model: whether another piece suits better."""
    outfits, ask, used = [], [], Counter()
    extras = {g.id for g in req.garments if g.category == "accessory"}
    for n, o in enumerate(result.outfits, 1):
        ids, guess = [*o.item_ids], set()
        for kind, own in _gaps(o, req).items():
            if len(ids) == stages.MAX_PIECES:
                break
            pick = min(own, key=lambda g: used[g.id])   # the closest first, then another for the next outfit
            used[pick.id] += 1
            ids.append(pick.id)
            if others := ", ".join(f"{g.type} ({g.id})" for g in own if g is not pick):
                guess.add(pick.id)
                ask.append(f"Outfit {n} has no {kind}, so {pick.type} ({pick.id}) was added: change it if one of these "
                           f"suits better: {others}.")
        ids += [i for i in dict.fromkeys(getattr(o, "accessories", [])) if i in extras and i not in ids][:max(0, stages.MAX_PIECES - len(ids))]
        outfits.append(Whole(name=o.name, why=o.why, missing=o.missing, item_ids=ids, guess=guess))
    return OutfitSet(outfits=outfits), ask


async def check(state: State) -> Command:
    req, answer = state["req"], state["result"].outfits
    lacking = next((o.missing for o in answer if o.missing and {"top", "bottom"} & _gaps(o, req).keys()), "")
    whole, unsure = _whole(state["result"], req)
    result, against = await _second_look(state, whole)
    problems = stages.outfit_problems(result, req) + unsure + [fix for fix, _ in (against or {}).values()]
    # As they were before the second look: what it took off had a reason to go.
    problems += _same_in_all(_valid(result, req), req) + _not_asked(whole, req)
    if (n := len(_valid(result, req))) < (most := _possible(req)):
        problems.append(f"Only {n} of {most} outfits are usable; the wardrobe can make {most} different ones.")
    return Command(goto="repair" if problems else "finish", update={
        "result": result, "problems": problems, "against": against, "lacking": lacking})


async def repair(state: State) -> State:
    """Ask once for better outfits. The first ones stay in the pool, so repair can only help."""
    first, against = _valid(state["result"], state["req"]), state["against"]
    try:
        fixed = await state["run"].ask(
            "repair",
            [f"{state['prompt']}\n\nYour last answer: {state['result'].model_dump_json()}\n"
             f"Fix these, and return {_possible(state['req'])} outfits, no two alike: "
             f"{' '.join(state['problems'])}"],
            FinishedSet, stages.COMPOSE_SYSTEM, TIMEOUT_S, settings.agent_dress_models)
    except AgentError:
        return {}   # finish makes do with the first answer
    fixed, _ = _whole(fixed, state["req"])
    chosen = {frozenset(o.item_ids) for o in fixed.outfits if not o.guess}   # the model may agree with a guess
    first = [o.model_copy(update={"guess": set()}) if frozenset(o.item_ids) in chosen else o for o in first]
    old = {frozenset(o.item_ids) for o in first}
    new, again = await _second_look(state, OutfitSet(
        outfits=[o for o in _valid(fixed, state["req"]) if frozenset(o.item_ids) not in old]))
    if again is None and against is not None and old - against.keys():
        return {}   # the new ones could not be checked, and some of the first passed: keep to those
    return {"result": OutfitSet(outfits=new.outfits + first), "against": (against or {}) | (again or {})}


async def finish(state: State) -> State:
    """Drop what is still broken, what goes against the needs, and what has nothing they asked for. If
    nothing else is left, show it and say what is wrong with it."""
    notes, good = state["notes"], _valid(state["result"], state["req"])
    if not good:
        notes, good = [*notes, STUCK], _plain(state["req"])
    against, asked = state.get("against") or {}, _asked(state["req"])
    fine = [o for o in good if frozenset(o.item_ids) not in against]
    best = fine or [o.model_copy(update={"why": against[frozenset(o.item_ids)][1]}) for o in good]
    best = [o for o in best if asked.keys() & set(o.item_ids)] or best
    # One that code finished is only for when there are too few, and never beside the model's own way to finish
    # the same clothes.
    sure = [o for o in best if not getattr(o, "guess", None)]
    rest = [o for o in best if getattr(o, "guess", None) and not any({*o.item_ids} - o.guess <= {*s.item_ids} for s in sure)]
    return {"result": OutfitSet(outfits=sure + rest[:max(0, OUTFITS - len(sure))]), "notes": notes,
            "unmet": not fine or all(state["hides"] & {*o.item_ids} for o in good)}


async def score(state: State) -> State:
    """Drop outfits that wear something the style avoids. The rest are all shown, best match first,
    and different before similar."""
    req = state["req"]
    refused, avoided, want = _refused(req), _avoided(req), _split(req.brief.rules)[0]
    by_id = {g.id: g for g in req.garments}
    rated = []
    for o in state["result"].outfits:
        worn = [by_id[i] for i in o.item_ids]
        if forced := " and ".join(g.type for g in worn if g.id in refused):
            o = o.model_copy(update={"why": f"You ruled out {forced}, but nothing else you own completes the outfit."})
        rated.append((o, _match(worn, want), bool(avoided & set(o.item_ids))))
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
    return {"outfits": Dressed(outfits=best, note=" ".join(filter(None, [_note(state), state.get("off")])), error=state.get("error", ""))}


def _note(state: State) -> str:
    """Why the outfits are not quite what was asked, for the person to read. Empty when they are."""
    notes, lacking = state.get("notes", []), state.get("lacking", "")
    # A label may only use another word for it, so the model has to name it as missing too.
    missing = words(" ".join(o.missing for o in state["result"].outfits))
    gone = next((p for p in state.get("unowned", []) if words(p.split()[-1]) & missing), "")
    if not gone and lacking and not any(_named(g, _names([lacking])) for g in state["owned"]):
        gone = lacking[0].lower() + lacking[1:]
    if gone:
        return " ".join([*notes, f"No {gone} in your wardrobe yet, so these are the closest."])
    if not notes and (state.get("unmet") or lacking):
        return "Not quite what you asked, but the closest you own."
    if not notes and state.get("off_style"):
        return f"Nothing you own says {state['req'].brief.style} yet, so these are the closest."
    return " ".join(notes)


def _build():
    g = StateGraph(State)
    for name, node in [("read", read), ("fit", fit), ("compose", compose), ("check", check), ("repair", repair),
                       ("finish", finish), ("score", score)]:
        g.add_node(name, node)
    g.add_edge(START, "read")
    g.add_edge("read", "fit")
    g.add_edge("fit", "compose")
    g.add_edge("repair", "finish")
    g.add_edge("finish", "score")
    g.add_edge("score", END)
    return g


graph = _build().compile()   # no checkpointer: nothing about a wardrobe is kept


async def dress(req: ComposeRequest) -> Dressed:
    if _lacks(req.garments):
        raise AgentError("Add at least a top and a bottom, or a dress, to your wardrobe first.", 422)
    short = stages.short_ids([g.id for g in req.garments])
    own = {s: i for i, s in short.items()}
    req = req.model_copy(update={"garments": [g.model_copy(update={"id": short[g.id]}) for g in req.garments],
                                 "must_wear": [short[i] for i in req.must_wear if i in short]})
    # Even when the best model and the next use up all their time, the last still gets its turn.
    run = Run("compose", 12, 40_000, seconds=2 * BEST_S + COMPOSE_S + 10)
    made = (await graph.ainvoke({"run": run, "req": req}))["outfits"]
    return made.model_copy(update={"outfits": [o.model_copy(update={"item_ids": [own[i] for i in o.item_ids]})
                                               for o in made.outfits]})
