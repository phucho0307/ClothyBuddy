# Clothy Buddy: style agent plan

A user names any style ("goth, December 2026"). The agent researches it, shows what it found for approval, then builds outfits from clothes the user already owns. Their wardrobe never goes into a database.

Prices and terms below were checked on 21 December 2026.

## Where the user's data lives

| Data | Where it is kept | When it leaves the device |
|---|---|---|
| Clothing photos | Device only | Once each to be labelled, and each time outfits are drawn. Our server does not save them. |
| Labels ("black wool coat") | Device only | As plain words, each time outfits are built or advice is given |
| What they told about themselves: work, fit, what they never wear, age, size, measurements | Device only | As plain words, each time outfits are built or planned or advice is given; age, size and measurements also when outfits are drawn. Never with a search. |
| Body photo, and its touched-up copy | Device only | The photo once, to be touched up; then the copy each time outfits are drawn, with the clothes in them |
| Saved looks | Device only | Never |
| Last six results | Device only | Never |
| Style briefs | Our server | They come from public web pages and are shared by all users |

"Stored locally" is not the same as "never sent". Google labels the clothes and, before each picture, finds the garment in each photo. Google picks the outfits from the labels and the answers about the person; when it doesn't, an open model on Cloudflare gets the same words, never a photo. Our own model on a GPU rented from Modal draws the picture; Cloudflare does when that is not set up, and Google when neither is. Only that step gets the body photo. Modal [stores nothing](https://modal.com/docs/guide/security) that a Server like ours is sent, and neither does our code there. The first screen says only "Your wardrobe is private and safe", and the questions "Saved on this device, sent only to make your outfits", so the privacy policy must cover this before launch.

**Use a billed Gemini key before anyone else uses the app.** On the free tier Google may use submitted content to improve its products, and people may review it. On the paid tier it is not used that way. Age, size and what someone would rather hide go there too.

### Web

- Data sits in IndexedDB, private to this browser on this device.
- Clearing browser data deletes it. Safari can also erase a site's data after 7 days without a visit; adding the app to the Home Screen avoids most of that.
- So the app asks the browser for persistent storage and offers a backup file, which also moves a wardrobe to a new phone.

### Mobile

1. **Now:** the web app installs to the Home Screen on iOS and Android, with the camera available from "Add clothes".
2. **Next:** wrap the same code with Capacitor for the App Store and Play Store. Only `store.js` changes: photos move to the app's private folder and labels to SQLite, which the system does not evict.
3. **Later:** label clothes on the phone itself. Then clothing photos would leave the device only for try-on.

If users ask for sync, encrypt on the device with a key we never hold, or save the backup to their own iCloud or Google Drive.

## How the agent works

```
photo ──► TAG ──► labels, on device ───────────────────────────┐
                                                               ▼
text ──► STYLE GRAPH ──────────────────► brief ──► user edits ──► DRESS GRAPH ──► outfits ──► RENDER
         guard ─ gate ─ (1 question)                               (read) ─ fit ─ compose ─ check
         ─ search ─ store chunks ─ retrieve                        ─ (repair) ─ score         find ─ cut out
         ─ check ─ (search again)                                                             ─ draw
         ─ (once more, as a wider style)

outfits ──► ADVISE ──► pieces worth buying
            ask ─ check ─ draw
```

Two LangGraph graphs, split on purpose: the style graph reads the web and sees only public text; the dress graph sees the wardrobe and has no web access.

The rule for both: **always return outfits, and say why when they are not quite what was asked.** The app refuses only what is unsafe, keyboard mash, text that is still not about clothes after one question, and a wardrobe that can't make one outfit. A service that is down is a reason, not a refusal:

| What is down | What the user gets |
|---|---|
| The gate | Outfits combined by code. Nobody has checked the text, so none of it goes any further. **Redo** reads it again. |
| The search, or the model that reads the pages | Outfits from the model, following the user's own words. The brief has no rules and is not cached. |
| The model that picks outfits | Outfits combined by code from the closest pieces: what they must wear is in, what they refuse is out. |
| The week plan, or one event it left out | The same, for the events with nothing on yet, from what is worn least that week. |

