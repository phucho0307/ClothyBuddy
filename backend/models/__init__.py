"""
Model registry.

Importing this package imports every model so that they register on
`Base.metadata`. Alembic's env.py imports this package for autogeneration.
"""

from models.user import User
from models.wardrobe import WardrobeItem
from models.profile import ProfilePhoto

__all__ = ["User", "WardrobeItem", "ProfilePhoto"]
