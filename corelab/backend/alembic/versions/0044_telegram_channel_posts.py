"""Store publishing credentials and receipts for Telegram channel posts."""
import sqlalchemy as sa
from alembic import op

revision = "0044_telegram_channel_posts"
down_revision = "0043_manager_telegram_links"


def upgrade():
    op.add_column("organizations", sa.Column("telegram_posts_token", sa.Text))
    op.create_table(
        "telegram_channel_publications",
        sa.Column("organization_id", sa.Integer, sa.ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("content_hash", sa.String(64), primary_key=True),
        sa.Column("message_id", sa.BigInteger),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )


def downgrade():
    op.drop_table("telegram_channel_publications")
    op.drop_column("organizations", "telegram_posts_token")
