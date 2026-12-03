"""Allow orders handed off to OVER to have no customer contact."""
from alembic import op

revision = "0037_contactless_orders"
down_revision = "0036_p1_sync"


def upgrade():
    op.alter_column("build_orders", "contact_id", nullable=True)


def downgrade():
    op.alter_column("build_orders", "contact_id", nullable=False)
