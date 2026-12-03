"""Add two-factor authentication for administrative roles."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0038_admin_mfa"
down_revision = "0037_contactless_orders"


def upgrade():
    op.add_column("users", sa.Column("mfa_secret_ciphertext", sa.Text()))
    op.add_column("users", sa.Column("mfa_last_step", sa.BigInteger()))
    op.add_column("users", sa.Column("mfa_recovery_hashes", JSONB()))
    op.add_column("admin_sessions", sa.Column("mfa_verified", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade():
    op.drop_column("admin_sessions", "mfa_verified")
    op.drop_column("users", "mfa_recovery_hashes")
    op.drop_column("users", "mfa_last_step")
    op.drop_column("users", "mfa_secret_ciphertext")
