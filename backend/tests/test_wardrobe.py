"""Tests for the wardrobe endpoints.

Object storage is mocked (services.storage.*); the DB is real (matching the
auth tests, which also hit Postgres). A single module-level TestClient is used
(like test_auth.py) to avoid per-test event-loop churn against the module-level
async engine on Windows. Each test uses a fresh user so runs don't collide.
"""

import uuid
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from main import app
from tests.conftest import make_image_bytes

client = TestClient(app)


def _login_fresh_user():
    """Sign up + log in a brand-new user; cookies land on the shared client."""
    u = uuid.uuid4().hex[:10]
    creds = {"email": f"{u}@example.com", "username": u, "password": "password123"}
    client.post("/api/auth/signup", json=creds)
    resp = client.post(
        "/api/auth/login",
        json={"username": creds["username"], "password": creds["password"]},
    )
    assert resp.status_code == 200
    return creds


def _upload(name="shirt.jpg", category="clothes", content_type="image/jpeg"):
    return client.post(
        "/api/wardrobe",
        files=[("files", (name, make_image_bytes("JPEG"), content_type))],
        data={"categories": category},
    )


@patch("services.storage.get_image", new_callable=AsyncMock)
@patch("services.storage.upload_image", new_callable=AsyncMock)
def test_upload_then_list(mock_upload, mock_get):
    _login_fresh_user()
    resp = _upload()
    assert resp.status_code == 201
    items = resp.json()
    assert len(items) == 1
    assert items[0]["category"] == "clothes"
    assert items[0]["usage_count"] == 0
    assert items[0]["image_url"].endswith("/image")
    assert mock_upload.await_count == 1

    listed = client.get("/api/wardrobe")
    assert listed.status_code == 200
    assert any(i["id"] == items[0]["id"] for i in listed.json())


@patch("services.storage.delete_image", new_callable=AsyncMock)
@patch("services.storage.upload_image", new_callable=AsyncMock)
def test_delete_item(mock_upload, mock_delete):
    _login_fresh_user()
    item_id = _upload().json()[0]["id"]
    resp = client.delete(f"/api/wardrobe/{item_id}")
    assert resp.status_code == 204
    assert mock_delete.await_count == 1
    assert all(i["id"] != item_id for i in client.get("/api/wardrobe").json())


def test_requires_auth():
    """Unauthenticated requests are rejected."""
    client.cookies.clear()
    assert client.get("/api/wardrobe").status_code == 401


@patch("services.storage.upload_image", new_callable=AsyncMock)
def test_rejects_non_image(mock_upload):
    _login_fresh_user()
    resp = client.post(
        "/api/wardrobe",
        files=[("files", ("doc.txt", b"not an image", "text/plain"))],
        data={"categories": "clothes"},
    )
    assert resp.status_code == 400
    assert mock_upload.await_count == 0


@patch("services.storage.get_image", new_callable=AsyncMock)
@patch("services.storage.upload_image", new_callable=AsyncMock)
def test_ownership_isolation(mock_upload, mock_get):
    """User B cannot read user A's item image."""
    _login_fresh_user()  # user A
    item_id = _upload().json()[0]["id"]

    _login_fresh_user()  # user B (cookies overwritten)
    assert client.get(f"/api/wardrobe/{item_id}/image").status_code == 404
