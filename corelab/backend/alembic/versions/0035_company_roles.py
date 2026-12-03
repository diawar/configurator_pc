"""Retire the legacy employee role without granting administrative access."""

from alembic import op
import sqlalchemy as sa

revision = "0035_company_roles"
down_revision = "0034_build_orders"
branch_labels = None
depends_on = None


def upgrade():
    op.alter_column("users", "role", existing_type=sa.String(32), server_default="manager")
    op.execute("UPDATE users SET role = 'manager' WHERE role = 'admin'")


def downgrade():
    # Managers already existed in the previous release. Preserve their current roles.
    op.alter_column("users", "role", existing_type=sa.String(32), server_default="admin")
