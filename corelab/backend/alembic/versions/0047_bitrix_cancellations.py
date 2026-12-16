"""Schedule read-only cancellation checks, including existing exports."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0047_bitrix_cancellations"
down_revision = "0046_bitrix_order_exports"


def upgrade():
    op.add_column("bitrix_order_exports", sa.Column("check_at", sa.BigInteger(), server_default="0"))
    op.add_column("bitrix_order_exports", sa.Column("remote_status", JSONB()))
    op.create_index("ix_bitrix_order_exports_check_at", "bitrix_order_exports", ["check_at"])


def downgrade():
    op.drop_index("ix_bitrix_order_exports_check_at", table_name="bitrix_order_exports")
    op.drop_column("bitrix_order_exports", "remote_status")
    op.drop_column("bitrix_order_exports", "check_at")
