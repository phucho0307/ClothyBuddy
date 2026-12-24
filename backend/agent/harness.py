"""The harness: every model or search call the agent makes goes through a Run.

A Run enforces limits in code, so no prompt or web page can talk its way past
them: a cap on calls, a token budget, a daily spend cap, timeouts, model
fallback, and schema-checked output. It records counts and cost per call in the
trace table, never content.
"""

import asyncio
import base64
import io
import logging
import re
import time
from collections import deque
from typing import NamedTuple, TypeVar

import httpx
from google import genai
from google.genai import errors, types
from PIL import Image, ImageOps
from pydantic import BaseModel, ValidationError

from agent import store
from config import settings

log = logging.getLogger("agent")
T = TypeVar("T", bound=BaseModel)

# USD per 1M tokens (input, output). https://ai.google.dev/gemini-api/docs/pricing
TEXT_PRICES = {
    "gemini-4-hydrogen": (1.50, 7.50),
    "gemini-3.1-flash-lite": (0.25, 1.50),
    "gemini-3.5-flash-lite": (0.30, 2.50),
    "gemini-2.5-flash": (0.30, 2.50),
    "groq/openai/gpt-oss-120b": (0.33, 0.71),   # https://console.groq.com/docs/model/openai/gpt-oss-120b
}
IMAGE_PRICES = {  # USD per 1K image
    "gemini-3.1-flash-lite-image": 0.0336,
    "gemini-3.1-flash-image": 0.067,
}
EMBED_PRICE = 0.15  # USD per 1M input tokens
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


def _small_jpeg(data: bytes) -> bytes:
    """Cloudflare only accepts reference images under 512x512."""
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
    img.thumbnail((511, 511))
    out = io.BytesIO()
    img.save(out, "JPEG", quality=92)
    return out.getvalue()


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


def _why(exc: errors.APIError) -> str:
    """Tell apart the failures that waiting or another model won't fix."""
    if exc.code in (401, 403) or "API key" in str(exc):
        return BAD_KEY
    if exc.code == 429 and re.search(r"per ?day", str(exc), re.I):
        return USED_UP
    return f"HTTP {exc.code}"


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


def _least_thinking(model: str) -> types.ThinkingConfig:
    """The least each model accepts: someone is waiting, and thinking adds billed tokens.
    2.5 takes a budget, later models a level, and only the small ones go down to minimal."""
    if model.startswith("gemini-2"):
        return types.ThinkingConfig(thinking_budget=0)
    return types.ThinkingConfig(thinking_level="minimal" if "-lite" in model else "low")


GROQ = "groq/"   # prefix of models served by Groq instead of Google


def _strict(schema: type[BaseModel]) -> dict:
    """The schema as Groq's strict mode wants it: every field required, no others allowed."""
    def close(node):
        if isinstance(node, dict):
            if node.get("type") == "object":
                node.update(required=list(node["properties"]), additionalProperties=False)
            node.pop("default", None)
            for child in node.values():
                close(child)
        elif isinstance(node, list):
            for child in node:
                close(child)
        return node
    return close(schema.model_json_schema())


class Reply(NamedTuple):
    text: str
    tokens_in: int
    tokens_out: int
    blocked: bool = False   # refused by the provider's safety filter


