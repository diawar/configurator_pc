"""Persist the OVER catalogue refresh schedule and its last result."""

from alembic import op
import sqlalchemy as sa

revision = "0036_p1_sync"
down_revision = "0035_company_roles"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "p1_sync_settings",
        sa.Column("organization_id", sa.Integer(), sa.ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("encrypted_token", sa.Text()),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("interval_minutes", sa.Integer(), nullable=False, server_default="30"),
        sa.Column("next_run_at", sa.DateTime(timezone=True)),
        sa.Column("requested_at", sa.DateTime(timezone=True)),
        sa.Column("last_started_at", sa.DateTime(timezone=True)),
        sa.Column("last_finished_at", sa.DateTime(timezone=True)),
        sa.Column("status", sa.String(12), nullable=False, server_default="idle"),
        sa.Column("last_error", sa.String(300)),
        sa.CheckConstraint("interval_minutes BETWEEN 1 AND 1440", name="ck_p1_sync_interval"),
        sa.CheckConstraint("status IN ('idle','running','completed','failed')", name="ck_p1_sync_status"),
    )


def downgrade():
    op.drop_table("p1_sync_settings")
