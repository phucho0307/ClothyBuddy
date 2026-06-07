import os
from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from dotenv import load_dotenv
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from slowapi import Limiter
from slowapi.util import get_remote_address

load_dotenv()

from config import settings
from db import get_db
from routers import outfits, catalog, auth, wardrobe, profiles
from services import storage

app = FastAPI(
    title="Outfit Visualizer API",
    version="1.0.0",
    description="AI-powered outfit visualization using Google Gemini.",
)

# CORS with credentials support (Phase 2: auth).
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Rate limiting (Phase 2: auth endpoints).
limiter = Limiter(key_func=get_remote_address)
app.state.limiter = limiter

app.include_router(auth.router, prefix="/api")
app.include_router(outfits.router, prefix="/api")
app.include_router(catalog.router, prefix="/api")
app.include_router(wardrobe.router, prefix="/api")
app.include_router(profiles.router, prefix="/api")


@app.on_event("startup")
async def _ensure_storage_bucket():
    """Create the object-storage bucket on startup if it doesn't exist.

    Best-effort: if storage is unreachable at boot, log and continue so the
    rest of the API (health, auth) still works; per-request storage ops will
    surface the real error.
    """
    try:
        await storage.ensure_bucket()
    except Exception as exc:  # noqa: BLE001 - intentional best-effort
        print(f"[startup] object-storage bucket init skipped: {exc}")


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    return JSONResponse(
        status_code=500,
        content={"detail": f"Internal server error: {type(exc).__name__}"},
    )


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/health/db")
async def health_db(db: AsyncSession = Depends(get_db)):
    """Verify the database is reachable. Returns 500 if the connection fails."""
    await db.execute(text("SELECT 1"))
    return {"status": "ok", "database": "connected"}
