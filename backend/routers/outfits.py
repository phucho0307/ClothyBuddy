import os
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from dependencies import get_current_user
from models import User, WardrobeItem
from services.gemini import generate_outfit_visualizations
from services import catalog as catalog_svc
from services import storage
from services.images import validate_image as _validate_image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from db import get_db

router = APIRouter()

# Configurable limit (override via env var)
MAX_CLOTHING_ITEMS: int = int(os.getenv("MAX_CLOTHING_ITEMS", "15"))

ALLOWED_CATEGORIES = {"clothes", "shoes", "accessories"}


@router.post("/outfits/generate")
async def generate_outfits(
    person_image: UploadFile = File(..., description="Full-body photo of the user"),
    clothing_images: List[UploadFile] = File(default=[], description="Uploaded clothing item images"),
    clothing_categories: Optional[str] = Form(default="", description="Comma-separated categories parallel to clothing_images"),
    catalog_item_ids: Optional[str] = Form(default="", description="Comma-separated catalog product IDs"),
    wardrobe_item_ids: Optional[str] = Form(default="", description="Comma-separated saved wardrobe item IDs"),
    style: str = Form(..., description="Style preset, e.g. casual / streetwear / formal"),
    weather: str = Form(..., description="Weather condition, e.g. cold / mild / hot / rainy"),
    time_of_day: str = Form(..., description="Time of day, e.g. morning / afternoon / evening / night"),
    occasion: str = Form(..., description="Occasion, e.g. work / date / gym / travel / party"),
    notes: Optional[str] = Form(default="", description="Optional free-text notes"),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Accept a person photo + clothing sources + style constraints, return NUM_OUTFITS visualizations.

    Clothing can come from:
      - clothing_images: uploaded files (multipart)
      - catalog_item_ids: comma-separated IDs from the built-in catalog
      - wardrobe_item_ids: comma-separated IDs from the user's saved wardrobe

    Uploaded images are processed ephemerally; nothing from this request is persisted.
    """
    # --- parse catalog & wardrobe IDs ---
    raw_ids = [i.strip() for i in (catalog_item_ids or "").split(",") if i.strip()]
    raw_wardrobe_ids = [i.strip() for i in (wardrobe_item_ids or "").split(",") if i.strip()]

    # --- count check (combined) ---
    total_items = len(clothing_images) + len(raw_ids) + len(raw_wardrobe_ids)
    if total_items == 0:
        raise HTTPException(
            status_code=400,
            detail="Provide at least one clothing item (upload or select from catalog).",
        )
    if total_items > MAX_CLOTHING_ITEMS:
        raise HTTPException(
            status_code=400,
            detail=f"Too many clothing items ({total_items}). Max is {MAX_CLOTHING_ITEMS}.",
        )

    # --- read & validate person image ---
    person_data = await person_image.read()
    _validate_image(person_image, person_data, "Person image")
    person_content_type = (person_image.content_type or "image/jpeg").split(";")[0].strip()

    # --- parse parallel category list (same order as clothing_images) ---
    raw_cats = [c.strip().lower() for c in (clothing_categories or "").split(",") if c.strip()]

    # --- read & validate uploaded clothing images ---
    clothing_items = []
    for idx, cf in enumerate(clothing_images):
        data = await cf.read()
        _validate_image(cf, data, f"Clothing image '{cf.filename}'")
        content_type = (cf.content_type or "image/jpeg").split(";")[0].strip()
        cat = raw_cats[idx] if idx < len(raw_cats) else "clothes"
        if cat not in ALLOWED_CATEGORIES:
            cat = "clothes"
        clothing_items.append({
            "filename": cf.filename or "unknown",
            "content_type": content_type,
            "data": data,
            "category": cat,
        })

    # --- resolve catalog items from disk ---
    for pid in raw_ids:
        item = catalog_svc.get_item_by_product_id(pid)
        if not item:
            raise HTTPException(status_code=404, detail=f"Catalog item '{pid}' not found.")
        img_path = item.get("image_path")
        if not img_path or not os.path.isfile(img_path):
            raise HTTPException(status_code=404, detail=f"Image for catalog item '{pid}' missing on disk.")
        with open(img_path, "rb") as fh:
            clothing_items.append({
                "filename": f"{pid}.jpg",
                "content_type": "image/jpeg",
                "data": fh.read(),
                "name": item.get("name", ""),
                "category": (item.get("category") or "clothes").lower(),
            })

    # --- resolve saved wardrobe items from object storage (ownership-checked) ---
    for wid in raw_wardrobe_ids:
        try:
            wid_int = int(wid)
        except ValueError:
            raise HTTPException(status_code=404, detail=f"Wardrobe item '{wid}' not found.")
        result = await db.execute(
            select(WardrobeItem).where(
                WardrobeItem.id == wid_int, WardrobeItem.user_id == user.id
            )
        )
        wardrobe_item = result.scalars().first()
        if not wardrobe_item:
            raise HTTPException(status_code=404, detail=f"Wardrobe item '{wid}' not found.")
        data = await storage.get_image(wardrobe_item.object_key)
        clothing_items.append({
            "filename": wardrobe_item.name or f"{wid}.jpg",
            "content_type": wardrobe_item.mime_type or "image/jpeg",
            "data": data,
            "name": wardrobe_item.name or "",
            "category": (wardrobe_item.category or "clothes").lower(),
        })

    constraints = {
        "style":      style.strip(),
        "weather":    weather.strip(),
        "time_of_day": time_of_day.strip(),
        "occasion":   occasion.strip(),
        "notes":      (notes or "").strip(),
    }

    outfits = await generate_outfit_visualizations(
        person_image_data=person_data,
        person_content_type=person_content_type,
        clothing_items=clothing_items,
        constraints=constraints,
    )

    return {"outfits": outfits, "count": len(outfits)}
