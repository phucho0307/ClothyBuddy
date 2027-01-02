"""Typed contracts between the agent's stages. Models fill these; code checks them."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

Category = Literal["top", "bottom", "onepiece", "outerwear", "shoes", "accessory"]
Wear = Literal["men", "women", "both"]   # what the user said they wear, on first launch
Fit = Literal["fitted", "regular", "loose", "none"]
RuleKind = Literal["garment", "colour", "fabric", "silhouette", "accessory", "avoid"]


# --- Tagging ---------------------------------------------------------------

class GarmentTags(BaseModel):
    # Three small questions, not one: a small model asked only "is it one piece?" let through whole outfits, and
    # photos too dark to tell blue from black.
    person: Literal["none", "hand", "worn"] = Field(description=(
        "Whether a person is in the photo. worn: someone wears the piece, or more of them shows than a hand, such as "
        "their torso, legs or feet. A ring or watch on a hand or wrist is worn. hand: only the hand or arm that holds the piece "
        "up. none: nobody. A mannequin, a dress form or a hanger is nobody"))
    photo: Literal["one", "several", "other"] = Field(description=(
        "What is in the photo. one: a single garment, pair of shoes or accessory, also when it is shown twice, front and "
        "back. several: two or more different pieces, such as an outfit or a suit, worn, hanging or laid out, a pile, a "
        "rack or a collage. other: nothing to wear in an outfit, such as furniture, food, an animal, a place or a screen"))
    view: Literal["clear", "dark", "blurry", "far", "cut off"] = Field(description=(
        "How well that piece can be seen. dark: so little light that its real colour is lost. blurry: out of focus, its "
        "edges and fabric smeared. far: so small that its details are lost. cut off: a close-up of one part or of bare "
        "fabric, so its shape is not seen. clear: none of these"))
    category: Category = Field(description="onepiece is a dress or jumpsuit, worn with no bottom. A bodysuit is a top")
    type: str = Field(description="Specific type, e.g. 'pleated midi skirt'")
    colour: str
    fabric: str = Field(description="Best guess, e.g. 'velvet', 'denim'")
    detail: str = Field(description="What else a stylist would want to know, comma separated, under 15 words: neckline, "
                                    "sleeve length, rise or length, pattern, logo or print and whether it is on the "
                                    "back, hardware. Only what it has, never what it lacks")
    # For the page, which puts the photo of a back with that of its front.
    side: Literal["front", "back"] = Field(description="Which side of the piece is seen. front when both are, or when it "
                                                       "has no back")
    fit: Fit = Field(description="How close to the body it is cut: fitted hugs it (slim, skinny, stretch), loose hangs "
                                 "away from it (wide, oversized, baggy, flowing). none for shoes and accessories")
    warmth: Literal["light", "medium", "warm"]


# --- Gate ------------------------------------------------------------------

# Code matches these with clothing labels, so they are English whatever was typed.
Wants = Annotated[list[str], Field(description="Pieces, colours, fabrics or prints they ask to wear, in plain "
                                               "English, 1 to 3 words each. Empty if they named none")]
Refuses = Annotated[list[str], Field(description="Pieces, colours, fabrics or prints they rule out, in plain "
                                                 "English, 1 to 3 words each. Empty if they named none")]


class GateVerdict(BaseModel):
    kind: Literal["style", "open", "vague", "nonsense", "unsafe"]
    # Separate fields, all always answered: in one free-text field, one detail crowded out another,
    # and "muscles" alone didn't say whether to show or hide them.
    show: str = Field(description="Part or quality of their body the clothes should show off, under 6 words, spelled "
                                  "correctly. Wanting clothes for a physique means showing it. Empty if none")
    hide: str = Field(description="Part of their body the clothes should cover or play down, under 6 words. "
                                  "Empty if none")
    body: str = Field(description="Anything else they said about their body, size, age or fit, under 8 words. "
                                  "Empty if nothing, or already in show or hide. Never what a WEARS line says")
    plans: str = Field(description="Weather, activities or other plans the clothes must also work for, besides the "
                                   "main occasion. Under 10 words. Empty if they said nothing")
    wants: Wants
    refuses: Refuses
    style: str = Field(description="For style: the well-known style to research, 1 to 4 lowercase words. Else empty")
    broader: str = Field(description="For style: the best-known style or dress code it falls under, 1 or 2 lowercase "
                                     "words, the same again when it is already that. Else empty")
    question: str = Field(description="For vague: one short question under 10 words. Else empty")
    options: list[str] = Field(description="For vague: 3 likely answers, each a style name of 1 to 3 words. Else empty")

    @property
    def needs(self) -> str:
        parts = (self.show and f"show {self.show}", self.hide and f"hide {self.hide}", self.body, self.plans)
        return "; ".join(part for part in parts if part)


class Wishes(BaseModel):
    """The same two lists, from what someone adds once the brief is there."""
    wants: Wants
    refuses: Refuses


class Seen(BaseModel):
    """What they want to show, and the clothes that would hide it."""
    show: str = Field(description="The parts of their body they want seen, each by its plain name, comma separated. "
                                  "Empty when they ask to show nothing")
    cold: bool = Field(description="Whether SAID, NEEDS or the OCCASION mention cold, freezing, snow, rain or winter")
    covers: list[str] = Field(description="Ids of every garment that hides any of those parts. Empty when show is")


class NeverWorn(BaseModel):
    # Two small questions, not one list: asked for a list, a small model gave "pants" one time and seven kinds the next.
    line: int = Field(description="Number of the line that names it")
    english: str = Field(description="One thing they named, in plain English whatever they typed, 1 to 3 words")
    kinds: list[str] = Field(description="Every kind of piece that it covers, common or not, each by the name shops use "
                                         "and as narrow as what they said. Empty for a colour, fabric, print, detail or "
                                         "fit, and for what is one kind already")
    # Last, because asked first it stopped the model from listing leopard and zebra under animal prints.
    about: Literal["piece", "look"] = Field(description="piece: a kind of clothes, shoes or accessory. look: a colour, "
                                                        "fabric, print, detail or fit, whatever the piece")


class NeverList(BaseModel):
    things: list[NeverWorn] = Field(description="Each thing they named, apart. Empty if they named none")


# --- Research --------------------------------------------------------------

class Evidence(BaseModel):
    source: int = Field(description="Source number")
    quote: str = Field(description="3 to 10 consecutive words copied exactly from that source")


class DraftRule(BaseModel):
    kind: RuleKind
    text: str = Field(description="2 to 4 words, e.g. 'long velvet coat'")
    evidence: list[Evidence]


Named = Annotated[str, Field(max_length=40)]   # a piece, colour or fabric the asker named


class Swatch(BaseModel):
    name: str
    hex: str = Field(description="#rrggbb")


class DraftBrief(BaseModel):
    summary: str = Field(description="What the style is right now, one sentence")
    palette: list[Swatch] = Field(description="3 to 5 colours")
    rules: list[DraftRule] = Field(description="6 to 10 rules")
    follow_up_query: str = Field(description="One search that would fill the biggest gap")


class Rule(BaseModel):
    kind: RuleKind
    text: str = Field(max_length=200)
    sources: list[int] = []


class Source(BaseModel):
    title: str = Field(max_length=300)
    url: str = Field(max_length=2000)
    domain: str = Field(max_length=200)


class StyleBrief(BaseModel):
    style: str = Field(max_length=300)
    month: str = Field(max_length=20)
    summary: str = Field(max_length=500)
    palette: list[Swatch] = Field(max_length=8)
    rules: list[Rule] = Field(max_length=20)
    sources: list[Source] = Field(default=[], max_length=20)
    # The asker's own details from the gate. Per request only: never stored with the shared brief.
    needs: str = Field(default="", max_length=240)
    wants: list[Named] = Field(default=[], max_length=8)
    refuses: list[Named] = Field(default=[], max_length=8)
    # What to tell them when this isn't quite the style they named.
    note: str = Field(default="", max_length=240)
    # Why nobody could read what they typed. It was never checked, so no model may see it later either.
    error: str = Field(default="", max_length=240)
    # True only when code found at least MIN_CONFIRMED rules backed by two sites.
    verified: bool = False


class Shot(BaseModel):
    place: str
    pose: str


class Shoot(BaseModel):
    """How a style is usually photographed, from public pages about it. Only the drawing uses it."""
    camera: str   # first, because the places take their light from it
    mood: str
    shots: list[Shot]


class BriefRequest(BaseModel):
    style: str = Field(min_length=1, max_length=300)   # one emoji is one character
    wear: Wear = "both"


class AnswerRequest(BaseModel):
    """The user's answer to the gate's question. `style` is what they first typed,
    so the run can start over if the paused one has expired."""
    thread: str = Field(max_length=64)
    style: str = Field(min_length=1, max_length=300)
    answer: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    wear: Wear = "both"


class FeedbackRequest(BaseModel):
    """Which rules of a brief the user kept or removed. Public words only."""
    style: str = Field(min_length=2, max_length=80)
    kept: list[Annotated[str, Field(max_length=200)]] = Field(default=[], max_length=20)
    removed: list[Annotated[str, Field(max_length=200)]] = Field(default=[], max_length=20)


# --- Composing -------------------------------------------------------------

class Garment(BaseModel):
    """What the server sees of a wardrobe item: words, never the photo."""
    @field_validator("type", "colour", "fabric", "detail", mode="before")
    @classmethod
    def clip(cls, value, info):
        """A label the tagger made too long is cut, not a reason to refuse the whole wardrobe."""
        longest = cls.model_fields[info.field_name].metadata[0].max_length
        return value[:longest] if isinstance(value, str) else value

    id: str = Field(max_length=40)
    category: Category
    type: str = Field(max_length=80)
    colour: str = Field(max_length=60)
    fabric: str = Field(default="", max_length=60)
    detail: str = Field(default="", max_length=240)   # from every photo of it
    fit: Fit = "none"   # also when it was labelled before fits were
    warmth: Literal["light", "medium", "warm"] = "medium"


class Person(BaseModel):
    """What someone told the app about themselves on first launch. It is kept on their device and comes with each
    request that sees their clothes, never with a search."""
    wear: Wear = "both"
    about: str = Field(default="", max_length=600)   # their answers, a line each
    never: list[Named] = Field(default=[], max_length=80)   # what they never wear, in English like the labels


class Body(BaseModel):
    """What they measured, in cm. It goes with their photo to the drawing server, and is not kept."""
    model_config = ConfigDict(extra="forbid")
    height: int = Field(ge=130, le=220)   # the photo has no scale without it
    shoulders: int | None = Field(default=None, ge=25, le=80)
    chest: int | None = Field(default=None, ge=50, le=180)
    waist: int | None = Field(default=None, ge=40, le=180)
    hips: int | None = Field(default=None, ge=50, le=180)
    back: int | None = Field(default=None, ge=25, le=80)
    inseam: int | None = Field(default=None, ge=50, le=110)


class NeverRequest(BaseModel):
    text: str = Field(min_length=1, max_length=200)


class ComposeRequest(Person):
    brief: StyleBrief
    # The request in the user's own words. Only outfit building sees it; never searched or stored.
    said: str = Field(default="", max_length=400)
    garments: list[Garment] = Field(max_length=200)
    must_wear: list[Annotated[str, Field(max_length=40)]] = Field(default=[], max_length=5)   # ids, for every outfit
    context: str = Field(default="", max_length=240)


class Outfit(BaseModel):
    name: str = Field(description="Plain name, 2 or 3 words")
    why: str = Field(description="How it meets the needs, then the brief, one sentence under 16 words. "
                                 "Never mention missing pieces here")
    item_ids: list[str]
    missing: str = Field(description="The single piece the user lacks that would help most, 2 to 4 words, or empty")


class OutfitSet(BaseModel):
    outfits: list[Outfit]


class Finished(Outfit):
    # Asked on its own: with only a sentence about it in the prompt, small models left accessories out.
    accessories: list[str] = Field(description="Ids of the 1 or 2 accessories from the wardrobe that finish this outfit: the "
                                               "nearest to what people in this style wear, others than in the last outfit. "
                                               "WEARS counts for them too: no pearls, lace or handbag for menswear. Empty "
                                               "only when each would look odd with it")


class FinishedSet(BaseModel):
    outfits: list[Finished]


class Dressed(OutfitSet):
    """What the app gets. Code writes both texts, never a model."""
    note: str = ""    # why the outfits are not quite what was asked
    error: str = ""   # why no model could choose them, so that code had to


class LookCheck(BaseModel):
    outfit: int = Field(description="Outfit number")
    # Asked on its own: inside `against`, coats over what they want to show kept slipping through.
    covers: list[str] = Field(default=[], description="Ids of pieces worn, coats included, that hide what they "
                              "want to show. Empty when they want nothing shown")
    reason: str = Field(description="How this outfit meets or misses the needs, said to the person (\"you\"), "
                                    "under 16 words")
    against: list[str] = Field(description="Ids of pieces worn that work against the needs; empty when none")
    lacks: list[str] = Field(description="Ids of wardrobe pieces the needs make necessary that it lacks; "
                                         "empty when none")


class NeedsCheck(BaseModel):
    cold: bool = Field(default=False, description="Whether SAID, NEEDS or the occasion mention cold, freezing, "
                                                  "snow, rain or winter")
    looks: list[LookCheck] = Field(description="One per outfit")


# --- What to buy -----------------------------------------------------------

class SuggestRequest(ComposeRequest):
    """What the outfits were made from, and what came of it."""
    outfits: list[Outfit] = Field(min_length=1, max_length=5)
    note: str = Field(default="", max_length=2000)   # why they are not quite what was asked


class ToBuy(BaseModel):
    category: Category
    name: str = Field(description="What a shop would call it, 2 to 5 words: colour, fabric if it matters, type")
    fabric: str = Field(description="What it is mostly made of")
    instead: str = Field(description="Id of a garment they own that already does this job in these outfits, so that they can do "
                                     "without buying. Empty when none does")
    goes_with: list[str] = Field(description="Ids of every garment they own that it looks good with, up to 10: tops, trousers and "
                                             "shoes alike")
    why: str = Field(description="When they would wear it and with what: the weather or place, and what goes under, over or beside "
                                 "it. One plain sentence under 12 words, said to the person (\"you\"). No praise, and never that "
                                 "they need it")
    look: str = Field(description="It as an object, for someone who will draw it: colour, fabric, cut, details and how "
                                  "it lies, both shoes of a pair. Never a body or a background. Under 25 words")


class ToBuyList(BaseModel):
    pieces: list[ToBuy]


Part = Literal["arms", "chest", "back", "waist", "legs", "neck"]


class Weighed(BaseModel):
    """A piece as someone who did not suggest it sees it: whoever did calls a velvet blazer something for every week."""
    piece: str = Field(description="Its id")
    hides: list[Part] = Field(description="Parts of the body nobody can make out while it is worn: under its sleeves, or under "
                                          "loose, thick or stiff cloth. Not what thin, close cloth follows. Trousers and "
                                          "skirts: only legs. Empty for shoes and accessories")
    limits: str = Field(description="What keeps it in the wardrobe on most days: its colour, shine, print, shape, care or "
                                    "weather, under 8 words. Empty when nothing does")
    wear: Literal["most weeks", "now and then", "once or twice a year"]


class Weighing(BaseModel):
    pieces: list[Weighed]
    show: list[Part] = Field(description="Parts of their own body that SAID or NEEDS ask in so many words to have seen, or what is "
                                         "on them, such as a tattoo. Muscles or a build: arms, chest and back. Empty when they "
                                         "only name a style, a place, plans or weather")


# --- Drawing ---------------------------------------------------------------

class Box(BaseModel):
    photo: int = Field(description="Photo number")
    box_2d: list[int] = Field(description="ymin, xmin, ymax, xmax of the garment, each from 0 to 1000")
    covered_by: int = Field(0, description="Photo number of the garment worn on top of this one, whose sleeves hide its own; 0 if none")
    worn: str = Field("", description="How they wear it with the others")


class Boxes(BaseModel):
    boxes: list[Box]
    scene: str = ""   # a place to be photographed in
    poses: list[str] = []   # and ways to stand or walk there
    camera: str = ""   # what kind of photo it is


# --- Week plan -------------------------------------------------------------

Clock = Annotated[str, Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]


class PlanEvent(BaseModel):
    """One slot in the user's week, e.g. Monday 09:00-17:00 "Work"."""
    id: str = Field(max_length=40)
    day: int = Field(ge=0, le=6)   # 0 is Monday
    start: Clock
    end: Clock
    title: str = Field(min_length=1, max_length=60)
    note: str = Field(default="", max_length=160)


class PlannedLook(BaseModel):
    event_id: str
    item_ids: list[str]
    why: str = Field(description="Why it suits the event, under 14 words")
    missing: str = Field(description="The one piece the user lacks that would suit this event best, "
                         "2 to 4 words, or empty")


class PlanSet(BaseModel):
    looks: list[PlannedLook]


class Planned(PlanSet):
    """What the app gets. Code writes the rest, never a model."""
    simple: list[str] = []   # the events no model dressed, so that code had to
    note: str = ""           # why there are any
    error: str = ""          # why no model could dress a single one


class PlanRequest(Person):
    events: list[PlanEvent] = Field(min_length=1, max_length=28)
    garments: list[Garment] = Field(max_length=200)
    # Looks the user is keeping; only the other events are dressed, around them.
    keep: list[PlannedLook] = Field(default=[], max_length=28)
    vibe: str = Field(default="", max_length=80)
