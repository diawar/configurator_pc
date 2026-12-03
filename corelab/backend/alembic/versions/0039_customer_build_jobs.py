"""Durable customer PC build requests."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0039_customer_build_jobs"
down_revision = "0038_admin_mfa"


def upgrade():
    op.add_column("ai_request_queue", sa.Column("interactive", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("ai_request_leases", sa.Column("interactive", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.create_table("customer_build_jobs",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("organization_id", sa.Integer(), sa.ForeignKey("organizations.id"), nullable=False),
        sa.Column("session_id", sa.String(48), nullable=False),
        sa.Column("request_id", sa.String(48), nullable=False),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("state", sa.String(12), nullable=False), sa.Column("phase", sa.String(48), nullable=False),
        sa.Column("request_data", JSONB(), nullable=False), sa.Column("result", JSONB()), sa.Column("recipient", JSONB()),
        sa.Column("created_at", sa.BigInteger(), nullable=False), sa.Column("next_attempt", sa.BigInteger(), nullable=False),
        sa.Column("deadline", sa.BigInteger(), nullable=False), sa.Column("lease_until", sa.BigInteger()),
        sa.Column("lease", sa.String(48)), sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("finished_at", sa.BigInteger()), sa.Column("elapsed_ms", sa.Integer()),
        sa.UniqueConstraint("organization_id", "session_id", "request_id", name="uq_customer_build_request"))
    op.create_index("ix_customer_build_jobs_organization_id", "customer_build_jobs", ["organization_id"])
    op.create_index("ix_customer_build_jobs_state", "customer_build_jobs", ["state"])


def downgrade():
    op.drop_table("customer_build_jobs")
    op.drop_column("ai_request_leases", "interactive")
    op.drop_column("ai_request_queue", "interactive")
