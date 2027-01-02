"""The harness: every model or search call the agent makes goes through a Run.

A Run enforces limits in code, so no prompt or web page can talk its way past
them: a cap on calls, a token budget, a daily spend cap, timeouts, model
fallback, and schema-checked output. It records counts and cost per call in the
trace table, never content.
"""

import asyncio
import base64
import json
import logging
import re
import time
from collections import deque
from collections.abc import Sequence
from functools import partial
from typing import TypeVar

import httpx
from google import genai
from google.genai import errors, types
from pydantic import BaseModel, ValidationError

from agent import photos, store
from agent.photos import Photo
from agent.schemas import Body
from config import settings

log = logging.getLogger("agent")
T = TypeVar("T", bound=BaseModel)

# USD per 1M tokens (input, output). https://ai.google.dev/gemini-api/docs/pricing
# https://developers.cloudflare.com/workers-ai/platform/pricing/
TEXT_PRICES = {
    "gemini-4-hydrogen": (1.50, 7.50),
    "gemini-3.1-flash-lite": (0.25, 1.50),
    "gemini-3.5-flash-lite": (0.30, 2.50),
    "@cf/qwen/qwen3.8-27b": (0.45, 3.20),
    "@cf/google/gemma-4-26b-a4b-it": (0.10, 0.30),
    "@cf/openai/gpt-oss-120b": (0.35, 0.75),
}
IMAGE_PRICES = {  # USD per 1K image
    "gemini-3.1-flash-lite-image": 0.0336,
    "gemini-3.1-flash-image": 0.067,
}
EMBED_PRICE = 0.15  # USD per 1M input tokens
WAKE_S = 240               # the longest wait for the rented GPU; from asleep it takes about 40 s
# Someone is watching, and retrieval works without vectors, so waiting for quota is kept short.
EMBED_RETRY_WAITS = (6, None)   # seconds before each retry on a 429; None: give up
EMBED_MAX_WAIT = 12             # longest wait for room under the per-minute quota
# Unknown models are billed at a high rate so the cap still holds.
UNKNOWN_TEXT, UNKNOWN_IMAGE = (5.0, 25.0), 0.20


class AgentError(Exception):
    """A failure with a message that is safe to show the user."""

    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.message, self.status = message, status


def on_modal() -> bool:
    """Whether our own model on a rented GPU draws the pictures (modal_app.py)."""
    return bool(settings.modal_url and settings.modal_key and settings.modal_secret)


def has_cloudflare() -> bool:
    return bool(settings.cloudflare_account_id and settings.cloudflare_api_token)


def on_cloudflare() -> bool:
    """Whether Cloudflare does. Without its keys Gemini does."""
    return not on_modal() and has_cloudflare()


def _modal() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=180, headers={"Modal-Key": settings.modal_key, "Modal-Secret": settings.modal_secret})


async def wake() -> None:
    """Wakes the GPU while the outfits are still being chosen, so that their pictures don't wait for it."""
    if on_modal() and store.spent_today() < settings.agent_daily_usd:
        try:
            async with _modal() as http:
                await http.get(settings.modal_url)
        except httpx.HTTPError as exc:   # drawing will say what is wrong
            log.warning("wake failed: %s", type(exc).__name__)


CANT_HELP = "Can’t help with that one. Try a clothing style."


def _blocked(res) -> bool:
    """Google's own safety filter refused. Every model shares it, so trying the next is pointless."""
    if res.prompt_feedback and res.prompt_feedback.block_reason:
        return True
    return any(str(c.finish_reason).rsplit(".", 1)[-1] in {"SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII"}
               for c in res.candidates or [])


class ModelDown(Exception):
    """A model call timed out or failed. `code` is the HTTP status, if there was one."""

    def __init__(self, reason: str, code: int | None = None):
        super().__init__(reason)
        self.code = code


