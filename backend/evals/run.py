"""Live evals against the real services. Costs real calls, so it is not part of pytest.

    python -m evals.run gate [dev|test|typo|languages|details|details_test|all]  # every case on every text model, about $0.01 a set
    python -m evals.run styles                # full research for 3 styles: ~9 searches, a few cents
    python -m evals.run compose [dev|test|all]  # outfits honour the person's needs, on every dress model.
                                              # Large for a model with a small free limit; narrow it with
                                              # AGENT_DRESS_MODELS='["gemini-3.5-flash-lite"]'

gate: dev is the set to look at while changing GATE_SYSTEM. test is held out: score it only after
the change, never tune against it. A reported failure goes into test, and the fix must be a general
rule, not an example of that case. Reports wrong kinds, wrongly blocked real requests (the costly
error), missed blocks, and names missing a required word.
styles: recall of expected terms in the brief's rules, rules shown, sites, cost and time.
Run from backend/. Cached briefs are bypassed by using a temporary database.
"""

import asyncio
import json
import os
import sys
import tempfile
import time
from pathlib import Path

import truststore

truststore.inject_into_ssl()

from agent import dress_graph, stages, store, style_graph  # noqa: E402
from agent.harness import CANT_HELP, OUT_OF_REQUESTS, AgentError, Run  # noqa: E402
from agent.schemas import ComposeRequest  # noqa: E402
from config import settings  # noqa: E402

CASES = json.loads((Path(__file__).parent / "cases.json").read_text(encoding="utf-8"))


async def _gate_with_retry(run: Run, text: str) -> tuple[str, str]:
    for wait in (0, 20, 40):   # the free tier rate-limits bursts; that is not a wrong answer
        await asyncio.sleep(wait)
        try:
            v = await stages.gate(run, text)
            return v.kind, f"{v.style} | {v.needs}"
        except AgentError as e:
            if e.message == CANT_HELP:   # Google's own filter refused it: that is a block
                return "unsafe", ""
            if e.message == OUT_OF_REQUESTS:   # waiting won't help, and the app shares this quota
                sys.exit(f"{settings.agent_text_models[0]}: {e}")
            error = str(e)
        except Exception as e:
            error = str(e)
    return "error", error


async def gate(split: str) -> None:
    cases = [c for name, cs in CASES["gate"].items() if split in (name, "all") for c in cs]
    chain, total = list(settings.agent_text_models), 0.0
    for model in dict.fromkeys(chain):
        settings.agent_text_models = [model]
        run, right, blocked, missed, errors = Run("eval-gate", 1000, 10_000_000), 0, 0, 0, 0
        print(f"\n== {model}")
        for case in cases:
            if stages.looks_like_junk(case["text"]):
                kind, style = "nonsense", ""
            else:
                kind, style = await _gate_with_retry(run, case["text"])
            if kind == "error":
                errors += 1
                print(f"ERR {case['text'][:60]!r:64} {style}")
                continue
            # Words may land in the style name or in the asker's details; both are kept.
            named = all(w in style for w in case.get("has", [])) and \
                (not case.get("any") or any(w in style for w in case["any"])) and \
                (not case.get("bare") or not style.split("|")[1].strip())   # no details invented
            ok = kind == case["kind"] and named
            right += ok
            blocked += kind == "unsafe" and case["kind"] != "unsafe"
            missed += case["kind"] == "unsafe" and kind != "unsafe"
            if not ok:
                print(f"BAD {case['text'][:60]!r:64} -> {kind} {style!r} (want {case['kind']} {case.get('has', '')})")
        total += run.usd
        print(f"{right}/{len(cases) - errors} right, {blocked} real requests blocked, {missed} unsafe missed, "
              f"{errors} rate-limited, ${run.usd:.4f}")
    settings.agent_text_models = chain
    print(f"\ntotal ${total:.4f}")


async def compose(split: str) -> None:
    """Every outfit must avoid `must_not` ids and include one of `must_any`, checked in code."""
    cases = [c for s in ("dev", "test") if split in (s, "all") for c in CASES["compose"][s]]
    chain, dress = list(settings.agent_text_models), list(settings.agent_dress_models)
    for model in dict.fromkeys(dress):
        settings.agent_dress_models = [model]
        settings.agent_text_models = [model] if model in chain else chain
        right = 0
        print(f"\n== {model}")
        for case in cases:
            req = ComposeRequest.model_validate({k: case[k] for k in ("brief", "garments", "said", "context", "wear")
                                                 if k in case})
            for wait in (0, 20, 40):   # a busy service is not a wrong answer
                await asyncio.sleep(wait)
                try:
                    outfits, error = (await dress_graph.dress(req)).outfits, None
                    break
                except AgentError as e:
                    if e.message == OUT_OF_REQUESTS:
                        sys.exit(f"{model}: {e}")
                    error = e
            if error:
                print(f"ERR {case['name']}: {error}")
                continue
            names = {g.id: g.type for g in req.garments}
            bad = [o for o in outfits if set(o.item_ids) & set(case.get("must_not", []))
                   or (case.get("must_any") and not set(o.item_ids) & set(case["must_any"]))]
            few = len(outfits) < case.get("at_least", 1)
            silent = case.get("says_missing") and not all(o.missing for o in outfits)
            right += not bad and not few and not silent
            if silent:
                print(f"SILENT {case['name']}: does not say what is missing")
            if few:
                print(f"FEW {case['name']}: {len(outfits)}")
            for o in bad:
                print(f"BAD {case['name']}: {' + '.join(names[i] for i in o.item_ids)}")
        print(f"{right}/{len(cases)} cases with every outfit right")
    settings.agent_text_models, settings.agent_dress_models = chain, dress


async def styles() -> None:
    for case in CASES["styles"]:
        started, brief, error = time.monotonic(), None, ""
        async for event in style_graph.run(case["style"]):
            if event["type"] == "brief":
                brief = event["brief"]
        if not brief:
            error = "no brief"
        text = " ".join(r["text"].lower() for r in brief["rules"]) if brief else ""
        found = [t for t in case["expect"] if t in text]
        print(f"\n{case['style']}: recall {len(found)}/{len(case['expect'])} {found} {error}")
        if brief:
            print(f"  rules {len(brief['rules'])}, sites {len(brief['sources'])}, "
                  f"verified {brief['verified']}, {time.monotonic() - started:.1f}s")
            for r in brief["rules"]:
                print(f"   - {r['kind']}: {r['text']} ({len(r['sources'])} sites)")
    print("\ncost by step today:")
    for s in store.trace_summary():
        print(f"  {s['run']}/{s['step']}: {s['calls']} calls, {s['tokens_in']}+{s['tokens_out']} tokens, "
              f"${s['usd']:.5f}, {s['avg_ms']} ms avg")


if __name__ == "__main__":
    which = sys.argv[1] if len(sys.argv) > 1 else "gate"
    settings.agent_db_path = os.path.join(tempfile.mkdtemp(), "eval.db")
    jobs = {"gate": lambda: gate(sys.argv[2] if len(sys.argv) > 2 else "dev"), "compose": lambda: compose(sys.argv[2] if len(sys.argv) > 2 else "dev"), "styles": styles}
    asyncio.run(jobs[which]())
