"""Agent API. No accounts and no user storage: each request carries what it needs."""

import asyncio
import base64
import json
import logging

from fastapi import APIRouter, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import ValidationError
from slowapi import Limiter
from slowapi.util import get_remote_address

from agent import dress_graph, harness, plan, stages, store, style_graph, suggest
from agent.harness import AgentError
from agent.photos import Photo
from agent.schemas import (
    AnswerRequest, Body, BriefRequest, ComposeRequest, Dressed, FeedbackRequest, GarmentTags, NeverRequest, Planned,
    PlanRequest, SuggestRequest,
)

router = APIRouter(prefix="/agent", tags=["agent"])
limiter = Limiter(key_func=get_remote_address)

log = logging.getLogger("agent")

PHOTO_TYPES = {"image/jpeg", "image/png", "image/webp"}
MAX_PHOTO_MB = 10


async def _read(file: UploadFile, label: str) -> Photo:
    data, mime = await file.read(), (file.content_type or "").split(";")[0].strip().lower()
    if mime not in PHOTO_TYPES:
        raise HTTPException(400, f"{label}: use a JPEG, PNG or WebP.")
    if len(data) > MAX_PHOTO_MB * 1024 * 1024:
        raise HTTPException(400, f"{label}: over {MAX_PHOTO_MB} MB.")
    return data, mime


@router.post("/tag", response_model=GarmentTags, response_model_exclude={"person", "photo", "view"})
@limiter.limit("120/hour;400/day")
async def tag(request: Request, image: UploadFile = File(...)):
    data, mime = await _read(image, "Photo")
    try:
        return await stages.tag(data, mime)
    except AgentError as exc:
        raise HTTPException(exc.status, exc.message)


def _stream(events):
    """Newline-delimited JSON, a line for each event."""
    async def lines():
        try:
            async for event in events:
                yield json.dumps(event) + "\n"
        except AgentError as exc:
            yield json.dumps({"type": "error", "message": exc.message}) + "\n"
        except Exception as exc:  # headers are already sent, so report in-band
            log.error("stream failed: %s", type(exc).__name__)
            yield json.dumps({"type": "error", "message": "Something broke. Try again."}) + "\n"

    return StreamingResponse(lines(), media_type="application/x-ndjson")


async def _until_left(request: Request, work):
    """The result of the work, which ends early when the person presses Stop: it must not go on using up calls."""
    task = asyncio.ensure_future(work)
    while not task.done():
        await asyncio.wait({task}, timeout=0.3)
        if not task.done() and await request.is_disconnected():
            task.cancel()
            raise HTTPException(499, "Stopped.")   # nobody is there to read it
    return task.result()


@router.post("/brief")
@limiter.limit("20/hour;60/day")
async def brief(request: Request, body: BriefRequest):
    return _stream(style_graph.run(body.style, body.wear))


@router.post("/answer")
@limiter.limit("20/hour;60/day")
async def answer(request: Request, body: AnswerRequest):
    return _stream(style_graph.answer(body.thread, body.style, body.answer, body.wear))


@router.post("/outfits", response_model=Dressed)
@limiter.limit("30/hour;120/day")
async def outfits(request: Request, body: ComposeRequest):
    knock = asyncio.create_task(harness.wake())
    try:
        return await _until_left(request, dress_graph.dress(body))
    except AgentError as exc:
        raise HTTPException(exc.status, exc.message)
    finally:
        knock.cancel()


@router.post("/never")
@limiter.limit("30/hour;120/day")
async def never(request: Request, body: NeverRequest):
    """What someone typed that they never wear, in any language, as names that code can match with labels."""
    try:
        return {"names": await stages.never(harness.Run("never", 3, 5_000), body.text)}
    except AgentError as exc:
        raise HTTPException(exc.status, exc.message)


@router.post("/suggest")
@limiter.limit("30/hour;120/day")
async def suggest_pieces(request: Request, body: SuggestRequest):
    """What to buy to suit the style better: the pieces in words, then a picture of each as it is drawn."""
    return _stream(suggest.suggest(body))


@router.post("/plan", response_model=Planned)
@limiter.limit("30/hour;120/day")
async def plan_week(request: Request, body: PlanRequest):
    """A week of events -> one outfit each. Words only; nothing is kept."""
    try:
        return await _until_left(request, plan.plan_week(body))
    except AgentError as exc:
        raise HTTPException(exc.status, exc.message)


@router.post("/feedback", status_code=204)
@limiter.limit("60/hour")
async def feedback(request: Request, body: FeedbackRequest):
    store.add_feedback(body.style, body.kept, body.removed)


@router.get("/trace")
async def trace():
    """Today's calls per step: counts, tokens, cost, time. No content."""
    return {"spent_today": round(store.spent_today(), 6), "steps": store.trace_summary()}


@router.post("/portrait")
@limiter.limit("20/hour;40/day")
async def portrait(request: Request, person: UploadFile = File(...)):
    """Their photo, lightly touched up; nothing is kept here. 204 without our own GPU: no other was tried on faces."""
    photo = await _read(person, "Your photo")
    if not harness.on_modal():
        return Response(status_code=204)
    try:
        data, mime = await stages.touch_up(photo)
    except AgentError as exc:
        raise HTTPException(exc.status, exc.message)
    return {"image": base64.b64encode(data).decode(), "mime": mime}


@router.post("/render")
@limiter.limit("60/hour;150/day")
async def render(request: Request, garments: list[UploadFile] = File(...), person: UploadFile | None = File(None),
                 style: str = Form("", max_length=300), names: str = Form("", max_length=1200),
                 kinds: str = Form("", max_length=200),
                 build: str = Form("", max_length=120), body: str = Form("", max_length=120)):
    if len(garments) > stages.MAX_PIECES:
        raise HTTPException(400, f"Pick at most {stages.MAX_PIECES} garments.")
    try:
        measured = Body.model_validate_json(body) if body else None
    except ValidationError:
        raise HTTPException(422, "Check your measurements.")
    person_img = await _read(person, "Your photo") if person else None
    items = [await _read(g, "Garment photo") for g in garments]
    try:
        data, mime = await stages.render(person_img, items, style, names, build, measured, kinds)
    except AgentError as exc:
        raise HTTPException(exc.status, exc.message)
    return {"image": base64.b64encode(data).decode(), "mime": mime}