BAD_KEY, USED_UP = "bad key", "daily quota"
OUT_OF_REQUESTS = "Today’s free AI requests are used up. Try again tomorrow."
_used_up: dict[str, float] = {}   # model -> when its daily quota ran out; skipped for USED_UP_S
USED_UP_S = 600
# model -> its failures in a row and when the last was. After one, the next call mostly works; after two in a
# row, in our logs, none did. Such a model is asked last until REST_S have passed, then comes first again.
_failed: dict[str, tuple[int, float]] = {}
REST_S = 180


def _resting(model: str) -> bool:
    times, last = _failed.get(model, (0, 0))
    return times > 1 and time.monotonic() - last < REST_S


def _why(exc: errors.APIError) -> str:
    """Tell apart the failures that waiting or another model won't fix."""
    if exc.code in (401, 403) or "API key" in str(exc):
        return BAD_KEY
    if exc.code == 429 and re.search(r"per ?day", str(exc), re.I):
        return USED_UP
    return f"HTTP {exc.code}"


def _flagged(error: str) -> bool:
    """Cloudflare's filter refused the picture it drew, which happens to ordinary clothes too. A prompt
    it calls NSFW has the same code, but would only be refused again."""
    return bool(re.search(r'"code":\s*3030\b', error)) and "flagged" in error and "NSFW" not in error


def _client() -> genai.Client:
    if not settings.gemini_api_key:
        raise AgentError("The server has no Gemini key yet. Add GEMINI_API_KEY to backend/.env.", 503)
    return genai.Client(
        api_key=settings.gemini_api_key,
        # Retries belong to the harness, which counts and bills them.
        http_options=types.HttpOptions(retry_options=types.HttpRetryOptions(attempts=1)),
    )


class _Pace:
    """Keeps embedding requests under a per-minute quota (each text counts as one).
    Waits for room instead of failing; gives up if the wait would be too long."""

    def __init__(self):
        self.sent: deque[tuple[float, int]] = deque()

    async def take(self, n: int) -> None:
        while True:
            now = time.monotonic()
            while self.sent and now - self.sent[0][0] >= 60:
                self.sent.popleft()
            used = sum(k for _, k in self.sent)
            if used + n <= settings.embed_per_minute or not self.sent:
                self.sent.append((now, n))
                return
            wait = 60 - (now - self.sent[0][0]) + 0.1
            if wait > EMBED_MAX_WAIT:
                raise AgentError("The AI service is busy. Try again in a minute.", 503)
            await asyncio.sleep(wait)


_embed_pace = _Pace()


def _thinking(model: str, careful: bool = False) -> types.ThinkingConfig:
    """The least each model accepts: someone is waiting, and thinking adds billed tokens. When `careful`, the
    best model gets a level more: https://artificialanalysis.ai/models/gemini-4-hydrogen has it at 22 on low, 36 on medium.
    Only the small ones go down to minimal."""
    return types.ThinkingConfig(thinking_level="minimal" if "-lite" in model else "medium" if careful else "low")


# Added when a picture is flagged. It changes the pose and the place: the clothes must stay true.
CALMER = "Relaxed standing pose in front of a plain studio wall."


