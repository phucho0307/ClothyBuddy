"""Style graph: what the user typed -> a verified style brief.

    guard -> alias -> gate -> (clarify -> gate) -> lookup -> research -> check -> (more -> check) -> finish

It sees only public text, never a wardrobe. It may pause once, at clarify, to
ask the user one question; paused runs live in process memory only and are
dropped after PAUSE_MINUTES. Only a short name for a style ("dark academia") is
ever remembered, never an answer or a personal detail. A brief is only built from rules whose quotes two independent sites contain.
"""

import asyncio
import time
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import TypedDict

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.config import get_stream_writer
from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime
from langgraph.types import Command, interrupt

from agent import knowledge, stages, store
from agent.harness import CANT_HELP, AgentError, Run
from agent.knowledge import domain
from agent.schemas import DraftBrief, Rule, Source, StyleBrief
from config import settings

PAUSE_MINUTES = 15
MAX_RULES = 12
MAX_SHORTCUT_WORDS = 5   # longer texts never repeat, and may say something personal


@dataclass
class Ctx:
    run: Run   # one budget per request; not part of the saved state


class State(TypedDict, total=False):
    typed: str        # what the user first typed
    text: str         # what the gate reads: typed, plus the answer to its question
    asked: bool       # the one question has been asked
    picked: str       # their answer, when it is one of the styles we offered
    question: str
    options: list[str]
    style: str        # standard style name from the gate
    wear: str         # men, women or both, from first launch
    needs: str        # the asker's own details; returned with the brief, never stored
    month: str
    round: int
    sources: list[dict]
    draft: dict
    best: dict        # {"draft", "sources", "confirmed"} of the stronger round
    brief: dict


def _step(text: str) -> None:
    get_stream_writer()({"type": "step", "text": text})


def _rank(style: str, rules: list[Rule]) -> list[Rule]:
    """Most sites first; among equals, the rules people keep."""
    votes = store.feedback(style)
    return sorted(rules, key=lambda r: (-len(r.sources), -votes.get(store.norm(r.text), 0)))


# --- Nodes -----------------------------------------------------------------

async def guard(state: State) -> State:
    if stages.looks_like_junk(state["text"]):
        raise AgentError(stages.NOT_A_STYLE, 422)
    return {"month": datetime.now(timezone.utc).strftime("%B %Y"), "round": 0}


async def alias(state: State) -> Command:
    if not state.get("asked") and (style := store.get_alias(_alias(state))):
        return Command(goto="lookup", update={"style": style})
    return Command(goto="gate")


async def gate(state: State, runtime: Runtime[Ctx]) -> Command:
    _step("Checking")
    verdict = await stages.gate(runtime.context.run, state["text"])
    if verdict.kind in ("vague", "nonsense") and state.get("picked"):   # we offered it, so it is a style
        return Command(goto="lookup", update={"style": state["picked"], "needs": ""})
    if verdict.kind == "style":
        return Command(goto="lookup", update={"style": verdict.style, "needs": verdict.needs})
    if verdict.kind == "unsafe":
        raise AgentError(CANT_HELP, 422)
    if not state.get("asked"):   # vague, or not understood: ask before turning anyone away
        return Command(goto="clarify", update={"question": verdict.question, "options": verdict.options})
    if verdict.kind == "vague":   # "anything", "you pick": then pick the likeliest
        return Command(goto="lookup", update={"style": store.norm(verdict.options[0]), "needs": verdict.needs})
    raise AgentError(stages.NOT_A_STYLE, 422)


async def clarify(state: State) -> State:
    answer = interrupt({"question": state["question"], "options": state["options"]})
    said = f"{state['typed']}. Asked: {state['question']} Answer: {answer}"
    picked = store.norm(answer) if store.norm(answer) in map(store.norm, state["options"]) else ""
    return {"text": _said(said, state.get("wear", "both")), "asked": True, "picked": picked}


