"""Persist Telegram delivery for saved calculations and checkout."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0042_order_telegram_delivery"
down_revision = "0041_mini_app_integration"


def upgrade():
    op.create_table(
        "build_order_telegram_deliveries",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("order_id", sa.Integer, sa.ForeignKey("build_orders.id", ondelete="CASCADE"), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("payload", JSONB(none_as_null=True)),
        sa.Column("due_at", sa.BigInteger),
        sa.Column("attempts", sa.Integer, nullable=False, server_default="0"),
        sa.UniqueConstraint("order_id", "kind", name="uq_build_order_telegram_stage"),
    )
    op.create_index("ix_build_order_telegram_deliveries_due_at", "build_order_telegram_deliveries", ["due_at"])


def downgrade():
    op.drop_table("build_order_telegram_deliveries")
