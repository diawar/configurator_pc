"""Link managers to their private Telegram chat."""
from alembic import op
import sqlalchemy as sa


revision = "0043_manager_telegram_links"
down_revision = "0042_order_telegram_delivery"


def upgrade():
    op.create_table(
        "manager_telegram_links",
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("bot_username", sa.String(32), nullable=False),
        sa.Column("chat_id", sa.BigInteger),
        sa.Column("code_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("expires_at", sa.BigInteger, nullable=False),
        sa.Column("admin_origin", sa.String(300)),
        sa.UniqueConstraint("bot_username", "chat_id", name="uq_manager_telegram_chat"),
    )


def downgrade():
    op.drop_table("manager_telegram_links")