async def lookup(state: State) -> Command:
    if cached := store.get_brief(state["style"], state["month"]):
        brief = cached.model_copy(update={"rules": _rank(cached.style, cached.rules),
                                          "needs": state.get("needs", "")})
        return Command(goto=END, update={"brief": brief.model_dump()})
    if not settings.tavily_api_key:
        raise AgentError("Web search isn’t set up. Add TAVILY_API_KEY to backend/.env.", 503)
    return Command(goto="research")


async def _gather(run: Run, style: str, queries: list[str]) -> None:
    """Search, then chunk and store what came back."""
    _step("Searching")
    found = await asyncio.gather(*(run.search(q) for q in queries), return_exceptions=True)
    failed = [f for f in found if isinstance(f, BaseException)]
    if len(failed) == len(queries):   # one search that worked is enough to go on
        raise failed[0]
    pages = list({p["url"]: p for batch in found if batch not in failed for p in batch if p["text"]}.values())
    if pages:
        _step(f"Reading {len(pages)} pages")
        await knowledge.ingest(run, style, pages)


async def research(state: State, runtime: Runtime[Ctx]) -> State:
    run, style, month = runtime.context.run, state["style"], state["month"]
    problem = AgentError(f"Nothing useful came up for “{style}”. Try different words.", 404)
    if not knowledge.has_enough(style):
        try:
            await _gather(run, style, [f"{style} style outfits trend {month}",
                                       f"{style} fashion guide key garments fabrics silhouette"])
        except AgentError as exc:   # pages saved earlier may still be enough
            problem = exc
    else:
        _step("Reading saved research")
    sources = await knowledge.retrieve(run, style)
    if not sources:
        raise problem
    draft = await stages.extract(run, style, month, sources)
    return {"sources": sources, "draft": draft.model_dump(), "round": 1}


async def check(state: State) -> Command:
    draft = DraftBrief.model_validate(state["draft"])
    score = stages.confirmed(stages.check_rules(draft, state["sources"]))
    best = state.get("best")
    if not best or score >= best["confirmed"]:
        best = {"draft": state["draft"], "sources": state["sources"], "confirmed": score}
    # One more round, only if the first didn't settle the pattern.
    if state["round"] == 1 and score < stages.CONFIRMED_TO_CACHE and draft.follow_up_query.strip():
        return Command(goto="more", update={"best": best})
    return Command(goto="finish", update={"best": best})


async def more(state: State, runtime: Runtime[Ctx]) -> State:
    run, style = runtime.context.run, state["style"]
    _step("Checking more")
    try:
        await _gather(run, style, [state["draft"]["follow_up_query"][:200]])
        sources = await knowledge.retrieve(run, style, k=18)
        draft = await stages.extract(run, style, state["month"], sources)
    except AgentError:   # a second round is a bonus: the first one still stands
        return {"round": 2}
    return {"sources": sources, "draft": draft.model_dump(), "round": 2}


async def finish(state: State) -> State:
    style, best = state["style"], state["best"]
    draft, pages = DraftBrief.model_validate(best["draft"]), best["sources"]
    # Never guess: only rules that two independent sites back are shown.
    rules = [r for r in stages.check_rules(draft, pages) if len(r.sources) >= 2]
    if len(rules) < stages.CONFIRMED_TO_SHOW:
        raise AgentError(f"Couldn’t confirm “{style}” from enough sites. Try a better-known name.", 404)
    rules = _rank(style, rules)[:MAX_RULES]
    used = sorted({i for r in rules for i in r.sources})
    renumber = {old: new for new, old in enumerate(used)}
    brief = StyleBrief(
        style=style, month=state["month"], summary=draft.summary[:500], palette=stages.palette(draft),
        rules=[r.model_copy(update={"sources": [renumber[i] for i in r.sources]}) for r in rules],
        sources=[Source(title=pages[i]["title"][:300], url=pages[i]["url"][:2000],
                        domain=domain(pages[i]["url"])) for i in used],
        verified=len(rules) >= stages.CONFIRMED_TO_CACHE,
    )
    if brief.verified:
        store.put_brief(brief)
        # A shortcut past the gate would lose the asker's details, and would turn one person's
        # answer ("something nice" -> goth) into everyone's.
        if not state.get("needs") and not state.get("asked") and len(state["typed"].split()) <= MAX_SHORTCUT_WORDS:
            store.put_alias(_alias(state), style)
    return {"brief": brief.model_copy(update={"needs": state.get("needs", "")}).model_dump()}


