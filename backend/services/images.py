"""
Shared image-upload validation.

Used by every endpoint that accepts uploaded images (outfits generation,
wardrobe, profiles) so the type/size rules live in one place.
"""

import os

from fastapi import HTTPException, UploadFile

# Configurable size limit (override via env var). Shared with the generate flow.
MAX_FILE_SIZE_MB: int = int(os.getenv("MAX_FILE_SIZE_MB", "10"))

ALLOWED_MIME_TYPES = {
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
}


def validate_image(file: UploadFile, data: bytes, label: str) -> None:
    """Raise HTTPException if the file fails type or size checks."""
    content_type = (file.content_type or "").split(";")[0].strip().lower()
    if content_type not in ALLOWED_MIME_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"{label}: unsupported file type '{content_type}'. "
                   f"Accepted: JPEG, PNG, WebP.",
        )
    max_bytes = MAX_FILE_SIZE_MB * 1024 * 1024
    if len(data) > max_bytes:
        raise HTTPException(
            status_code=400,
            detail=f"{label} exceeds the {MAX_FILE_SIZE_MB} MB size limit.",
        )
