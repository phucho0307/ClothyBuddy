"""User account model.

Phase 1 establishes the table; Phase 2 adds JWT auth + token revocation.
`hashed_password` is never the raw password — it stores an argon2/bcrypt hash.
`tokens_invalidated_after` is used for token revocation: any JWT issued before
this timestamp is considered invalid (even if cryptographically valid).
"""

from datetime import datetime

from sqlalchemy import Boolean, DateTime, String, func
from sqlalchemy.orm import Mapped, mapped_column

from db.base import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    username: Mapped[str] = mapped_column(String(50), unique=True, index=True)
    hashed_password: Mapped[str] = mapped_column(String(255))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    # JWT token revocation timestamp (Phase 2). All tokens issued before this
    # are considered revoked (used for logout, password change, etc.).
    tokens_invalidated_after: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"<User id={self.id} username={self.username!r}>"