Outfits combined by code never replace ones a model chose, and are drawn only when the user asks: pictures are few.

0. **Ask.** Once, on first launch: ten quick questions about the person, every one of which can be skipped. They are one list in `frontend/src/app/about.js`, and the answers can be changed under Wardrobe. In the prompts they are standing needs: they come after anything typed for this outfit, before the brief's rules, and never make an outfit wrong for the occasion. What someone never wears is not left to the model: code takes it out like a refusal, unless they ask for it in a search. What they type there, in any language, is read once by a small model into English names that code can match, with every kind of piece under its own name: "pants" is on no label of jeans. The first way took out exactly the right clothes for 5 of 18 typed texts; this one for 35 of 39 with the first model and 30 of 39 with the backup, measured before the next guard was added. When the model splits a phrase ("black leather" into black and leather, which would empty half a wardrobe) code puts it together again. It still forgets a kind now and then, so the model that picks the outfits reads the same list. Wording mattered: as one sentence about how to use the answers, the Flash Lites still put loud pieces on people who would rather not be noticed; as a short list of what every outfit must have, they stopped.
1. **Tag.** One cheap vision call per garment, once ever: what it is, colour, fabric, fit (fitted, regular, loose), warmth, and details such as neckline, sleeves and logo. Clothes labelled before fits were can be read once more; only their fit and details change. Photos that a busy service turns away are saved, and read again by themselves at the end. The same call first answers three small questions: whether someone wears the piece, what is in the photo, and how well it can be seen. Only a clear photo of a single piece with nobody in it gets in; a hand holding it up is fine, and so is one piece on a dress form. Any other (someone wearing it, a whole outfit, a chair, too dark, blurry, far away or cut off) is refused with a 422 and the reason; the page takes it out of the wardrobe and shows it under "Not added". Clothes already labelled are never taken out. One question was not enough: asked only whether it is one piece, both Flash Lites let nearly black photos through and called light blue jeans black, and the backup one let through people in whole outfits. On 98 made-up photos both kept every good one and kept out the rest, once the question also named wrists: the backup one had let in a watch that someone wore.
   A piece can have up to 4 photos in one frame. They are added from the open piece, or put together with **Select** and **Same piece**, and any of them can be put first or taken out again. The model also says which side it sees, so a back that is added together with its front can join it by itself; the page says so and can undo it. That is only a bonus: the back of a hoodie is easy to tell, that of a plain T-shirt is often taken for a front. Every photo is labelled on its own. What picks the outfits reads the details of all of them, so a print on the back counts; the drawing gets only the first photo, because a front view is what it draws.
