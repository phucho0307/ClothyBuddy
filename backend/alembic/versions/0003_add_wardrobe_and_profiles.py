"""add wardrobe_items and profile_photos tables

Revision ID: 0003_add_wardrobe_and_profiles
Revises: 0002_add_token_revocation
Create Date: 2026-06-05

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = "0003_add_wardrobe_and_profiles"
down_revision: Union[str, None] = "0002_add_token_revocation"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "wardrobe_items",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column(
            "category",
            sa.String(length=20),
            server_default="clothes",
            nullable=False,
        ),
        sa.Column("mime_type", sa.String(length=50), nullable=False),
        sa.Column("object_key", sa.String(length=255), nullable=False),
        sa.Column(
            "usage_count", sa.Integer(), server_default="0", nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_wardrobe_items_user_id"),
        "wardrobe_items",
        ["user_id"],
        unique=False,
    )

    op.create_table(
        "profile_photos",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("label", sa.String(length=100), nullable=False),
        sa.Column("mime_type", sa.String(length=50), nullable=False),
        sa.Column("object_key", sa.String(length=255), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_profile_photos_user_id"),
        "profile_photos",
        ["user_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        op.f("ix_profile_photos_user_id"), table_name="profile_photos"
    )
    op.drop_table("profile_photos")
    op.drop_index(
        op.f("ix_wardrobe_items_user_id"), table_name="wardrobe_items"
    )
    op.drop_table("wardrobe_items")
