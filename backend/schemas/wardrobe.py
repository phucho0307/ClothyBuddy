"""Response/request schemas for the wardrobe."""

from typing import List

from pydantic import BaseModel


class WardrobeItemResponse(BaseModel):
    """A saved wardrobe item (no object key; image served via image_url)."""

    id: int
    name: str
    category: str
    usage_count: int
    image_url: str  # relative path, e.g. /api/wardrobe/{id}/image
    created_at: str


class UsageRequest(BaseModel):
    """Bulk usage bump: increment usage_count for these item IDs."""

    ids: List[int]
