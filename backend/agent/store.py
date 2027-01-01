"""Server-side state for the agent, all in one SQLite file.

Only public or anonymous data is written here: style briefs, how each style is
photographed, which typed text maps to which style, per-call traces (counts and cost, never content), rule
feedback counts and a daily spend total. Web chunks live in knowledge.py.
Nothing about a user: no photos, wardrobe tags, IPs or identifiers.
"""

import sqlite3
from contextlib import closing
from datetime import datetime, timedelta, timezone

from agent.schemas import Shoot, StyleBrief
from config import settings

SCHEMA = """
CREATE TABLE IF NOT EXISTS briefs (key TEXT PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS shoots (style TEXT PRIMARY KEY, month TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS spend (day TEXT PRIMARY KEY, usd REAL NOT NULL);
CREATE TABLE IF NOT EXISTS aliases (typed TEXT PRIMARY KEY, style TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS feedback (
  style TEXT NOT NULL, rule TEXT NOT NULL, kept INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (style, rule));
CREATE TABLE IF NOT EXISTS traces (
  at TEXT NOT NULL, run TEXT NOT NULL, step TEXT NOT NULL, model TEXT NOT NULL,
  tokens_in INTEGER NOT NULL, tokens_out INTEGER NOT NULL, usd REAL NOT NULL, ms INTEGER NOT NULL);
"""
TRACE_DAYS = 14


def connect() -> sqlite3.Connection:
    db = sqlite3.connect(settings.agent_db_path, timeout=5)
    db.executescript(SCHEMA)
    return db


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _today() -> str:
    return _now().strftime("%Y-%m-%d")


def norm(text: str) -> str:
    return " ".join(text.lower().split())


def _key(style: str, month: str) -> str:
    return f"{month}|{norm(style)}"


# --- Briefs and aliases ----------------------------------------------------

def get_brief(style: str, month: str) -> StyleBrief | None:
    with closing(connect()) as db:
        row = db.execute("SELECT body FROM briefs WHERE key = ?", (_key(style, month),)).fetchone()
    return StyleBrief.model_validate_json(row[0]) if row else None


def put_brief(brief: StyleBrief) -> None:
    with closing(connect()) as db, db:
        db.execute("INSERT OR REPLACE INTO briefs VALUES (?, ?)",
                   (_key(brief.style, brief.month), brief.model_dump_json()))


def get_shoot(style: str, month: str | None = None) -> Shoot | None:
    """How the style is photographed. With a month, only if that is when it was looked up."""
    with closing(connect()) as db:
        row = db.execute("SELECT body FROM shoots WHERE style = ? AND month = coalesce(?, month)", (norm(style), month)).fetchone()
    return Shoot.model_validate_json(row[0]) if row else None


def put_shoot(style: str, month: str, shoot: Shoot) -> None:
    with closing(connect()) as db, db:
        db.execute("INSERT OR REPLACE INTO shoots VALUES (?, ?, ?)", (norm(style), month, shoot.model_dump_json()))


def get_alias(typed: str) -> str | None:
    with closing(connect()) as db:
        row = db.execute("SELECT style FROM aliases WHERE typed = ?", (norm(typed),)).fetchone()
    return row[0] if row else None


def put_alias(typed: str, style: str) -> None:
    with closing(connect()) as db, db:
        db.execute("INSERT OR REPLACE INTO aliases VALUES (?, ?)", (norm(typed), norm(style)))


# --- Feedback --------------------------------------------------------------

def add_feedback(style: str, kept: list[str], removed: list[str]) -> None:
    rows = [(norm(style), norm(r), 1, 0) for r in kept] + [(norm(style), norm(r), 0, 1) for r in removed]
    with closing(connect()) as db, db:
        db.executemany(
            "INSERT INTO feedback VALUES (?, ?, ?, ?) ON CONFLICT(style, rule) DO UPDATE SET "
            "kept = kept + excluded.kept, removed = removed + excluded.removed", rows)


def feedback(style: str) -> dict[str, int]:
    """Net score per rule: kept minus twice removed."""
    with closing(connect()) as db:
        rows = db.execute("SELECT rule, kept - 2 * removed FROM feedback WHERE style = ?",
                          (norm(style),)).fetchall()
    return dict(rows)


# --- Spend and traces ------------------------------------------------------

def spent_today() -> float:
    with closing(connect()) as db:
        row = db.execute("SELECT usd FROM spend WHERE day = ?", (_today(),)).fetchone()
    return row[0] if row else 0.0


def add_spend(usd: float) -> None:
    with closing(connect()) as db, db:
        db.execute(
            "INSERT INTO spend VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET usd = usd + excluded.usd",
            (_today(), usd))


def add_trace(run: str, step: str, model: str, tokens_in: int, tokens_out: int,
              usd: float, ms: int) -> None:
    with closing(connect()) as db, db:
        db.execute("INSERT INTO traces VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                   (_now().isoformat(timespec="seconds"), run, step, model, tokens_in, tokens_out, usd, ms))
        db.execute("DELETE FROM traces WHERE at < ?",
                   ((_now() - timedelta(days=TRACE_DAYS)).isoformat(timespec="seconds"),))


def trace_summary() -> list[dict]:
    """Today's calls per step: count, tokens, cost and average time."""
    with closing(connect()) as db:
        rows = db.execute(
            "SELECT run, step, COUNT(*), SUM(tokens_in), SUM(tokens_out), SUM(usd), AVG(ms) "
            "FROM traces WHERE at >= ? GROUP BY run, step ORDER BY run, step", (_today(),)).fetchall()
    keys = ("run", "step", "calls", "tokens_in", "tokens_out", "usd", "avg_ms")
    return [dict(zip(keys, (*r[:5], round(r[5], 6), int(r[6])))) for r in rows]
