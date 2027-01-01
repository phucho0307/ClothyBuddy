"""The knowledge store: public fashion pages, cleaned, chunked and embedded.

Only web text found by research goes in here. Never a wardrobe, a photo or
anything a user typed. Pages are split at their own headings and lists, each
chunk is tagged by code (site, date, style, fashion terms), and retrieval sends
the model a dozen relevant chunks instead of whole pages.
"""

import hashlib
import re
import sqlite3
import struct
from contextlib import closing
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

import sqlite_vec

from agent.harness import AgentError, Run
from agent.store import norm
from config import settings

CHUNK_CHARS = 900
MIN_CHUNK_CHARS = 40
FRESH_DAYS = 30          # chunks older than this don't count as fresh research
ENOUGH_CHUNKS, ENOUGH_SITES = 12, 3   # stored research that lets a run skip searching
TOP_K, PER_PAGE = 12, 3
EMBED_PER_PAGE = 4      # only a page's most fashion-dense chunks are embedded

SCHEMA = """
CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY, hash TEXT UNIQUE NOT NULL, style TEXT NOT NULL, url TEXT NOT NULL,
  domain TEXT NOT NULL, title TEXT NOT NULL, fetched TEXT NOT NULL, terms TEXT NOT NULL,
  text TEXT NOT NULL, vec BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS chunks_style ON chunks (style, fetched);
"""

# Lines that are site furniture, not fashion writing.
BOILERPLATE = re.compile(
    r"cookie|subscribe|newsletter|sign (in|up)|log ?in|add to (cart|bag)|privacy policy|terms of "
    r"(use|service)|all rights reserved|©|share (on|this)|follow us|skip to|read more|related posts|"
    r"free shipping|shop now|advertisement|affiliate", re.I)

TERMS = set("""
coat jacket blazer cardigan sweater jumper hoodie shirt blouse tee t-shirt tank top corset bodysuit
vest waistcoat trench parka puffer cape poncho dress skirt mini midi maxi gown slip jumpsuit romper
trousers pants jeans shorts leggings cargo chinos joggers boots loafers sneakers trainers heels
platform pumps sandals mules oxfords brogues flats bag belt hat beanie cap scarf gloves socks tights
stockings jewellery jewelry necklace choker earrings rings sunglasses harness chain
velvet lace leather denim silk satin linen cotton wool cashmere tweed corduroy knit mesh fishnet
chiffon tulle suede fur faux pvc latex nylon jersey flannel
black white grey gray red burgundy navy blue green olive brown beige cream ivory camel tan pink
purple plum silver gold neutral monochrome pastel neon
oversized fitted tailored cropped flared wide straight slim loose relaxed structured layered
high-waisted low-rise baggy boxy draped pleated ruffled distressed vintage
""".split())


# Words of someone explaining how to take a picture.
PHOTO = re.compile(
    r"\b(pos(?:e|es|ing)|photo\w*|shoot\w*|camera|flash|film|lens|light\w*|lit|backdrop|background|location|setting|stand\w*|"
    r"lean\w*|walk\w*|gaze|expression|mood|hands?|pocket\w*|hips?|shoulder|angle|candid|grain\w*)\b", re.I)


def _connect() -> sqlite3.Connection:
    db = sqlite3.connect(settings.agent_db_path, timeout=5)
    db.enable_load_extension(True)
    sqlite_vec.load(db)
    db.enable_load_extension(False)
    db.executescript(SCHEMA)
    return db


def _now() -> datetime:
    return datetime.now(timezone.utc)


def domain(url: str) -> str:
    return (urlsplit(url).hostname or "").removeprefix("www.")


def _pack(vec: list[float]) -> bytes:
    return struct.pack(f"{len(vec)}f", *vec)


# --- Data processing (code only, no model) ---------------------------------

def clean(markdown: str) -> str:
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", markdown)          # images
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)           # links keep their words
    text = re.sub(r"<[^>]+>", "", text)                             # stray html
    lines = []
    for line in text.splitlines():
        line = re.sub(r"[ \t]+", " ", line).strip()
        if not line:
            lines.append("")
        elif not BOILERPLATE.search(line) and not re.fullmatch(r"[#*_\-|=:. ]+", line):
            lines.append(line)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def _sentences(block: str) -> list[str]:
    return [s for s in re.split(r"(?<=[.!?])\s+", block) if s]


def chunk(markdown: str) -> list[str]:
    """Split at headings, keep paragraphs and lists whole, pack up to CHUNK_CHARS.
    Each chunk starts with its section heading, so it still makes sense alone."""
    chunks: list[str] = []
    heading, current = "", ""

    def flush():
        nonlocal current
        body = current.strip()
        if len(body) >= MIN_CHUNK_CHARS:
            chunks.append(f"{heading}\n{body}" if heading else body)
        current = ""

    for block in re.split(r"\n\s*\n", clean(markdown)):
        block = block.strip()
        if re.match(r"#{1,6} ", block) and "\n" not in block:
            flush()
            heading = block.lstrip("# ").strip()[:120]
            continue
        pieces = [block] if len(block) <= CHUNK_CHARS else _sentences(block)
        for piece in pieces:
            if current and len(current) + len(piece) + 2 > CHUNK_CHARS:
                flush()
            current += ("\n\n" if current else "") + piece[:CHUNK_CHARS]
    flush()
    return chunks


