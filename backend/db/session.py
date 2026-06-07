"""
Async SQLAlchemy engine + session factory.

`create_async_engine` is lazy: it does not open a connection until the first
query, so importing this module never requires a live database (keeps tests and
app startup decoupled from Postgres).
"""

import os
from collections.abc import AsyncGenerator

from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

from config import settings

# Under the test suite (TESTING=1), use NullPool: each request opens and closes
# its own connection. This avoids reusing pooled asyncpg connections across the
# per-request event loops that TestClient creates on Windows ("Event loop is
# closed"). Production keeps normal pooling with pre-ping.
if os.getenv("TESTING") == "1":
    engine = create_async_engine(
        settings.database_url, echo=settings.db_echo, poolclass=NullPool
    )
else:
    engine = create_async_engine(
        settings.database_url,
        echo=settings.db_echo,
        pool_pre_ping=True,  # transparently recycle dead connections
    )

async_session = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """FastAPI dependency yielding a request-scoped session."""
    async with async_session() as session:
        yield session
