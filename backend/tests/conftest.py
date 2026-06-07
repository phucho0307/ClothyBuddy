"""
Shared fixtures for the backend test suite.
"""
import io
import os

import pytest
from fastapi.testclient import TestClient
from PIL import Image

# Point at a fake key so the app doesn't crash on import
os.environ.setdefault("GEMINI_API_KEY", "test-key-not-real")
# Use NullPool for the async engine so DB connections aren't reused across the
# per-request event loops TestClient creates (avoids "Event loop is closed").
os.environ.setdefault("TESTING", "1")

from main import app  # noqa: E402  (import after env is set)
from routers.auth import limiter as _auth_limiter  # noqa: E402

# Disable auth rate limiting in tests — many signups/logins across the suite
# would otherwise trip the 5-per-15-min limit from the single test IP.
_auth_limiter.enabled = False
app.state.limiter.enabled = False


@pytest.fixture
def client():
    """Synchronous ASGI test client, authenticated as a fresh user.

    Most endpoints (outfits generation, wardrobe, profiles) require auth, so the
    fixture signs up + logs in a unique user and leaves the auth cookies set.
    """
    import uuid

    with TestClient(app) as c:
        u = uuid.uuid4().hex[:10]
        creds = {"email": f"{u}@example.com", "username": u, "password": "password123"}
        c.post("/api/auth/signup", json=creds)
        c.post("/api/auth/login", json={"username": u, "password": creds["password"]})
        yield c


def make_image_bytes(fmt: str = "JPEG", size: tuple = (20, 20)) -> bytes:
    """Return minimal valid image bytes for the given format."""
    img = Image.new("RGB", size, color=(123, 45, 67))
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    return buf.getvalue()


@pytest.fixture
def jpeg_image():
    return make_image_bytes("JPEG")


@pytest.fixture
def png_image():
    return make_image_bytes("PNG")


# A realistic-looking mock response from generate_outfit_visualizations
MOCK_OUTFITS = [
    {
        "index": i + 1,
        "name": f"Outfit {i + 1}",
        "items_used": [f"Item {i + 1}: blue jeans"],
        "styling_notes": "Tuck the shirt in.",
        "image_data": "aGVsbG8=",  # base64 "hello"
        "image_mime": "image/png",
        "has_image": True,
        "caption": f"Caption {i + 1}",
        "error": None,
    }
    for i in range(3)
]
