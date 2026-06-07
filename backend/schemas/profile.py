"""Response schemas for profile photos."""

from pydantic import BaseModel


class ProfilePhotoResponse(BaseModel):
    """A saved person photo (image served via image_url)."""

    id: int
    label: str
    image_url: str  # relative path, e.g. /api/profiles/{id}/image
    created_at: str
