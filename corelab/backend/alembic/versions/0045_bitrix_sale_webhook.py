"""Store the encrypted Bitrix order API webhook."""
import sqlalchemy as sa
from alembic import op

revision = "0045_bitrix_sale_webhook"
down_revision = "0044_telegram_channel_posts"


def upgrade():
    op.add_column("organizations", sa.Column("bitrix_webhook_ciphertext", sa.Text))


def downgrade():
    op.drop_column("organizations", "bitrix_webhook_ciphertext")
