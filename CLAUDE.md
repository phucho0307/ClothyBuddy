# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

OutfitAI ("Clothy Buddy") is an AI outfit visualizer: a user uploads a full-body photo + clothing items, sets style constraints, and gets AI-generated images of themselves wearing suggested outfits. It is a monorepo with a Python/FastAPI `backend/` and a React/Vite `frontend/`. There is also an empty stray `outfit-visualizer/` subdirectory — ignore it.

Note: `README.md` is partly out of date relative to the code (e.g. it describes only the upload flow and lists `gemini-2.0-flash-preview-image-generation` as the image model; the actual default is now `gemini-3.1-flash-image-preview`, and a SQLite catalog + client-side auth/wardrobe have since been added). Trust the code over the README when they conflict.

## Commands

All backend commands run from `backend/` with the venv active; all frontend commands run from `frontend/`.

**Backend** (Python 3.11+):
```bash
cd backend
python -m venv .venv && .venv\Scripts\activate   # Windows; use source .venv/bin/activate elsewhere
pip install -r requirements-dev.txt              # dev: includes pytest; use requirements.txt for production
uvicorn main:app --reload --port 8000            # run dev server
pytest                                            # run all tests
pytest tests/test_outfits_validation.py           # single file
pytest tests/test_health.py::test_health_returns_ok   # single test
python -m scripts.seed_catalog                     # optional: build catalog.db from Kaggle dataset
```

**Frontend** (Node 18+):
```bash
cd frontend
npm install
npm run dev          # Vite dev server on :5173, proxies /api -> 127.0.0.1:8000
npm run build
npm test             # vitest run (one-shot)
npm run test:watch   # vitest watch
npx vitest run src/__tests__/App.test.jsx   # single test file
```

**Docker** (backend only): `docker compose up --build` from repo root. The Gemini key is **not** baked into the image — it is read at container start from `backend/.env` (gitignored).

Run both servers locally for full-stack dev; the Vite proxy avoids CORS during development.

## Required configuration

The backend requires:
- **`GEMINI_API_KEY`** (in `backend/.env`) — without it, `/api/outfits/generate` raises at runtime. Tests mock the service, so they run without a real key.
- **`DATABASE_URL`** (in `backend/.env`, defaults to `postgresql+asyncpg://outfit:outfit@localhost:5432/outfit`) — PostgreSQL connection string. The schema is created via Alembic migrations.
- **`JWT_SECRET_KEY`** (in `backend/.env`) — required for Phase 2 auth. Generate with `python -c "from secrets import token_urlsafe; print(token_urlsafe(32))"`. The app refuses to start without it.

## Architecture

### Backend — stateless API over Gemini (+ PostgreSQL Phase 1 plumbing, Phase 2 JWT auth)

`main.py` registers two routers under `/api`: `outfits` and `catalog`. The core endpoint `POST /api/outfits/generate` ([backend/routers/outfits.py](backend/routers/outfits.py)) accepts multipart form data, validates image type/size/count, then delegates to a **3-step Gemini pipeline** in [backend/services/gemini.py](backend/services/gemini.py):

1. **Analyze** — all clothing images → structured per-garment descriptions (text model).
2. **Plan** — descriptions + person photo + constraints → exactly `NUM_OUTFITS` outfit plans as JSON, each with an `image_prompt` (text model).
3. **Generate** — each plan's `image_prompt` + the person photo → one image of the person wearing the outfit (image model). These run in parallel via `asyncio.gather`.

Key design points to preserve when editing:
- **Nothing is persisted in the generation flow.** Uploaded images live in memory for one request and are discarded. **Phase 1 adds PostgreSQL infrastructure (schema via Alembic) but does not yet write user data; user persistence lands in later phases (Phase 2: auth, Phase 3: wardrobe, Phase 4: async jobs).** Do not add disk writes or DB storage of user images in the generation path.
- The Gemini SDK is synchronous; calls are wrapped in `asyncio.to_thread` to avoid blocking the event loop, and in `_call_with_retry` (exponential backoff on 5xx `ServerError`, which the flash models throw under load).
- Step 3 catches exceptions per-image and returns an outfit object with `has_image: false` and an `error` string rather than failing the whole request — partial success is intentional.

Clothing can come from two sources, both merged into one `clothing_items` list before the pipeline: uploaded files (`clothing_images`, with a parallel `clothing_categories` CSV) and built-in catalog selections (`catalog_item_ids`, resolved to image bytes from disk).

### Authentication (Phase 2)

`/api/outfits/generate` now requires a valid user account (JWT auth via httpOnly cookies). Users create accounts via `POST /api/auth/signup` (email + username + password), log in via `POST /api/auth/login`, and refresh access tokens via `POST /api/auth/refresh`. **Anonymous users get 2 free generations per session before auth is required** — a UX feature (not real abuse prevention; determined users can bypass by clearing cookies) that balances portfolio demo appeal with establishing the auth/paywall pattern.

Auth tokens are stored in httpOnly, SameSite-protected cookies, immune to XSS. Logout via `POST /api/auth/logout` bumps `User.tokens_invalidated_after` so all existing tokens become invalid. Rate limiting (slowapi) protects signup/login/refresh from brute force (5 attempts / 15 min per IP).

### Catalog — optional SQLite

[backend/services/catalog.py](backend/services/catalog.py) is the only module that touches `sqlite3`; everything else goes through it. The DB (`backend/catalog.db`, gitignored) is built by `scripts/seed_catalog.py` from a Kaggle fashion dataset. **The catalog is optional**: every catalog function returns empty/false when `catalog.db` is absent, so the app works fully without seeding.

### Frontend — 4-step wizard, client-side state

[frontend/src/App.jsx](frontend/src/App.jsx) is a step state machine (`step` 0–3: Photo → Closet → Style → Results) that owns all flow state and builds the multipart `FormData` for `/api/outfits/generate`. Steps are in `components/Step{1..4}*.jsx`.

Auth, wardrobe, and profiles are **entirely client-side** (no backend persistence) via hooks in `frontend/src/hooks/`:
- `useAuth` — demo-only auth storing plaintext credentials in `localStorage`. Not for production; do not present it as secure.
- `useWardrobe` — per-user saved clothing in **IndexedDB** (`cbp-wardrobe`), with client-side image compression (canvas → JPEG, max 1024px), a one-time migration from a legacy localStorage+base64 format, and object-URL lifecycle management. `usageCount`/`maxReuses` track how often items have been worn.
- `useProfiles` — saved person photos.

When a guest user (items added before login) signs in, `App.jsx` migrates their in-memory uploads into the logged-in user's IndexedDB wardrobe (see the `guestMigrating` effect). Wardrobe items used in a generation get their `usageCount` bumped via `wardrobe.recordUsage`.

API base/token are centralized in [frontend/src/api.js](frontend/src/api.js) and read from `VITE_API_BASE_URL` / `VITE_API_TOKEN` (both default to empty, relying on the dev proxy).

## Testing notes

- **Backend** (`backend/tests/`, pytest): `conftest.py` provides a `TestClient`, real image-byte fixtures (via Pillow), and `MOCK_OUTFITS`. Tests mock `generate_outfit_visualizations` rather than hitting Gemini.
- **Frontend** (`frontend/src/__tests__/`, vitest + Testing Library, jsdom): config lives in `vite.config.js` under the `test` key; `src/test-setup.js` is the setup file.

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

