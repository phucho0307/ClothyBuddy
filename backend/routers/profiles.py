"""Profiles router — saved person photos. Mirrors the wardrobe router.

Image bytes live in object storage; rows hold metadata + the object key.
Every endpoint requires auth and only ever touches the current user's rows.
"""

import uuid
from datetime import datetime
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from db import get_db
from dependencies import get_current_user
from models import ProfilePhoto, User
from schemas.profile import ProfilePhotoResponse
from services import storage
from services.images import validate_image

router = APIRouter(prefix="/profiles", tags=["profiles"])


def _to_response(photo: ProfilePhoto) -> ProfilePhotoResponse:
    return ProfilePhotoResponse(
        id=photo.id,
        label=photo.label,
        image_url=f"/api/profiles/{photo.id}/image",
        created_at=photo.created_at.isoformat(),
    )


async def _get_owned_photo(
    photo_id: int, user: User, db: AsyncSession
) -> ProfilePhoto:
    """Fetch a photo belonging to the user, or raise 404."""
    result = await db.execute(
        select(ProfilePhoto).where(
            ProfilePhoto.id == photo_id, ProfilePhoto.user_id == user.id
        )
    )
    photo = result.scalars().first()
    if not photo:
        raise HTTPException(status_code=404, detail="Profile photo not found")
    return photo


@router.get("", response_model=List[ProfilePhotoResponse])
async def list_photos(
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    """List the current user's saved profile photos, oldest first."""
    result = await db.execute(
        select(ProfilePhoto)
        .where(ProfilePhoto.user_id == user.id)
        .order_by(ProfilePhoto.created_at)
    )
    return [_to_response(p) for p in result.scalars().all()]


@router.post("", response_model=ProfilePhotoResponse, status_code=201)
async def upload_photo(
    file: UploadFile = File(...),
    label: Optional[str] = Form(default=""),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Upload a single person photo."""
    data = await file.read()
    validate_image(file, data, f"Photo '{file.filename}'")
    content_type = (file.content_type or "image/jpeg").split(";")[0].strip()

    object_key = f"profiles/{user.id}/{uuid.uuid4().hex}.jpg"
    await storage.upload_image(object_key, data, content_type)

    photo = ProfilePhoto(
        user_id=user.id,
        label=(label or "").strip() or datetime.now().strftime("%b %d"),
        mime_type=content_type,
        object_key=object_key,
    )
    db.add(photo)
    await db.commit()
    await db.refresh(photo)

    return _to_response(photo)


@router.get("/{photo_id}/image")
async def get_photo_image(
    photo_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Stream the photo's image bytes from object storage."""
    photo = await _get_owned_photo(photo_id, user, db)
    data = await storage.get_image(photo.object_key)
    return Response(content=data, media_type=photo.mime_type)


@router.delete("/{photo_id}", status_code=204)
async def delete_photo(
    photo_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Delete a profile photo (row + object)."""
    photo = await _get_owned_photo(photo_id, user, db)
    await storage.delete_image(photo.object_key)
    await db.delete(photo)
    await db.commit()
    return Response(status_code=204)
