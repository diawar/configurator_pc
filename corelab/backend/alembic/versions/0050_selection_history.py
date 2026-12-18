"""Keep editor history separate from checkout and customer snapshots."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0050_selection_history"
down_revision = "0049_post_reviews"


def upgrade():
    op.add_column("build_orders", sa.Column("selection_history", JSONB(), nullable=True))


def downgrade():
    op.drop_column("build_orders", "selection_history")