def terms(text: str) -> list[str]:
    words = set(re.findall(r"[a-z][a-z\-]+", text.lower()))
    return sorted(words & TERMS)


# --- Store and retrieve ----------------------------------------------------

def fresh_coverage(style: str) -> tuple[int, int]:
    """How many fresh chunks, from how many sites, are stored for this style."""
    since = (_now() - timedelta(days=FRESH_DAYS)).isoformat()
    with closing(_connect()) as db:
        row = db.execute("SELECT COUNT(*), COUNT(DISTINCT domain) FROM chunks WHERE style = ? "
                         "AND fetched >= ?", (norm(style), since)).fetchone()
    return row[0], row[1]


def has_enough(style: str) -> bool:
    count, sites = fresh_coverage(style)
    return count >= ENOUGH_CHUNKS and sites >= ENOUGH_SITES


def best_chunks(markdown: str) -> list[str]:
    """A page's EMBED_PER_PAGE chunks with the most fashion terms, in page order.
    Chunks naming none are never retrieved, so they are never paid for."""
    scored = [(len(terms(c)), i, c) for i, c in enumerate(chunk(markdown))]
    top = sorted((s for s in scored if s[0]), key=lambda s: (-s[0], s[1]))[:EMBED_PER_PAGE]
    return [c for _, _, c in sorted(top, key=lambda s: s[1])]


def photo_notes(markdown: str) -> str:
    """The parts of a page that say most about taking a picture. Empty when none does."""
    scored = [(len({w.lower() for w in PHOTO.findall(c)}), -i, c) for i, c in enumerate(chunk(markdown))]
    return "\n".join(c for n, _, c in sorted(scored, reverse=True)[:PER_PAGE] if n > 1)


async def ingest(run: Run, style: str, pages: list[dict]) -> int:
    """Chunk and embed pages. Chunks already embedded only get today's date. Returns chunks added."""
    fetched, new = _now().isoformat(), {}
    with closing(_connect()) as db, db:
        for page in pages:
            for text in best_chunks(page["text"]):
                digest = hashlib.sha256(f"{norm(style)}|{text}".encode()).hexdigest()
                # Seen again today, so it is fresh again; without this it would expire for good.
                known = db.execute("UPDATE chunks SET fetched = ? WHERE hash = ? AND length(vec) > 0",
                                   (fetched, digest)).rowcount
                if not known:
                    new[digest] = (digest, page, text)
    if not new:
        return 0
    rows = list(new.values())
    try:
        vectors = await run.embed("embed", [text for _, _, text in rows])
    except AgentError:   # embeddings unavailable (e.g. the free daily quota): keep the text anyway
        vectors = [None] * len(rows)
    with closing(_connect()) as db, db:
        db.executemany(
            "INSERT OR REPLACE INTO chunks (hash, style, url, domain, title, fetched, terms, text, vec) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [(digest, norm(style), page["url"], domain(page["url"]), page["title"][:300], fetched,
              ",".join(terms(text)), text, _pack(vec) if vec else b"")
             for (digest, page, text), vec in zip(rows, vectors)])
    return len(rows)


async def retrieve(run: Run, style: str, k: int = TOP_K) -> list[dict]:
    """The k chunks closest to what a brief needs, at most PER_PAGE from one page,
    grouped back into pages: [{title, url, text}]."""
    query = f"{style} style: key garments, colours, fabrics, silhouette, accessories, what to avoid"
    try:
        [qvec] = await run.embed("embed-query", [query], query=True)
        qblob = _pack(qvec)
    except AgentError:   # no embeddings: rank by how many fashion terms a chunk names
        qblob = None
    since = (_now() - timedelta(days=FRESH_DAYS)).isoformat()
    with closing(_connect()) as db:
        # Closest meaning first; chunks stored without a vector follow, most fashion terms first.
        rows = db.execute(
            "SELECT url, title, text, terms, "
            "CASE WHEN ?1 IS NOT NULL AND length(vec) > 0 THEN vec_distance_cosine(vec, ?1) END AS d "
            "FROM chunks WHERE style = ?2 AND fetched >= ?3 "
            "ORDER BY d IS NULL, d, length(terms) - length(replace(terms, ',', '')) DESC LIMIT ?4",
            (qblob, norm(style), since, k * 4)).fetchall()
    pages: dict[str, dict] = {}
    taken = 0
    for url, title, text, found, _ in rows:
        # Chunks that name no fashion term at all are rarely useful evidence.
        if not found or taken >= k:
            continue
        page = pages.setdefault(url, {"title": title, "url": url, "parts": []})
        if len(page["parts"]) < PER_PAGE:
            page["parts"].append(text)
            taken += 1
    return [{"title": p["title"], "url": p["url"], "text": "\n\n".join(p["parts"])}
            for p in pages.values()]
