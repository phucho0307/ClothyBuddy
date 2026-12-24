# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Clothy Buddy: a user names a style, an AI agent researches it, and builds outfits from clothes they already own. Python/FastAPI `backend/`, React/Vite `frontend/`. Design, costs and roadmap: [docs/AGENT_PLAN.md](docs/AGENT_PLAN.md).

## Commands

```bash
# from backend/, venv active
pip install -r requirements-dev.txt
uvicorn main:app --reload --port 8000
pytest
pytest tests/test_agent.py::test_call_cap      # single test

# from frontend/
npm install
npm run dev          # :5173, proxies /api -> 127.0.0.1:8000
npm run build
npm test
```

`docker compose up --build` runs the backend only.

## Configuration

`backend/.env`: `GEMINI_API_KEY` (required to do anything), `TAVILY_API_KEY` (web search; required to research a new style, the agent never guesses), `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` (free pictures with FLUX.2 klein 4B, about 18 a day; FLUX.2 dev is sharper but uses the free daily allowance after about 4; without them Gemini draws, which needs billing), `GROQ_API_KEY` (optional second model for picking outfits), `AGENT_DAILY_USD`. All settings go through `backend/config.py`.

## Architecture

- `backend/agent/style_graph.py`: LangGraph for researching a style. Junk guard, gate (style / vague / nonsense / unsafe), one clarifying question via `interrupt`, then search, store, retrieve, check, one follow-up search, and once the same for a wider style. Uses web, never wardrobe.
- `backend/agent/dress_graph.py`: LangGraph for building outfits. Read words added under the brief, filter the wardrobe (code takes out what the person refuses), compose, check (plus a model check against the person's needs, which outrank the brief), one repair, score. No web, no checkpointer.
- `backend/agent/plan.py`: week planner. A week of events (work 9–5, leg day...) + wardrobe -> one outfit per event in one call; code checks completeness and that tops/bottoms aren't worn two days running. No web, nothing stored.
- `backend/agent/stages.py`: prompts and the code that checks model output (quotes, two-site rule, outfit checks). `knowledge.py`: chunking, embeddings and retrieval over public pages (sqlite-vec).
- `backend/agent/harness.py`: `Run`, which wraps every model, embedding and search call.
- `backend/agent/schemas.py`: typed contracts. `store.py`: SQLite for briefs, aliases, rule feedback, daily spend and content-free traces.
- `backend/routers/agent.py`: HTTP layer. `/brief` and `/answer` stream newline-delimited JSON; the rest are plain JSON.
- `backend/evals/`: live evals (`python -m evals.run gate|compose|styles|e2e`); they spend real API calls. `e2e` goes from a typed text to finished outfits.
- `frontend/src/app/store.js`: IndexedDB and backup. `client.js`: API calls. `StyleView`, `WardrobeView`, `PlanView`, `LooksView`: the four tabs. The week plan lives in IndexedDB `kv` under `plan`, the last six results under `run:<time>`. The address holds the tab and the open result (`#wardrobe`, `#style/run:<time>`).
- `frontend/src/app/looks.js`: a look's picture and reason count only for the clothes it was `made` with, so both hide after a swap. `Outfit`, `Clothes`, `Sheet`, `Controls`: parts the tabs share. Hover styles go in the `(hover: hover)` block of `app.css`: on a phone they stick after a tap.

Rules to keep:
- **Wardrobe, photos and saved looks stay on the device.** The server never stores them; `agent.db` holds only public style briefs and a daily spend total.
- **The stage that reads the web never sees a wardrobe or photo**, and the stages that do have no web access.
- **Always return outfits.** Refuse only unsafe text, keyboard mash, text still not about clothes after one question, or a wardrobe that can't make one outfit.
- Every model or search call goes through `Run`, which enforces call and spend caps in code. Logs never contain content.
- A style rule is shown only if 2+ separate sites back it; briefs are cached only when verified.
- `truststore` must be injected before other imports in `main.py`; some machines intercept TLS.

## Testing notes

Backend tests fake model and search calls and need no key or network. `tests/test_loops.py` fuzzes the agent loops with Hypothesis; run it deeper with `FUZZ=1000` after changing a graph. Live evals share the app's free daily Gemini quota (500 requests per model). Frontend tests use `fake-indexeddb` and mock image resizing, because jsdom has no canvas.

# CLAUDE.md

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" ??? "Write tests for invalid inputs, then make them pass"
- "Fix the bug" ??? "Write a test that reproduces it, then make it pass"
- "Refactor X" ??? "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] ??? verify: [check]
2. [Step] ??? verify: [check]
3. [Step] ??? verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.

