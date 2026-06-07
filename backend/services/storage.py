"""
Object storage for wardrobe/profile images (Phase 3).

The only module that touches boto3 — everything else goes through these
functions (mirrors how services/catalog.py isolates sqlite3). The blocking
boto3 calls are wrapped in asyncio.to_thread so they don't block the event
loop (same convention as services/gemini.py).
"""

import asyncio
from functools import lru_cache

import boto3
from botocore.client import Config
from botocore.exceptions import ClientError

from config import settings


@lru_cache(maxsize=1)
def _client():
    """Cached S3 client built from settings (MinIO-compatible)."""
    return boto3.client(
        "s3",
        endpoint_url=settings.s3_endpoint_url,
        aws_access_key_id=settings.s3_access_key,
        aws_secret_access_key=settings.s3_secret_key,
        region_name=settings.s3_region,
        config=Config(signature_version="s3v4"),
    )


def _ensure_bucket_sync() -> None:
    client = _client()
    try:
        client.head_bucket(Bucket=settings.s3_bucket)
    except ClientError:
        client.create_bucket(Bucket=settings.s3_bucket)


async def ensure_bucket() -> None:
    """Create the bucket if it doesn't exist. Call once on startup."""
    await asyncio.to_thread(_ensure_bucket_sync)


async def upload_image(key: str, data: bytes, content_type: str) -> None:
    """Store image bytes under the given object key."""
    await asyncio.to_thread(
        _client().put_object,
        Bucket=settings.s3_bucket,
        Key=key,
        Body=data,
        ContentType=content_type,
    )


async def get_image(key: str) -> bytes:
    """Return the raw bytes stored at the given object key."""
    def _get() -> bytes:
        obj = _client().get_object(Bucket=settings.s3_bucket, Key=key)
        return obj["Body"].read()

    return await asyncio.to_thread(_get)


async def delete_image(key: str) -> None:
    """Delete the object at the given key (no error if it's already gone)."""
    await asyncio.to_thread(
        _client().delete_object,
        Bucket=settings.s3_bucket,
        Key=key,
    )
