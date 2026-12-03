"""Store the public Mini App URL and encrypted Telegram token per organization."""
from alembic import op
import sqlalchemy as sa

revision = "0041_mini_app_integration"
down_revision = "0040_over_shop_attribution"


def upgrade():
    op.create_table(
        "mini_app_integrations",
        sa.Column("organization_id", sa.Integer, sa.ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("bot_username", sa.String(32), unique=True),
        sa.Column("bot_token_ciphertext", sa.Text),
        sa.Column("public_url", sa.String(1024)),
    )


def downgrade():
    op.drop_table("mini_app_integrations")
