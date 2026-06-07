"""Tests for the profile-photo endpoints.

Object storage is mocked; the DB is real. Single module-level TestClient with a
fresh user per test (same approach as test_wardrobe.py).
"""

import uuid
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from main import app
from tests.conftest import make_image_bytes

client = TestClient(app)


def _login_fresh_user():
    u = uuid.uuid4().hex[:10]
    creds = {"email": f"{u}@example.com", "username": u, "password": "password123"}
    client.post("/api/auth/signup", json=creds)
    resp = client.post(
        "/api/auth/login",
        json={"username": creds["username"], "password": creds["password"]},
    )
    assert resp.status_code == 200


def _upload(label="My Look"):
    return client.post(
        "/api/profiles",
        files=[("file", ("me.jpg", make_image_bytes("JPEG"), "image/jpeg"))],
        data={"label": label},
    )


@patch("services.storage.upload_image", new_callable=AsyncMock)
def test_upload_then_list(mock_upload):
    _login_fresh_user()
    resp = _upload()
    assert resp.status_code == 201
    photo = resp.json()
    assert photo["label"] == "My Look"
    assert photo["image_url"].endswith("/image")
    assert mock_upload.await_count == 1

    listed = client.get("/api/profiles")
    assert listed.status_code == 200
    assert any(p["id"] == photo["id"] for p in listed.json())


@patch("services.storage.delete_image", new_callable=AsyncMock)
@patch("services.storage.upload_image", new_callable=AsyncMock)
def test_delete_photo(mock_upload, mock_delete):
    _login_fresh_user()
    photo_id = _upload().json()["id"]
    assert client.delete(f"/api/profiles/{photo_id}").status_code == 204
    assert mock_delete.await_count == 1
    assert all(p["id"] != photo_id for p in client.get("/api/profiles").json())


def test_requires_auth():
    client.cookies.clear()
    assert client.get("/api/profiles").status_code == 401


@patch("services.storage.get_image", new_callable=AsyncMock)
@patch("services.storage.upload_image", new_callable=AsyncMock)
def test_ownership_isolation(mock_upload, mock_get):
    _login_fresh_user()  # user A
    photo_id = _upload().json()["id"]
    _login_fresh_user()  # user B
    assert client.get(f"/api/profiles/{photo_id}/image").status_code == 404
