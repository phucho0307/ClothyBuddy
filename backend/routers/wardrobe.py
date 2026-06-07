"""Wardrobe router — list, upload, delete, usage, and image serving.

Image bytes live in object storage; rows hold metadata + the object key.
Every endpoint requires auth and only ever touches the current user's rows.
"""

import uuid
from typing import List

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from db import get_db
from dependencies import get_current_user
from models import User, WardrobeItem
from schemas.wardrobe import UsageRequest, WardrobeItemResponse
from services import storage
from services.images import validate_image

router = APIRouter(prefix="/wardrobe", tags=["wardrobe"])

ALLOWED_CATEGORIES = {"clothes", "shoes", "accessories"}
DEFAULT_CATEGORY = "clothes"


def _to_response(item: WardrobeItem) -> WardrobeItemResponse:
    return WardrobeItemResponse(
        id=item.id,
        name=item.name,
        category=item.category,
        usage_count=item.usage_count,
        image_url=f"/api/wardrobe/{item.id}/image",
        created_at=item.created_at.isoformat(),
    )


async def _get_owned_item(item_id: int, user: User, db: AsyncSession) -> WardrobeItem:
    """Fetch an item belonging to the user, or raise 404."""
    result = await db.execute(
        select(WardrobeItem).where(
            WardrobeItem.id == item_id, WardrobeItem.user_id == user.id
        )
    )
    item = result.scalars().first()
    if not item:
        raise HTTPException(status_code=404, detail="Wardrobe item not found")
    return item


@router.get("", response_model=List[WardrobeItemResponse])
async def list_items(
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    """List the current user's wardrobe items, oldest first."""
    result = await db.execute(
        select(WardrobeItem)
        .where(WardrobeItem.user_id == user.id)
        .order_by(WardrobeItem.created_at)
    )
    return [_to_response(i) for i in result.scalars().all()]


@router.post("", response_model=List[WardrobeItemResponse], status_code=201)
async def upload_items(
    files: List[UploadFile] = File(...),
    categories: str = Form(default=""),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Upload one or more clothing images. `categories` is a parallel CSV."""
    raw_cats = [c.strip().lower() for c in (categories or "").split(",") if c.strip()]

    created: List[WardrobeItem] = []
    for idx, f in enumerate(files):
        data = await f.read()
        validate_image(f, data, f"Image '{f.filename}'")
        content_type = (f.content_type or "image/jpeg").split(";")[0].strip()
        cat = raw_cats[idx] if idx < len(raw_cats) else DEFAULT_CATEGORY
        if cat not in ALLOWED_CATEGORIES:
            cat = DEFAULT_CATEGORY

        object_key = f"wardrobe/{user.id}/{uuid.uuid4().hex}.jpg"
        await storage.upload_image(object_key, data, content_type)

        item = WardrobeItem(
            user_id=user.id,
            name=f.filename or "item",
            category=cat,
            mime_type=content_type,
            object_key=object_key,
        )
        db.add(item)
        created.append(item)

    await db.commit()
    for item in created:
        await db.refresh(item)

    return [_to_response(i) for i in created]


@router.post("/usage")
async def bump_usage(
    req: UsageRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Increment usage_count for the given item IDs (only the user's own)."""
    if req.ids:
        await db.execute(
            update(WardrobeItem)
            .where(
                WardrobeItem.id.in_(req.ids), WardrobeItem.user_id == user.id
            )
            .values(usage_count=WardrobeItem.usage_count + 1)
        )
        await db.commit()
    return {"status": "ok"}


@router.post("/reset-usage")
async def reset_usage(
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    """Reset usage_count to zero for all of the user's items."""
    await db.execute(
        update(WardrobeItem)
        .where(WardrobeItem.user_id == user.id)
        .values(usage_count=0)
    )
    await db.commit()
    return {"status": "ok"}


@router.get("/{item_id}/image")
async def get_item_image(
    item_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Stream the item's image bytes from object storage."""
    item = await _get_owned_item(item_id, user, db)
    data = await storage.get_image(item.object_key)
    return Response(content=data, media_type=item.mime_type)


@router.delete("/{item_id}", status_code=204)
async def delete_item(
    item_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Delete a wardrobe item (row + object)."""
    item = await _get_owned_item(item_id, user, db)
    await storage.delete_image(item.object_key)
    await db.delete(item)
    await db.commit()
    return Response(status_code=204)
