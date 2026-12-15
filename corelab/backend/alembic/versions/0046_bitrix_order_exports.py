"""Durable Bitrix order export queue."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0046_bitrix_order_exports"
down_revision = "0045_bitrix_sale_webhook"


def upgrade():
    op.create_table("bitrix_order_exports",
        sa.Column("order_id", sa.Integer(), sa.ForeignKey("build_orders.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("payload", JSONB(), nullable=False),
        sa.Column("state", sa.String(20), nullable=False, server_default="queued"),
        sa.Column("operation", sa.String(100), nullable=False, server_default=""),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("due_at", sa.BigInteger()),
        sa.Column("remote_id", sa.Integer()),
        sa.Column("remote_number", sa.String(64)),
        sa.Column("error", sa.String(500)))
    op.create_index("ix_bitrix_order_exports_due_at", "bitrix_order_exports", ["due_at"])


def downgrade():
    op.drop_table("bitrix_order_exports")