2. **Research (style graph).**
   - *Guard:* code rejects keyboard mash for free. A year or emoji alone ("2000", "👗👠") goes on to the gate. "Surprise me" and the like have no style to research: when that is all they say, code goes straight to the outfits; when there is more ("idk u pick, no jeans"), the gate reads it first. A cheap *gate* call labels the text style, open, vague, nonsense or unsafe (only nudity, minors, hate and AI tricks are unsafe). Vague text, or text the gate can't make sense of, gets one quick question with three options; only unsafe text and keyboard mash are turned away at once. Open means they leave the look to us, in any language ("gì cũng được"): then, and when the answer is still vague, they are surprised. The gate also splits a request in two: the well-known style to research ("summer wedding guest") and the asker's own details, with what to show and what to hide kept in separate fields ("show muscles; hide belly"). It lists the pieces, colours and fabrics they ask for (`wants`) and rule out (`refuses`), in English whatever they typed, so that code can match them with clothing labels. And it names the wider style that this one falls under (`broader`). Details, and the request in the user's own words, go only to outfit building, never into research or the shared cache.
   - *Surprise:* there is no style to follow, so without more the model fell back on safe sets. Now it gets six of twelve ideas ("something sporty next to something tailored") at random and builds on the three that suit the person. Their needs and answers come first: quiet colours for someone who would rather not be noticed.
   - *Search and store:* two Tavily searches; pages are cleaned, chunked, embedded (`gemini-embedding-001`, 768 dims) and kept in SQLite with sqlite-vec, so the next user of that style reads stored research instead of searching. Stored pages refresh after 30 days. If embeddings are unavailable (the free tier allows 1,000 texts a day, about 15 new styles), pages are stored anyway and ranked by fashion terms instead.
   - *Photos of the style:* beside that research (LangGraph runs both in one step), one more search looks for how the style is photographed. A small model turns the parts about posing and light into a kind of camera, the look on the face, and six places with a pose each. It reads the style's name and public pages, never anything personal. They are kept once per style and month (`shoots`), and a saved brief without them gets them the next time it is asked for. They only steer the drawing and are never shown as facts, so one site is enough. Code drops a pose that sits, holds something or touches a piece of clothing: a pose "touching a necklace" would put one in the picture. It gets 25 seconds and is a bonus: without it the brief is the same, and the drawing imagines a place by itself.
   - *Check:* the model drafts rules with word-for-word quotes. Code confirms each quote is on the page it names and is about the rule, and counts separate sites. A rule is shown only with 2+ sites. The second one needs a quote too, or a sentence that has every word of the rule and isn't against it. Avoid rules always need two quotes, because a sentence with the same words may well praise them. Fewer than 3 such rules: one follow-up search. Still fewer: once, the same for the wider style (smart casual brunch → smart casual), and the user is told. If that fails too, the brief has only the rules that were confirmed, or none, says so, and the outfits follow the user's own words. Verified briefs (4+ rules) are cached; that note never is.
