"""Shared FIFO admission queue for AI requests."""
from alembic import op
import sqlalchemy as sa

revision = '0033_ai_request_queue'
down_revision = '0032_session_ai_limits'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('ai_request_queue',
        sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column('organization_id', sa.Integer(), sa.ForeignKey('organizations.id', ondelete='CASCADE'), nullable=False),
        sa.Column('expires_at', sa.Integer(), nullable=False))
    op.create_index('ix_ai_request_queue_organization_id', 'ai_request_queue', ['organization_id'])


def downgrade():
    op.drop_table('ai_request_queue')
