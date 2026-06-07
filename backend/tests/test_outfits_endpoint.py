"""
Endpoint-level integration tests: verify the route correctly wires through
to the Gemini service and handles service-level failures gracefully.
"""
from unittest.mock import AsyncMock, patch

import pytest

from tests.conftest import make_image_bytes, MOCK_OUTFITS

URL = "/api/outfits/generate"

VALID_FILES = lambda: [  # noqa: E731
    ("person_image", ("me.jpg", make_image_bytes(), "image/jpeg")),
    ("clothing_images", ("shirt.jpg", make_image_bytes(), "image/jpeg")),
]

VALID_DATA = {
    "style": "streetwear",
    "weather": "cold",
    "time_of_day": "evening",
    "occasion": "party",
    "notes": "no hats",
}


def test_endpoint_passes_constraints_to_service(client):
    """The constraints dict reaching the service should match what the user sent."""
    captured = {}

    async def fake_generate(**kwargs):
        captured.update(kwargs)
        return MOCK_OUTFITS

    with patch("routers.outfits.generate_outfit_visualizations", side_effect=fake_generate):
        r = client.post(URL, files=VALID_FILES(), data=VALID_DATA)

    assert r.status_code == 200
    c = captured["constraints"]
    assert c["style"] == "streetwear"
    assert c["weather"] == "cold"
    assert c["time_of_day"] == "evening"
    assert c["occasion"] == "party"
    assert c["notes"] == "no hats"


def test_endpoint_passes_correct_image_count_to_service(client):
    files = [("person_image", ("me.jpg", make_image_bytes(), "image/jpeg"))]
    for i in range(5):
        files.append(("clothing_images", (f"item{i}.jpg", make_image_bytes(), "image/jpeg")))

    captured = {}

    async def fake_generate(**kwargs):
        captured.update(kwargs)
        return MOCK_OUTFITS

    with patch("routers.outfits.generate_outfit_visualizations", side_effect=fake_generate):
        r = client.post(URL, files=files, data=VALID_DATA)

    assert r.status_code == 200
    assert len(captured["clothing_items"]) == 5


def test_service_exception_propagates_as_500():
    import uuid

    from fastapi.testclient import TestClient
    from main import app

    async def boom(**kwargs):
        raise RuntimeError("Gemini exploded")

    # raise_server_exceptions=False makes the client return 500 instead of re-raising
    with TestClient(app, raise_server_exceptions=False) as c:
        u = uuid.uuid4().hex[:10]
        c.post("/api/auth/signup", json={"email": f"{u}@example.com", "username": u, "password": "password123"})
        c.post("/api/auth/login", json={"username": u, "password": "password123"})
        with patch("routers.outfits.generate_outfit_visualizations", side_effect=boom):
            r = c.post(URL, files=VALID_FILES(), data=VALID_DATA)

    assert r.status_code == 500


def test_partial_image_failure_still_returns_200(client):
    """If some outfits fail image gen, the endpoint still returns 200 with partial data."""
    partial = [
        {**MOCK_OUTFITS[0], "has_image": True},
        {**MOCK_OUTFITS[1], "has_image": False, "image_data": None, "error": "quota exceeded"},
        {**MOCK_OUTFITS[2], "has_image": True},
    ]
    with patch(
        "routers.outfits.generate_outfit_visualizations",
        new=AsyncMock(return_value=partial),
    ):
        r = client.post(URL, files=VALID_FILES(), data=VALID_DATA)

    assert r.status_code == 200
    outfits = r.json()["outfits"]
    has_images = [o["has_image"] for o in outfits]
    assert has_images == [True, False, True]
    assert outfits[1]["error"] == "quota exceeded"


def test_empty_notes_stripped_whitespace(client):
    data = {**VALID_DATA, "notes": "  "}  # whitespace-only
    with patch(
        "routers.outfits.generate_outfit_visualizations",
        new=AsyncMock(return_value=MOCK_OUTFITS),
    ) as mock:
        r = client.post(URL, files=VALID_FILES(), data=data)

    assert r.status_code == 200
    call_kwargs = mock.call_args.kwargs
    assert call_kwargs["constraints"]["notes"] == ""


def test_content_type_normalized(client):
    """Content-type with charset suffix (e.g. image/jpeg; charset=...) should be accepted."""
    files = [
        ("person_image", ("me.jpg", make_image_bytes(), "image/jpeg; charset=utf-8")),
        ("clothing_images", ("shirt.jpg", make_image_bytes(), "image/jpeg")),
    ]
    with patch(
        "routers.outfits.generate_outfit_visualizations",
        new=AsyncMock(return_value=MOCK_OUTFITS),
    ):
        r = client.post(URL, files=files, data=VALID_DATA)

    assert r.status_code == 200