3. **Confirm.** The user unticks rules they don't want. This is the approval step.
4. **Compose (dress graph).** If the user added words of their own under the brief ("Where to?"), a small model first lists what they ask for and rule out there. Code then takes out what they rule out, and what the style avoids unless they asked for it, so no later step has to work for it to stay out; for menswear, skirts and dresses go too. When they want to show something (muscles, legs, a tattoo), a small model first says which of their clothes would hide it, each piece judged alone, and code takes those out as well; coats stay in the cold. The later check used to do this for whole outfits, and it kept looking at the tee and forgetting the jacket over it: asked for muscles, it passed three outfits with jackets. If no outfit is possible without a refused piece, it stays, and the outfit says so. A brief's rules are shared out between the outfits: "track jacket" used to put the same one in all three, so code now asks for another when a top, bottom or jacket is in every outfit. Accessories are a field of their own in the answer: as a sentence in the prompt the Flash Lites skipped it, with 10 of 36 outfits wearing one before and 36 of 36 after. Up to 5 pieces marked **Must wear** come before all of that: every outfit has them, no check takes them off, and code leaves out only what can't be worn at once. The closest of the rest go to the model: at most 20 per category, one of each type and colour before a second of the same. If nothing fits the brief, it still builds the closest outfits and names the missing piece. The model gets the brief, the request as typed ("no jeans", "something red") and those labels, no photos. When a model leaves the trousers or shoes out because none suit the occasion, code adds the closest they own and asks the model whether another suits better. Code rejects made-up garments, duplicates and unwearable outfits (a dress with trousers, two coats, three tops, more than 8 pieces) and allows one repair, also when every outfit wears the same top or bottom and there are others, or when one has nothing they asked for. All good outfits are shown, best match first and different before similar; if the model gives none twice, code picks the closest pieces itself. Above them stands one sentence, written by code, when they are not quite what was asked: "You said no jeans, but nothing else you own completes an outfit", or "No tailored trousers in your wardrobe yet, so these are the closest." The person's needs (show muscles, rain, sore feet) come before the brief: a second call that sees the needs but not the brief flags outfits that go against them (a coat over what they want to show counts, unless it is cold or wet), before and after repair. Code takes a flagged coat or accessory off by itself; other clashes go to repair. If the check fails, the outfits are still returned and the trace counts it, but unchecked ones never replace checked ones. No new model call starts after 95 seconds. Rules the user keeps or removes are fed back to rank rules next time.
5. **Render.** Automatic. Each outfit becomes one generated photo of the user wearing it, or of a model if they have not added their photo. First each garment is cut out of its first photo: one cheap vision call says where it is, and code crops it. A drawing copies any face or room it is shown, so whole photos mixed the user up with whoever wore the clothes in them. If that call fails, whole photos are used and the trace counts it. A picture that is refused, by Cloudflare's filter or by the check for nudity on our own GPU, is tried once more in a calmer pose. The same vision call plays the stylist: how each piece is worn with the others (open over the T-shirt, tucked in, pooling over the shoes, cap forward), a place that suits the style, and what kind of photo it would be. With only a list of clothes, a jacket and the sweatshirt under it were drawn as one piece, and everyone looked like a catalogue. It also says which piece covers which, and code then drops what it says about covered sleeves: told that a shirt under a sweater had its sleeves pushed up, the drawing made the sweater a vest to show them. The order itself is still drawn wrong now and then, a shirt over the sweater in 1 of 4 pictures, though the instruction was right. On our own GPU the user is first cut out of the room in their photo, or the picture shows that room again. What stopped people looking pasted in was light from one side, a shadow on the ground and a natural pose. The place, the pose, the camera and the look on the face come from research when it found them for that style, and outfits take the places in turn. Two things mattered. Said in the middle of the prompt, the camera was ignored and y2k, goth and old money all looked like the same catalogue; as the first words it shows: a hard flash at night, cold blue grain, warm film. And the camera has to be settled before the places: one that had "golden afternoon sun" under a flash came out as neither. Otherwise the same call names a place and three poses that suit the style. Code drops a pose that hides the clothes or puts something in the hands, because the small model names those even when told not to. The GPU sleeps when there is nothing to draw, and is woken while the outfits are still being chosen. The user is drawn from a touched-up copy of their photo: neater hair, clearer skin, better light and a hint of a smile, with the same face, build, age and skin tone. Their own clothes become a plain T-shirt and trousers, because a jumper's sleeves had stayed on under the outfit in 4 pictures of 10; since then, in none of 10. It is made once per photo, before the first picture, and kept on the device; when it can't be made, the photo itself is used. A copy that cuts them off at the edge is made once more, then given up. A phone held close at face height makes the head big and the legs short, and words about it changed nothing, so the drawing server measures them: a small model finds their joints, and when they are under 6.8 heads tall, code shrinks the head by up to 14% and lengthens the legs by up to 10%. Words and numbers about someone's size changed nothing either, so their measurements work the same way: with their height as the scale, code makes the shoulders, chest, waist and hips of the copy up to 15% wider or narrower, and the back and legs longer or shorter (`to_size`). A measurement far from what the photo shows is taken for a slip and left out. Anyone sitting, or whose legs are out of the photo, is left as they are. Asking for this in the outfit's own prompt changed nothing, because the model copies the person it is shown. Only our own GPU does it. The real clothes are shown underneath. This is the main result and most of the cost: about $0.11 for 3 pictures.
6. **Advise** (`suggest.py`). Automatic, once a model's outfits are on screen, so nobody waits for it. A small model gets the brief, the outfits, what was missing while they were made and the wardrobe, all in words, and names up to 3 pieces worth buying. Code drops what the person owns already, be it in another fabric, what they or the style rule out, and a second piece of the same kind. Cloudflare then draws each piece from a description the model wrote; no photo and nothing the person typed goes there. These are ideas, not products: this step sees the wardrobe, so it can't look in shops. When the call fails there is no advice and nothing is said; when only a picture does, the words stand alone.

Every loop is bounded (one question, one follow-up search, one wider style, one repair), and a second pass is a bonus: if it fails or comes back worse, the first answer still stands. `tests/test_loops.py` checks this by playing a model, search and network that misbehave at random. It is cheaper, faster and testable than a free-running agent.

`python -m evals.run e2e` sends 15 messy prompts through both graphs for real, 3 times each, and code checks the outfits. Five of them are held out: score them only after a change, never tune against them.

### The harness

`backend/agent/harness.py` wraps every model and search call. Its limits are code, so no prompt or web page can override them.

