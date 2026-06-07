"""Tests for authentication endpoints and service."""

import pytest
from fastapi.testclient import TestClient

from main import app
from services.auth import hash_password, verify_password


client = TestClient(app)


class TestAuthSignup:
    """Test signup endpoint."""

    def test_signup_success(self):
        """Successful signup creates user and returns user data."""
        # Unique creds so the test is idempotent against the shared dev DB.
        import uuid

        u = f"newuser_{uuid.uuid4().hex[:8]}"
        email = f"{u}@example.com"
        resp = client.post(
            "/api/auth/signup",
            json={
                "email": email,
                "username": u,
                "password": "strongpass123",
            },
        )
        assert resp.status_code == 201
        data = resp.json()
        assert data["email"] == email
        assert data["username"] == u
        assert data["id"] > 0

    def test_signup_duplicate_email(self):
        """Signup with existing email returns 409."""
        client.post(
            "/api/auth/signup",
            json={
                "email": "user1@example.com",
                "username": "user1",
                "password": "strongpass123",
            },
        )
        resp = client.post(
            "/api/auth/signup",
            json={
                "email": "user1@example.com",
                "username": "user2",
                "password": "strongpass123",
            },
        )
        assert resp.status_code == 409

    def test_signup_password_too_short(self):
        """Password < 8 chars rejected."""
        resp = client.post(
            "/api/auth/signup",
            json={
                "email": "user@example.com",
                "username": "user",
                "password": "short",
            },
        )
        assert resp.status_code == 422


class TestAuthService:
    """Test password hashing and verification."""

    def test_hash_and_verify_password(self):
        """Password hashing and verification works."""
        password = "mypassword123"
        hashed = hash_password(password)
        assert hashed != password
        assert verify_password(password, hashed)
        assert not verify_password("wrongpassword", hashed)
