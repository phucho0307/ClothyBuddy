"""
Declarative base for all ORM models.

Every model subclasses `Base`, and Alembic reads `Base.metadata` to autogenerate
migrations. Models must be imported (see db/base_registry.py) before metadata is
used, or their tables won't be registered.
"""

from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    pass