| Control | Setting |
|---|---|
| Calls per run | tag 5, style 32, compose 12, week plan 8, render 6, touch-up 4, advice 8, never wear 3 |
| Tokens per run | tag 4k, style 90k, compose 40k, week plan 80k, advice 20k, never wear 5k |
| Daily spend, all users | $1.00 (`AGENT_DAILY_USD`) |
| Rate limits per IP per hour | tag 120, style 20, compose 30, render 60, touch-up 20, advice 30, never wear 30 |
| Embeddings | paced under the free tier's 100 a minute; if room is more than 12 s away, chunks are ranked by fashion terms instead |
| Timeouts | 15 s text, twice 60 s picking outfits with Hydrogen and 30 s with the others, 20 s repairing them, 60 s a week plan, 90 s image; our own GPU gets up to 4 minutes to wake |
| Busy or broken model | next model in the list; Hydrogen gets a second try first when it is busy or silent. A model that fails twice in a row is asked last for 3 minutes, so the next steps don't wait for it too |
| Output | must match a schema, then pass code checks |
| Logs | model, tokens, cost, time and skipped steps; never content (`GET /api/agent/trace`) |

**Hostile web pages.** The stage that reads the web never sees a wardrobe or photo. The stages that do have no web access. The worst a malicious page can do is suggest a bad style rule, which the user sees before it is used.

## Cost