class Run:
    def __init__(self, name: str, max_calls: int, max_tokens: int = 200_000, seconds: float = float("inf")):
        self.until = time.monotonic() + seconds   # no new call starts after this
        self.name, self.max_calls, self.max_tokens = name, max_calls, max_tokens
        self.calls, self.tokens, self.usd = 0, 0, 0.0
        self.wrong: list = []   # with the last picture, as our own GPU saw it: [number of the piece, what]

    def _admit(self) -> None:
        if self.calls >= self.max_calls or self.tokens >= self.max_tokens:
            raise AgentError("This took too many attempts. Try again.")
        if time.monotonic() > self.until:
            raise AgentError("The AI service is busy. Try again in a minute.", 503)
        if store.spent_today() >= settings.agent_daily_usd:
            raise AgentError("Today's limit has been reached. Try again tomorrow.", 429)
        self.calls += 1

    def _record(self, stage: str, model: str, usd: float, started: float,
                tokens_in: int = 0, tokens_out: int = 0) -> None:
        ms = int((time.monotonic() - started) * 1000)
        self.usd += usd
        self.tokens += tokens_in + tokens_out
        store.add_spend(usd)
        store.add_trace(self.name, stage, model, tokens_in, tokens_out, usd, ms)
        log.info("%s/%s model=%s tokens=%d/%d usd=%.5f ms=%d",
                 self.name, stage, model, tokens_in, tokens_out, usd, ms)

    def skipped(self, stage: str) -> None:
        """A step this run had to go on without. Traced like a call, so it can be counted."""
        log.warning("%s/%s skipped", self.name, stage)
        store.add_trace(self.name, f"{stage}-skipped", "", 0, 0, 0, 0)

    async def _call(self, model: str, contents: list, config, timeout_s: int):
        self._admit()
        client = _client()
        try:
            return await asyncio.wait_for(
                client.aio.models.generate_content(model=model, contents=contents, config=config),
                timeout_s,
            )
        except errors.APIError as exc:
            raise ModelDown(_why(exc), exc.code) from exc
        except Exception as exc:  # the SDK's transport errors differ between versions
            raise ModelDown(type(exc).__name__) from exc

    async def _call_cloudflare(self, model: str, contents: list[str], config, timeout_s: int):
        """The same for an open model on Cloudflare, which gets words only. Its answer comes back in Google's shape."""
        self._admit()
        shape = config.response_schema.model_json_schema()
        less = {"reasoning_effort": "low"} if "gpt-oss" in model else {"chat_template_kwargs": {"enable_thinking": False}}
        try:
            async with httpx.AsyncClient(timeout=timeout_s) as http:
                res = await http.post(
                    f"https://api.cloudflare.com/client/v4/accounts/{settings.cloudflare_account_id}/ai/v1/chat/completions",
                    headers={"Authorization": f"Bearer {settings.cloudflare_api_token}"},
                    json={"model": model, "max_tokens": 6000, "temperature": 0.7, **less,
                          "response_format": {"type": "json_schema", "json_schema": {"name": "answer", "schema": shape}},
                          "messages": [   # the shape again in words, because that is where the fields are explained
                              {"role": "system", "content": f"{config.system_instruction}\nAnswer with JSON only, in exactly "
                                                            f"this shape: {json.dumps(shape)}"},
                              {"role": "user", "content": "\n".join(contents)}]},
                )
        except httpx.HTTPError as exc:
            raise ModelDown(type(exc).__name__) from exc
        if res.status_code != 200:   # 4006: the day's free allowance is gone
            used_up = re.search(r'"code":\s*4006\b', res.text)
            raise ModelDown(USED_UP if used_up else f"HTTP {res.status_code}", res.status_code)
        try:
            reply = res.json()
            text, use = reply["choices"][0]["message"]["content"], reply.get("usage") or {}
            return types.GenerateContentResponse(
                candidates=[types.Candidate(content=types.Content(parts=[types.Part(text=text)]))],
                usage_metadata=types.GenerateContentResponseUsageMetadata(
                    prompt_token_count=use.get("prompt_tokens"), candidates_token_count=use.get("completion_tokens")))
        except (ValueError, LookupError, TypeError) as exc:
            raise ModelDown("odd reply") from exc

    async def ask(self, stage: str, contents: list, schema: type[T], system: str, timeout_s: int = 15,
                  models: list[str] | None = None, careful: int = 0) -> T:
        """Get one schema-valid answer, moving to the next model on failure. The best model gets two tries
        first. `careful`: the seconds each of them gets instead, to think a level more."""
        chain, failures = sorted((m for m in models or settings.agent_text_models
                                  if has_cloudflare() or not m.startswith("@cf/")), key=_resting), 0
        while failures < len(chain):
            alive = [m for m in chain if time.monotonic() - _used_up.get(m, -USED_UP_S) >= USED_UP_S]
            if not alive:
                raise AgentError(OUT_OF_REQUESTS, 429)   # 503 means it is worth trying again soon
            model = alive[failures % len(alive)]   # the last model standing still gets its retries
            if failures:
                await asyncio.sleep(min(2 ** (failures - 1), 8))   # 1, 2, 4, 8 s: let a busy service recover
            best, started = model in settings.agent_dress_models[:1], time.monotonic()
            config = types.GenerateContentConfig(
                system_instruction=system, response_mime_type="application/json", response_schema=schema,
                thinking_config=_thinking(model, bool(careful)),
            )
            try:
                call = self._call_cloudflare if model.startswith("@cf/") else self._call
                res = await call(model, contents, config, careful if careful and best else timeout_s)
            except ModelDown as exc:
                log.warning("%s/%s model=%s failed: %s", self.name, stage, model, exc)
                if str(exc) == BAD_KEY:
                    raise AgentError("Gemini rejected the key. Check GEMINI_API_KEY in backend/.env.", 503)
                if str(exc) == USED_UP:
                    _used_up[model] = time.monotonic()
                else:
                    if exc.code != 400:   # that is about what we sent, not about the model
                        _failed[model] = _failed.get(model, (0, 0))[0] + 1, time.monotonic()
                    if exc.code in (503, None) and not failures and best:
                        chain.insert(1, model)   # busy or silent, which often passes: people would rather wait
                    failures += 1
                continue
            _failed.pop(model, None)
            use = res.usage_metadata or types.GenerateContentResponseUsageMetadata()
            tokens_in = use.prompt_token_count or 0
            tokens_out = (use.candidates_token_count or 0) + (use.thoughts_token_count or 0)
            rate_in, rate_out = TEXT_PRICES.get(model, UNKNOWN_TEXT)
            self._record(stage, model, (tokens_in * rate_in + tokens_out * rate_out) / 1e6,
                         started, tokens_in, tokens_out)
            if _blocked(res):
                log.warning("%s/%s model=%s blocked by safety filter", self.name, stage, model)
                raise AgentError(CANT_HELP, 422)
            try:
                return schema.model_validate_json(res.text or "")
            except ValidationError:
                log.warning("%s/%s model=%s returned invalid JSON", self.name, stage, model)
                failures += 1
        raise AgentError("The AI service is busy. Try again in a minute.", 503)

    async def draw(self, stage: str, images: list[Photo], prompt: str, person: bool = False, body: Body | None = None,
                   worn: Sequence[dict] = ()) -> Photo:
        """`person`: the first photo is of whoever wears the clothes, not of a garment. `body` is what they measured.
        `worn`: the pieces to look for in the picture, for `wrong`."""
        artist = (partial(self._draw_modal, person=person, body=body, worn=worn) if on_modal() else
                  self._draw_cloudflare if on_cloudflare() else self._draw_gemini)
        for words in (prompt, f"{prompt} {CALMER}"):
            if picture := await artist(stage, images, words):
                return picture
        raise AgentError("This outfit came out too revealing to show. Swap a piece and draw again." if on_modal() else
                         "The image service refused this outfit, often because of a large logo. "
                         "Swap a piece and draw again.", 502)

    async def sketch(self, stage: str, words: str) -> Photo | None:
        """A picture from words alone. An extra, so only Cloudflare draws it, for free; without its keys, or when its
        filter refuses, there is none."""
        if not has_cloudflare():
            return None
        return await self._draw_cloudflare(stage, [], words, settings.cloudflare_piece_model)

    async def _draw_gemini(self, stage: str, images: list[Photo], prompt: str) -> Photo:
        model, started = settings.agent_image_model, time.monotonic()
        contents = [types.Part.from_bytes(data=d, mime_type=m) for d, m in images] + [prompt]
        try:
            res = await self._call(
                model, contents, types.GenerateContentConfig(response_modalities=["TEXT", "IMAGE"]), 90
            )
        except ModelDown as exc:
            log.warning("%s/%s model=%s failed: %s", self.name, stage, model, exc)
            if exc.code == 429:
                raise AgentError("Pictures need Gemini billing turned on.", 503)
            raise AgentError("The image service is busy. Try again in a minute.", 503)
        for cand in res.candidates or []:
            for part in (cand.content.parts if cand.content else None) or []:
                if part.inline_data:
                    self._record(stage, model, IMAGE_PRICES.get(model, UNKNOWN_IMAGE), started)
                    return part.inline_data.data, part.inline_data.mime_type or "image/png"
        raise AgentError("No image came back for that photo. Try a clear full-body one.", 422)

    async def _draw_modal(self, stage: str, images: list[Photo], prompt: str, person: bool, body: Body | None,
                          worn: Sequence[dict]) -> Photo | None:
        """None when its own check finds nudity."""
        self._admit()
        model, started, breaks = "qwen-image-2.1-turbo", time.monotonic(), 0
        files = [("images", (f"{i}.jpg", *photos.shrink(d, 1024))) for i, (d, _) in enumerate(images)]
        async with _modal() as http:
            while True:
                try:
                    res = await http.get(settings.modal_url)   # asleep, it answers 503; asking wakes it
                    if res.status_code == 200:
                        res = await http.post(settings.modal_url, data={
                            "prompt": prompt, "person": person, "body": body.model_dump_json(exclude_none=True) if body else "",
                            "worn": json.dumps(list(worn))},
                                              files=files)
                    if res.status_code != 503 or time.monotonic() - started >= WAKE_S:
                        break
                except httpx.HTTPError as exc:   # the line can break while the GPU wakes
                    log.warning("%s/%s model=%s failed: %s", self.name, stage, model, type(exc).__name__)
                    breaks += 1
                    if breaks == 3 or isinstance(exc, httpx.TimeoutException):
                        raise AgentError("The image service is busy. Try again in a minute.", 503)
                await asyncio.sleep(2)
        if res.status_code not in (200, 204):
            log.warning("%s/%s model=%s failed: HTTP %d", self.name, stage, model, res.status_code)
            if res.status_code in (401, 403, 404):
                raise AgentError("Modal didn’t let us in. Check MODAL_URL, MODAL_KEY and MODAL_SECRET in backend/.env.", 503)
            raise AgentError("The image service is busy. Try again in a minute.", 503)
        self._record(stage, model, float(res.headers.get("x-usd", 0)), started)
        self.wrong = json.loads(res.headers.get("x-wrong", "[]"))
        if self.wrong:
            log.info("%s/%s came out wrong: %s", self.name, stage, ", ".join(what for _, what in self.wrong))
        return (res.content, "image/jpeg") if res.status_code == 200 else None

    async def _draw_cloudflare(self, stage: str, images: list[Photo], prompt: str, model: str = "") -> Photo | None:
        """None when its filter refuses the picture."""
        self._admit()
        model, started = model or settings.cloudflare_image_model, time.monotonic()
        # At most 4 references, each under 512x512. Later items are still named in the prompt.
        files = {f"input_image_{i}": (f"{i}.jpg", *photos.shrink(d, 511))
                 for i, (d, _) in enumerate(images[:4])}
        # Sent like files, because it only reads multipart forms and without a photo this would be none.
        fields = {"prompt": (None, prompt), "width": (None, "768"), "height": (None, "1024")}
        try:
            async with httpx.AsyncClient(timeout=90) as http:
                res = await http.post(
                    f"https://api.cloudflare.com/client/v4/accounts/{settings.cloudflare_account_id}/ai/run/{model}",
                    headers={"Authorization": f"Bearer {settings.cloudflare_api_token}"},
                    files=fields | files,
                )
        except httpx.HTTPError as exc:
            log.warning("%s/%s model=%s failed: %s", self.name, stage, model, type(exc).__name__)
            raise AgentError("The image service is busy. Try again in a minute.", 503)
        if res.status_code != 200:
            log.warning("%s/%s model=%s failed: HTTP %d %s", self.name, stage, model,
                        res.status_code, res.text[:300])
            if res.status_code in (401, 403, 404):
                raise AgentError("Cloudflare rejected the key. Check both values in backend/.env.", 503)
            if res.status_code == 429:
                raise AgentError("Free pictures are used up or busy. They reset daily.", 503)
            if _flagged(res.text):
                return None
            raise AgentError("Cloudflare couldn't draw this one. Try again.", 502)
        data = base64.b64decode(res.json()["result"]["image"])
        self._record(stage, model, 0, started)  # the free plan stops instead of billing
        return data, "image/png" if data.startswith(b"\x89PNG") else "image/jpeg"

    async def embed(self, stage: str, texts: list[str], query: bool = False) -> list[list[float]]:
        """Embed texts for the knowledge store, in batches of 100."""
        vectors: list[list[float]] = []
        for start in range(0, len(texts), 100):
            batch = texts[start:start + 100]
            started = time.monotonic()
            for wait in EMBED_RETRY_WAITS:   # the per-minute quota frees up within a minute
                try:
                    res = await self._call_embed(batch, query)
                    break
                except ModelDown as exc:
                    log.warning("%s/%s model=%s failed: %s", self.name, stage, settings.embed_model, exc)
                    if exc.code != 429 or wait is None or str(exc) == USED_UP:
                        raise AgentError("The AI service is busy. Try again in a minute.", 503)
                    await asyncio.sleep(wait)
            tokens = sum(len(t) for t in batch) // 4  # the API reports no count; ~4 chars a token
            self._record(stage, settings.embed_model, tokens * EMBED_PRICE / 1e6, started, tokens)
            vectors += [e.values for e in res.embeddings]
        return vectors

    async def _call_embed(self, batch: list[str], query: bool):
        self._admit()
        await _embed_pace.take(len(batch))
        config = types.EmbedContentConfig(
            task_type="RETRIEVAL_QUERY" if query else "RETRIEVAL_DOCUMENT",
            output_dimensionality=settings.embed_dims,
        )
        try:
            return await asyncio.wait_for(
                _client().aio.models.embed_content(model=settings.embed_model, contents=batch, config=config),
                20,
            )
        except errors.APIError as exc:
            raise ModelDown(_why(exc), exc.code) from exc
        except Exception as exc:
            raise ModelDown(type(exc).__name__) from exc

    async def search(self, query: str) -> list[dict]:
        """Search the web. Returns [{title, url, text}], text as markdown."""
        self._admit()
        started = time.monotonic()
        try:
            async with httpx.AsyncClient(timeout=20) as http:
                res = await http.post(
                    "https://api.tavily.com/search",
                    headers={"Authorization": f"Bearer {settings.tavily_api_key}"},
                    # Markdown keeps headings and lists, which the chunker splits on.
                    json={"query": query, "max_results": 6, "include_raw_content": "markdown"},
                )
                res.raise_for_status()
        except httpx.HTTPError as exc:   # refused, or never answered
            reply = getattr(exc, "response", None)
            log.warning("%s/search failed: %s", self.name, type(exc).__name__ if reply is None else f"HTTP {reply.status_code}")
            raise AgentError("Web search is unavailable right now. Try again later.", 503)
        self._record("search", "tavily", settings.search_usd, started)
        return [
            {"title": r.get("title") or r["url"], "url": r["url"],
             "text": (r.get("raw_content") or r.get("content") or "")[:20000]}
            for r in res.json().get("results", [])
            if r.get("url", "").startswith(("https://", "http://"))
        ]
