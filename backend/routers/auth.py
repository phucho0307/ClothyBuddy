"""Authentication router — signup, login, logout, refresh, me endpoints."""

from datetime import datetime, timezone

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response, status
from slowapi import Limiter
from slowapi.util import get_remote_address
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from config import settings
from db import get_db
from dependencies import get_current_user
from models import User
from schemas.auth import LoginRequest, SignupRequest, TokenResponse, UserResponse
from services.auth import (
    create_access_token,
    create_refresh_token,
    hash_password,
    verify_password,
    verify_token,
)

router = APIRouter(prefix="/auth", tags=["auth"])
limiter = Limiter(key_func=get_remote_address)


def _user_to_response(user: User) -> UserResponse:
    """Convert a User model to a response schema (no secrets)."""
    return UserResponse(
        id=user.id,
        email=user.email,
        username=user.username,
        is_active=user.is_active,
        created_at=user.created_at.isoformat(),
    )


@router.post("/signup", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit("5 per 15 minutes")
async def signup(request: Request, req: SignupRequest, db: AsyncSession = Depends(get_db)):
    """Create a new user account."""
    # Check if email/username already exist.
    result = await db.execute(
        select(User).where((User.email == req.email) | (User.username == req.username))
    )
    if result.scalars().first():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email or username already registered",
        )

    # Create user.
    user = User(
        email=req.email,
        username=req.username,
        hashed_password=hash_password(req.password),
        tokens_invalidated_after=datetime.now(timezone.utc),
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)

    return _user_to_response(user)


@router.post("/login", response_model=UserResponse)
@limiter.limit("5 per 15 minutes")
async def login(request: Request, req: LoginRequest, response: Response, db: AsyncSession = Depends(get_db)):
    """Authenticate and return access/refresh tokens as httpOnly cookies."""
    # Find user by username or email.
    result = await db.execute(
        select(User).where((User.username == req.username) | (User.email == req.username))
    )
    user = result.scalars().first()

    if not user or not verify_password(req.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid credentials",
        )

    # Create tokens.
    access_token = create_access_token(user.id)
    refresh_token = create_refresh_token(user.id)

    # Set httpOnly cookies.
    response.set_cookie(
        "access_token",
        access_token,
        httponly=True,
        secure=settings.environment == "production",
        samesite="lax",
        max_age=settings.access_token_expire_minutes * 60,
    )
    response.set_cookie(
        "refresh_token",
        refresh_token,
        httponly=True,
        secure=settings.environment == "production",
        samesite="strict",
        max_age=settings.refresh_token_expire_days * 86400,
    )

    return _user_to_response(user)


@router.post("/refresh", response_model=UserResponse)
@limiter.limit("5 per 15 minutes")
async def refresh(request: Request, refresh_token: str = Cookie(None), db: AsyncSession = Depends(get_db)):
    """Refresh access token using refresh token."""
    if not refresh_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing refresh token",
        )

    user_id = verify_token(refresh_token)
    if user_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired refresh token",
        )

    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalars().first()

    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found",
        )

    # Issue new access token.
    new_access_token = create_access_token(user.id)
    # (In a more robust system, you'd also verify that the refresh token hasn't been revoked.)

    return _user_to_response(user)


@router.post("/logout")
async def logout(
    response: Response, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    """Logout: clear cookies and invalidate all existing tokens."""
    # Bump tokens_invalidated_after so all existing tokens become invalid.
    user.tokens_invalidated_after = datetime.now(timezone.utc)
    await db.commit()

    # Clear cookies.
    response.delete_cookie("access_token", httponly=True)
    response.delete_cookie("refresh_token", httponly=True)

    return {"message": "Logged out"}


@router.get("/me", response_model=UserResponse)
async def me(user: User = Depends(get_current_user)):
    """Get the current authenticated user."""
    return _user_to_response(user)
