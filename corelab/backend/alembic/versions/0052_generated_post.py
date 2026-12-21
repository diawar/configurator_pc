"""Allow a standalone editorial build, without a customer order."""
from alembic import op

revision = "0052_generated_post"
down_revision = "0051_p1_price_history"


def upgrade():
    op.alter_column("scheduled_posts", "order_id", nullable=True)


def downgrade():
    # Fail rather than discard editorial history if standalone posts exist.
    op.alter_column("scheduled_posts", "order_id", nullable=False)