| Step | Cost | Basis |
|---|---|---|
| Label one garment | $0.0005 | measured |
| Check typed text | $0.0002 | measured, 20-case eval |
| Research a new style | $0.005 for the model, plus 3 or 4 searches | measured on goth, old money, y2k; 15–60 s on the free embedding tier. How it is photographed is one of those searches and $0.001–0.002, and adds no wait beside the rest; alone about 4 s |
| Same style again that month, any user | $0 | verified briefs are cached |
| Build outfits | $0 on the free tier; at list price $0.01–0.02 with Hydrogen, $0.002–0.005 with Qwen, $0.001–0.002 with Flash Lite | measured with 17 garments |
| Advice on what to buy, with 3 pictures | $0 on the free tiers; $0.001 at list price for the words | 1–3 s for the words and about 2 s a picture. A piece takes 1% of Cloudflare's free day with FLUX.2 klein 4B |
| One picture on our own GPU | $0.01 once it is awake; $0.11 for 3 pictures with waking it and the quiet minute before it sleeps | measured against Modal's bill, which was 5% less |
| One picture elsewhere | $0 on Cloudflare (a day's free allowance is about 75 with FLUX.2 klein 4B, 4 with FLUX.2 dev), $0.034 on Gemini | Gemini's is the list price, not yet run |

A user with 40 garments who builds outfits 10 times costs about **$1.05** in the first month, of which $1.01 is pictures (3 each time), plus their share of research.

What keeps it cheap: label once, share briefs, and send words instead of photos when choosing outfits. Pictures are the natural thing to charge for.

### Choices behind that

- **Picking outfits (compose, repair and the week plan): `gemini-4-hydrogen`** ($1.50 in, $7.50 out), then open models on Cloudflare and the Flash Lite models in turn. Hydrogen thinks on medium when it first picks outfits: [Artificial Analysis](https://artificialanalysis.ai/models/gemini-4-hydrogen) scores it 36 there and 22 on low. Outfits need the most judgement and few calls. It answers within 22 seconds or not at all: on 2026-12-31 only 1 of 4 calls came back. So it gets two tries of a minute before a small model picks; the user would rather wait than get the small model's outfits. Hydrogen allows only 20 free requests a day, and a dressing or a week plan takes 1 to 3, so busy days end on the later models.
- **Behind Hydrogen, open models on Cloudflare**, so that a silent Google doesn't decide who picks: Qwen3.8-27B, then Gemma 4 26B after Gemini 3.5 Flash Lite, and gpt-oss-120b last. On 2027-01-01 each dressed 3 styles from the same 50 clothes. Qwen needed no repair and took about 8 s; the others needed repairs and put a man in a jumpsuit. That is too few to say Qwen picks better than Flash Lite. All three run with thinking off or low. A pick with Qwen takes about 2% of Cloudflare's free day, twice that with a repair, and the pictures of pieces worth buying share that allowance. Without the Cloudflare keys they are left out.
- **Not on our own GPU.** In the [Arena ranking](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset) of 2026-12-28 none is above Hydrogen (1509). The best that fit one GPU, Gemma 4 31B (1443) and Qwen3.8-27B (1438), are about level with Gemini 3.5 Flash Lite (1435), so waking a GPU for one would add about $0.10 a search (an estimate) for what Cloudflare does free. Qwen3.8-27B is Apache 2.0, so it can move there if the free day gets too short.
- **Looking at photos (labelling, finding garments): the Flash Lite models.** Not Hydrogen: a full wardrobe would use up its day.
- **All other text: `gemini-3.5-flash-lite`** ($0.30 in, $2.50 out per million tokens), falling back to `gemini-3.1-flash-lite`. The 3.1 model is slightly cheaper but often stalled during testing.
- **Thinking: the least each model accepts.** More was tried for reading sources, once per style on 3.1 Flash Lite: 20 rules confirmed instead of 18 on low and 21 instead of 19 on medium, for twice the time. That is too small and too few runs to act on. Not tried yet for the needs check.
- **Images: Qwen-Image-2.1-Turbo on our own GPU** (`backend/modal_app.py`) when it is set up. It takes every garment as a photo of its own, where Cloudflare takes four, and in our tests kept printed words, logos and the face right. The full model drew no better in four times the time; it was the best open model on [Arena's picture-editing list](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset) of 2026-12-16, and 25th of all. An A100 with 80 GB takes about 13 s a picture and 40 s or more to wake; an H100 takes half as long to draw but costs more per search. Photos are read at 768 px: 1024 px took a third longer and looked the same. Pictures are 1280 × 1728: at 1056 × 1408 faces came out smooth as plastic, and 1536 × 2048 took a third longer and looked the same. **Its licence covers research and evaluation only: a public or paid app needs a licence from Qwen, or another model.**
- **Without it, FLUX.2 on Cloudflare**, free up to a daily allowance: klein 4B by default, dev for sharper pictures. Without either, `gemini-3.1-flash-lite-image` ($0.0336 each), half the price of the full Flash image model.
- **Pieces worth buying: always FLUX.2 klein 4B on Cloudflare**, whatever draws the outfits. One plain object on grey needs no sharper model, and the GPU stays for the outfits.
- **Search: Tavily**, not Google Search grounding. Google's terms forbid caching grounded results or showing them to anyone but the person who asked, which rules out shared briefs, and grounding is not on the free API tier. Tavily is reported to include 1,000 free searches a month, then about $0.008 each. Confirm that, and its caching terms, when you sign up.
- **Age.** Google's Gemini terms bar apps aimed at, or likely to be used by, under-18s. The 18+ prompt was removed on request, and the question about age only offers 18 and up; revisit before a public launch.

## Roadmap

| Phase | Work | Done when |
|---|---|---|
| 1. Core | Agent, harness, local storage, new UI | Built |
| 2. Turn it on | Tavily key, Gemini billing, first real try-ons | Done except billing: goth, old money and y2k verify |
| 2b. Real agent | Gate, question, stored research, two-site rule, feedback, evals | Built; gate eval 20/20 |
| 3. Measure | 20 styles by 5 sample wardrobes, scored for rule accuracy, outfit validity and cost | 90% of common styles verify; no invalid outfit reaches the user |
| 4. Web launch | HTTPS hosting, bot check, rate limits that work behind the host's proxy, privacy policy | A stranger can use it safely |
| 5. Stores | Capacitor, native storage, app attestation, paid try-on credits | Approved on both stores |
| 6. Better | On-device labelling, background removal, learning from which looks get saved (kept on device) | |

Known limit: a pending question lives in server memory for 15 minutes, so it is lost on restart (the user just asks again) and needs one server process or a shared store in production.

Before phase 4: there are no accounts, so per-IP limits and the daily cap are the only protection against abuse. That is fine locally and not enough in public.
