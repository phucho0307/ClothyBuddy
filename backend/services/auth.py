"""Authentication service — password hashing, JWT creation/verification."""

import hashlib
import hmac
from datetime import datetime, timedelta, timezone
from typing import Optional

from jose import JWTError, jwt

from config import settings
from models import User


def hash_password(password: str) -> str:
    """Hash a plaintext password using PBKDF2."""
    # Simple PBKDF2 hash: iterations=100000, salt embedded in hash.
    salt = settings.jwt_secret_key[:16]  # Use part of secret as deterministic salt
    key = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 100000)
    return key.hex()


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verify plaintext against hash."""
    try:
        return hmac.compare_digest(hash_password(plain_password), hashed_password)
    except Exception:
        return False


def create_access_token(user_id: int, expires_in_minutes: Optional[int] = None) -> str:
    """Create a short-lived access token."""
    if expires_in_minutes is None:
        expires_in_minutes = settings.access_token_expire_minutes
    expire = datetime.now(timezone.utc) + timedelta(minutes=expires_in_minutes)
    payload = {"sub": str(user_id), "exp": expire}
    return jwt.encode(payload, settings.jwt_secret_key, algorithm="HS256")


def create_refresh_token(user_id: int, expires_in_days: Optional[int] = None) -> str:
    """Create a long-lived refresh token."""
    if expires_in_days is None:
        expires_in_days = settings.refresh_token_expire_days
    expire = datetime.now(timezone.utc) + timedelta(days=expires_in_days)
    payload = {"sub": str(user_id), "type": "refresh", "exp": expire}
    return jwt.encode(payload, settings.jwt_secret_key, algorithm="HS256")


def verify_token(token: str) -> Optional[int]:
    """Verify a token and return the user_id (sub claim).

    Returns None if token is invalid, expired, or tampered with.
    """
    try:
        payload = jwt.decode(token, settings.jwt_secret_key, algorithms=["HS256"])
        user_id_str: str = payload.get("sub")
        if user_id_str is None:
            return None
        return int(user_id_str)
    except (JWTError, ValueError):
        return None


def is_token_revoked(token_issued_at: datetime, user: User) -> bool:
    """Check if a token has been revoked via the user's tokens_invalidated_after timestamp.

    If the token was issued before tokens_invalidated_after, it's revoked.
    """
    # Ensure both datetimes are timezone-aware for comparison.
    if token_issued_at.tzinfo is None:
        token_issued_at = token_issued_at.replace(tzinfo=timezone.utc)
    if user.tokens_invalidated_after.tzinfo is None:
        user.tokens_invalidated_after = user.tokens_invalidated_after.replace(
            tzinfo=timezone.utc
        )
    return token_issued_at < user.tokens_invalidated_after
