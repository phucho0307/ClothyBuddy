# CLAUDE.md

Clothy Buddy: someone names a style, an AI agent researches it on the web, builds outfits from clothes they already own, and draws them wearing each one. Python/FastAPI in `backend/`, React/Vite in `frontend/`. How the agent works, what it costs and what is next: [docs/AGENT_PLAN.md](docs/AGENT_PLAN.md).

## Commands

```bash
# from backend/, venv active
pip install -r requirements-dev.txt
uvicorn main:app --reload --port 8000
pytest
pytest tests/test_agent.py::test_call_cap      # single test
python -m evals.run gate|compose|styles|e2e    # live: spends real API calls
modal deploy modal_app.py                      # the drawing model on Modal; runs up a bill while in use

# from frontend/
npm install
npm run dev          # :5173, proxies /api -> 127.0.0.1:8000
npm run build
npm test
```

`docker compose up --build` runs the backend only.

## Keys

`backend/.env`, read once at start through `backend/config.py`:

- `GEMINI_API_KEY`: every text and vision call, except when an open model on Cloudflare picks the outfits (`agent_dress_models`).
- `TAVILY_API_KEY`: web search. Without it a new style gets no rules, and the brief says why; the agent never guesses.
- `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`: free pictures, about 75 a day with FLUX.2 klein 4B. `CLOUDFLARE_IMAGE_MODEL` can name FLUX.2 dev instead: sharper, about 4 a day. Without the keys Gemini draws, which needs billing. The pieces worth buying are always drawn here, with klein, or not at all. The same free day pays for the open models that pick outfits when Gemini's best doesn't answer.
- `MODAL_URL` + `MODAL_KEY` + `MODAL_SECRET`: when set, Qwen-Image-2.1-Turbo on a rented GPU draws instead, about $0.11 for 3 pictures. Its licence allows testing, not a public app.
- `AGENT_DAILY_USD`: spend cap per day.

## Where things are

`backend/agent/`:

- `style_graph.py`: LangGraph that researches a style. Junk guard, gate (style / open / vague / nonsense / unsafe), one question via `interrupt`, then search, store, retrieve, check, one follow-up search, and once the same for a wider style. Beside it `shoot` looks up how the style is photographed (places, poses, camera, mood), which `stages.render` draws from. "Surprise me", or leaving it to us in any language, skips all that: `stages.surprise` gives the outfits ideas instead.
- `dress_graph.py`: LangGraph that builds outfits. Read the words added under the brief, filter the wardrobe (code takes out what the person refuses or never wears, skirts and dresses for menswear, and what a small model says would hide the part they want to show), compose, check (code adds the closest trousers or shoes a model left out; a model also checks the person's needs, which outrank the brief), one repair, score. `must_wear` is in every outfit; `note` says why they aren't quite what was asked. No checkpointer.
- `plan.py`: a week of events (work 9–5, leg day...) and the wardrobe in, one outfit per event out, in one call. Code checks that tops and bottoms aren't worn two days running, and dresses what the model left out.
- `suggest.py`: up to 3 pieces worth buying, once the outfits are on screen. One call suggests, code checks, a second call weighs each piece (what it hides, how often it gets worn), then each is drawn from words. When either fails, nothing is said.
- `stages.py`: the prompts, the code that checks what models return, and drawing. `photos.py` first cuts each garment out of its photo, because a drawing copies any face it is shown.
- `knowledge.py`: chunking, embeddings and retrieval over public pages (sqlite-vec). `store.py`: SQLite for briefs, how styles are photographed, aliases, rule feedback, daily spend and content-free traces. `schemas.py`: typed contracts.
- `harness.py`: `Run`, which wraps every model, embedding, search and picture call.

`backend/modal_app.py`: the drawing server that runs on Modal, apart from the app. It also cuts the person out of their photo, and puts right the big head and short legs of a phone held too close (`straighten`), and brings the body to what the person measured (`to_size`). It looks at each finished picture for missing or added pieces, wrong layers and lost sleeves (`amiss`), and `stages.render` draws again, 3 times at most. A change there needs a deploy; a new model in `copy_models`, a `modal run` first.

`backend/routers/agent.py`: HTTP. `/brief`, `/answer` and `/suggest` stream newline-delimited JSON; the rest are plain JSON.

`frontend/src/app/`:

- `StyleView`, `WardrobeView`, `PlanView`, `LooksView`: the four tabs. `Outfit`, `ToBuy`, `MustWear`, `Clothes`, `Sheet`, `Controls`: their parts. `client.js`: API calls.
- `about.js`: the questions about the person, asked once on first launch by `Questions` and changed under Wardrobe, and what the server is told of the answers. To add or drop a question, change only its list.
- `store.js`: IndexedDB and backup. In `kv`, those answers are under `about`, the week plan under `plan` and the last six results under `run:<time>`. The address holds the tab and the open result (`#wardrobe`, `#style/run:<time>`).
- `images.js`: resizing, and `sidesOf`. A piece can have up to 4 photos, front, back and so on. The first is the piece itself and the others are in its `more`, each a whole piece with its own labels, so any can be put first or taken out again. Outfits are drawn from the first; the AI reads the details of all.
- `looks.js`: a look's picture and reason count only for the clothes it was `made` with, so both hide after a swap.
- `app.css`: hover styles go in its `(hover: hover)` block; on a phone they stick after a tap.

## Rules

- **Wardrobe, photos, saved looks and answers about the person stay on the device.** The server never stores them; `agent.db` holds only public style research, briefs and counts.
- **The stage that reads the web never sees a wardrobe, a photo or those answers**, and the stages that do have no web access.
- **Always return outfits, with the reason when they aren't quite what was asked.** When no model answers, code combines them (`plain`); those never replace ones a model chose. Refuse only unsafe text, keyboard mash, text still not about clothes after one question, or a wardrobe that can't make one outfit.
- **A photo joins the wardrobe only if it clearly shows one wearable piece and nobody wearing it.** `/tag` answers any other with a 422 and the reason, and the page takes it out. Clothes already labelled stay.
- Every model or search call goes through `Run`, which enforces call and spend caps in code. Logs never contain content.
- What someone types for an outfit comes before their answers, and those before the style's rules.
- A style rule is shown only if 2+ separate sites back it; briefs are cached only when verified.
- `truststore` must be injected before other imports in `main.py`; some machines intercept TLS.
- UI: few words, corners of 3–4 px, red on black. Pressing a thing shows that thing first. Waiting text is plain and a little funny, never how the agent works.
- Keep changes small: nothing that wasn't asked for. For a bug, a failing test first.

## Tests

Backend tests fake every model and search call and need no key or network. `tests/test_loops.py` fuzzes the agent loops with Hypothesis; run it deeper with `FUZZ=1000` after changing a graph. Live evals share the app's free daily Gemini quota (500 requests per model). Frontend tests use `fake-indexeddb` and mock image resizing, because jsdom has no canvas.