class Run:
    def __init__(self, name: str, max_calls: int, max_tokens: int = 200_000, seconds: float = float("inf")):
        self.until = time.monotonic() + seconds   # no new call starts after this
        self.name, self.max_calls, self.max_tokens = name, max_calls, max_tokens
        self.calls, self.tokens, self.usd = 0, 0, 0.0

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

    async def _gemini(self, model: str, contents: list, schema: type[BaseModel], system: str,
                      timeout_s: int) -> Reply:
        config = types.GenerateContentConfig(
            system_instruction=system,
            response_mime_type="application/json",
            response_schema=schema,
            thinking_config=_least_thinking(model),
        )
        res = await self._call(model, contents, config, timeout_s)
        use = res.usage_metadata or types.GenerateContentResponseUsageMetadata()
        return Reply(res.text or "", use.prompt_token_count or 0,
                     (use.candidates_token_count or 0) + (use.thoughts_token_count or 0), _blocked(res))

    async def _groq(self, model: str, contents: list[str], schema: type[BaseModel], system: str,
                    timeout_s: int) -> Reply:
        self._admit()
        body = {
            "model": model.removeprefix(GROQ),
            # Groq advises against system prompts for these models.
            "messages": [{"role": "user", "content": "\n\n".join([system, *contents])}],
            "reasoning_effort": "low", "include_reasoning": False,
            "response_format": {"type": "json_schema", "json_schema": {
                "name": schema.__name__, "strict": True, "schema": _strict(schema)}},
        }
        try:
            async with httpx.AsyncClient(timeout=timeout_s) as http:
                res = await http.post("https://api.groq.com/openai/v1/chat/completions", json=body,
                                      headers={"Authorization": f"Bearer {settings.groq_api_key}"})
        except httpx.HTTPError as exc:
            raise ModelDown(type(exc).__name__) from exc
        if res.status_code != 200:
            daily = res.status_code == 429 and re.search(r"per ?day", res.text, re.I)
            raise ModelDown(USED_UP if daily else f"HTTP {res.status_code}", res.status_code)
        data = res.json()
        use = data.get("usage") or {}
        return Reply(data["choices"][0]["message"].get("content") or "", use.get("prompt_tokens", 0),
                     use.get("completion_tokens", 0))

    async def ask(self, stage: str, contents: list, schema: type[T], system: str, timeout_s: int = 15,
                  models: list[str] | None = None) -> T:
        """Get one schema-valid answer, moving to the next model on failure."""
        chain, failures = [m for m in models or settings.agent_text_models
                           if settings.groq_api_key or not m.startswith(GROQ)], 0
        while failures < len(chain):
            alive = [m for m in chain if time.monotonic() - _used_up.get(m, -USED_UP_S) >= USED_UP_S]
            if not alive:
                raise AgentError(OUT_OF_REQUESTS, 429)   # 503 means it is worth trying again soon
            model = alive[failures % len(alive)]   # the last model standing still gets its retries
            if failures:
                await asyncio.sleep(min(2 ** (failures - 1), 8))   # 1, 2, 4, 8 s: let a busy service recover
            started = time.monotonic()
            try:
                reply = await (self._groq if model.startswith(GROQ) else self._gemini)(
                    model, contents, schema, system, timeout_s)
            except ModelDown as exc:
                log.warning("%s/%s model=%s failed: %s", self.name, stage, model, exc)
                if str(exc) == BAD_KEY:
                    raise AgentError("Gemini rejected the key. Check GEMINI_API_KEY in backend/.env.", 503)
                if str(exc) == USED_UP:
                    _used_up[model] = time.monotonic()
                else:
                    failures += 1
                continue
            rate_in, rate_out = TEXT_PRICES.get(model, UNKNOWN_TEXT)
            self._record(stage, model, (reply.tokens_in * rate_in + reply.tokens_out * rate_out) / 1e6,
                         started, reply.tokens_in, reply.tokens_out)
            if reply.blocked:
                log.warning("%s/%s model=%s blocked by safety filter", self.name, stage, model)
                raise AgentError(CANT_HELP, 422)
            try:
                return schema.model_validate_json(reply.text)
            except ValidationError:
                log.warning("%s/%s model=%s returned invalid JSON", self.name, stage, model)
                failures += 1
        raise AgentError("The AI service is busy. Try again in a minute.", 503)

    async def draw(self, stage: str, images: list[tuple[bytes, str]], prompt: str) -> tuple[bytes, str]:
        if settings.cloudflare_account_id and settings.cloudflare_api_token:
            return await self._draw_cloudflare(stage, images, prompt)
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

    async def _draw_cloudflare(self, stage: str, images: list, prompt: str) -> tuple[bytes, str]:
        self._admit()
        model, started = settings.cloudflare_image_model, time.monotonic()
        # At most 4 references. Later items are still named in the prompt.
        files = {f"input_image_{i}": (f"{i}.jpg", _small_jpeg(d), "image/jpeg")
                 for i, (d, _) in enumerate(images[:4])}
        try:
            async with httpx.AsyncClient(timeout=90) as http:
                res = await http.post(
                    f"https://api.cloudflare.com/client/v4/accounts/{settings.cloudflare_account_id}/ai/run/{model}",
                    headers={"Authorization": f"Bearer {settings.cloudflare_api_token}"},
                    data={"prompt": prompt, "width": "768", "height": "1024"},
                    files=files,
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
            raise AgentError("Cloudflare couldn't draw this one. Try Redraw.", 502)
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
        except httpx.HTTPStatusError as exc:
            log.warning("%s/search failed: HTTP %d", self.name, exc.response.status_code)
            raise AgentError("Web search is unavailable right now. Try again later.", 503)
        except httpx.HTTPError as exc:
            log.warning("%s/search failed: %s", self.name, type(exc).__name__)
            return []
        self._record("search", "tavily", settings.search_usd, started)
        return [
            {"title": r.get("title") or r["url"], "url": r["url"],
             "text": (r.get("raw_content") or r.get("content") or "")[:20000]}
            for r in res.json().get("results", [])
            if r.get("url", "").startswith(("https://", "http://"))
        ]
