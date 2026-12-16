"""Confirmed Telegram posts for future publication."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0048_scheduled_posts"
down_revision = "0047_bitrix_cancellations"


def upgrade():
    op.create_table("scheduled_posts",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("organization_id", sa.Integer(), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("order_id", sa.Integer(), sa.ForeignKey("build_orders.id", ondelete="CASCADE"), nullable=False),
        sa.Column("content_hash", sa.String(64), unique=True, nullable=False),
        sa.Column("due_at", sa.BigInteger(), nullable=False),
        sa.Column("state", sa.String(20), nullable=False),
        sa.Column("draft", JSONB(), nullable=False),
        sa.Column("photo", sa.LargeBinary()),
        sa.Column("result", sa.String(500)))
    op.create_index("ix_scheduled_posts_due_at", "scheduled_posts", ["due_at"])


def downgrade():
    op.drop_table("scheduled_posts")
