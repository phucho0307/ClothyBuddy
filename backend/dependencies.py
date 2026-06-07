"""FastAPI dependencies for authentication."""

from typing import Optional

from fastapi import Cookie, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from db import get_db
from models import User
from services.auth import verify_token


async def get_current_user(
    access_token: str = Cookie(None), db: AsyncSession = Depends(get_db)
) -> User:
    """Required auth dependency. Returns the authenticated user.

    Raises 401 if token is missing, invalid, expired, or revoked.
    """
    if not access_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing token")

    user_id = verify_token(access_token)
    if user_id is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")

    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalars().first()

    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found")

    return user


async def get_current_user_optional(
    access_token: str = Cookie(None), db: AsyncSession = Depends(get_db)
) -> Optional[User]:
    """Optional auth dependency. Returns the user if valid token, or None if no token.

    Raises 401 only if a token is present but invalid/revoked.
    This is used by endpoints that support both authenticated and anonymous access.
    """
    if not access_token:
        return None

    user_id = verify_token(access_token)
    if user_id is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")

    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalars().first()

    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found")

    return user

