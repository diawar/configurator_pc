"""Owner approval and Telegram albums."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0049_post_reviews"
down_revision = "0048_scheduled_posts"


def upgrade():
    op.add_column("scheduled_posts", sa.Column("slide", sa.LargeBinary()))
    op.create_table("post_review_settings",
        sa.Column("organization_id", sa.Integer(), sa.ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("owner_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("chat_id", sa.BigInteger()),
        sa.Column("config", JSONB(), nullable=False))


def downgrade():
    op.drop_table("post_review_settings")
    op.drop_column("scheduled_posts", "slide")