def _build():
    g = StateGraph(State, context_schema=Ctx)
    for name, node in [("guard", guard), ("alias", alias), ("gate", gate), ("clarify", clarify),
                       ("lookup", lookup), ("research", research), ("check", check), ("more", more),
                       ("finish", finish)]:
        g.add_node(name, node)
    g.add_edge(START, "guard")
    g.add_edge("guard", "alias")
    g.add_edge("clarify", "gate")
    g.add_edge("research", "check")
    g.add_edge("more", "check")
    g.add_edge("finish", END)
    return g


# alias, gate, lookup and check route themselves with Command(goto=...).
_saver = InMemorySaver()
graph = _build().compile(checkpointer=_saver)
_paused: dict[str, float] = {}   # thread -> when it paused


async def _forget_old() -> None:
    cutoff = time.monotonic() - PAUSE_MINUTES * 60
    for thread in [t for t, at in _paused.items() if at < cutoff]:
        _paused.pop(thread, None)
        await _saver.adelete_thread(thread)


async def _drive(start, thread: str) -> AsyncIterator[dict]:
    config = {"configurable": {"thread_id": thread}}
    paused = False
    try:
        async for mode, chunk in graph.astream(start, config, context=Ctx(Run("style", 16, 90_000)),
                                               stream_mode=["custom", "updates"]):
            if mode == "custom":
                yield chunk
            elif "__interrupt__" in chunk:
                paused = True
                _paused[thread] = time.monotonic()
                yield {"type": "question", "thread": thread, **chunk["__interrupt__"][0].value}
            else:
                for update in chunk.values():
                    if isinstance(update, dict) and "brief" in update:
                        yield {"type": "brief", "brief": update["brief"]}
    finally:
        if not paused:
            _paused.pop(thread, None)
            await _saver.adelete_thread(thread)


def _alias(state: State) -> str:
    """The same words can mean a different style for someone who wears menswear."""
    return f"{stages.GATE_VERSION}|{state.get('wear', 'both')}|{state['typed']}"


def _said(typed: str, wear: str) -> str:
    """What the gate reads: the typed text, plus what the person wears when they said."""
    return typed if wear == "both" else f"{typed}\nWEARS: {stages.WEARS[wear]}"


async def run(typed: str, wear: str = "both") -> AsyncIterator[dict]:
    """Yield steps, then a brief or a question."""
    await _forget_old()
    typed = " ".join(typed.split())
    start = {"typed": typed, "text": _said(typed, wear), "asked": False, "wear": wear}
    async for event in _drive(start, uuid.uuid4().hex):
        yield event


async def answer(thread: str, typed: str, reply: str, wear: str = "both") -> AsyncIterator[dict]:
    """Resume a paused run with the user's answer. If it has expired, start over with
    the answer included, still allowing no second question."""
    await _forget_old()
    reply = " ".join(reply.split())
    if _paused.pop(thread, None) is not None:   # popped, so a double click can't resume it twice
        start = Command(resume=reply)
    else:
        typed = " ".join(typed.split())
        start = {"typed": typed, "text": _said(f"{typed}. Answer: {reply}", wear), "asked": True, "wear": wear}
        thread = uuid.uuid4().hex
    async for event in _drive(start, thread):
        yield event
