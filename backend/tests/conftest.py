"""Shared test helpers. No test needs a real key, a database or the network."""

import io

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from main import app


@pytest.fixture
def client():
    return TestClient(app)


def make_image_bytes(fmt: str = "JPEG", size: tuple = (20, 20)) -> bytes:
    """Return minimal valid image bytes for the given format."""
    buf = io.BytesIO()
    Image.new("RGB", size, color=(123, 45, 67)).save(buf, format=fmt)
    return buf.getvalue()
