"""Record changes to P1 prices as part of each successful import."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0051_p1_price_history"
down_revision = "0050_selection_history"


def upgrade():
    op.create_table(
        "p1_price_history",
        sa.Column("offer_id", sa.Integer(), sa.ForeignKey("supplier_offers.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("import_id", sa.Integer(), sa.ForeignKey("import_logs.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("prices", JSONB(), nullable=False),
    )


def downgrade():
    op.drop_table("p1_price_history")
