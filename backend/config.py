"""
Centralized, typed application settings.

Reads from environment / backend/.env. Keep all config access going through
`settings` so there is one source of truth.
"""

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",  # ignore unrelated env vars (GEMINI_API_KEY, etc.)
    )

    # PostgreSQL connection URL (async driver).
    # Override via DATABASE_URL env var; default targets the local docker-compose db.
    database_url: str = (
        "postgresql+asyncpg://outfit:outfit@localhost:5432/outfit"
    )

    # Echo SQL to stdout — handy in development, noisy in production.
    db_echo: bool = False

    # JWT authentication (Phase 2).
    # JWT_SECRET_KEY is required; no default. Set it in .env.
    # Generate a strong key with: python -c "from secrets import token_urlsafe; print(token_urlsafe(32))"
    jwt_secret_key: str  # required, no default

    # Token expiry (in minutes/days). Configurable for testing (e.g., set to 0.01 for 36 seconds).
    access_token_expire_minutes: int = 15
    refresh_token_expire_days: int = 30

    # Object storage for wardrobe/profile images (Phase 3).
    # Defaults target the local MinIO from docker-compose; compose overrides the
    # endpoint to "http://minio:9000" for the api container.
    s3_endpoint_url: str = "http://localhost:9000"
    s3_access_key: str = "minioadmin"
    s3_secret_key: str = "minioadmin"
    s3_bucket: str = "outfit-media"
    s3_region: str = "us-east-1"

    # CORS — list of allowed origins (frontend URL). Comma-separated env var.
    # Default: localhost for development.
    allowed_origins: list[str] = ["http://localhost:5173"]

    # Environment (dev/prod). Used for CORS strictness, cookie flags, etc.
    environment: str = "development"


settings = Settings()

