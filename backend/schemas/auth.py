"""Request/response schemas for authentication."""

from pydantic import BaseModel, EmailStr, Field


class SignupRequest(BaseModel):
    """Signup request: email, username, password."""

    email: EmailStr
    username: str = Field(..., min_length=2, max_length=50)
    password: str = Field(..., min_length=8)


class LoginRequest(BaseModel):
    """Login request: username (or email) and password."""

    username: str  # can be username or email
    password: str


class TokenResponse(BaseModel):
    """Response after successful login/refresh (contains token metadata, not the token itself)."""

    access_token_expires_in: int  # minutes
    refresh_token_expires_in: int  # days
    token_type: str = "bearer"


class UserResponse(BaseModel):
    """User object returned by /auth/me or signup/login (no secrets, no token timestamps)."""

    id: int
    email: str
    username: str
    is_active: bool
    created_at: str
