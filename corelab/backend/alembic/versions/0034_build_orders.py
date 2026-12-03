"""Durable organization-owned Mini App requests and separately encrypted contacts."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql
revision = '0034_build_orders'
down_revision = '0033_ai_request_queue'
branch_labels = None
depends_on = None

def upgrade():
    op.create_table('build_order_contacts',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('organization_id', sa.Integer(), sa.ForeignKey('organizations.id'), nullable=False),
        sa.Column('ciphertext', sa.String(4000), nullable=False),
        sa.Column('expires_at', sa.Integer(), nullable=False))
    op.create_index('ix_build_order_contacts_organization_id', 'build_order_contacts', ['organization_id'])
    op.create_table('build_orders',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('organization_id', sa.Integer(), sa.ForeignKey('organizations.id'), nullable=False),
        sa.Column('idempotency_key', sa.String(64), nullable=False),
        sa.Column('payload_hash', sa.String(64), nullable=False),
        sa.Column('contact_id', sa.Integer(), sa.ForeignKey('build_order_contacts.id'), nullable=False),
        sa.Column('snapshot', postgresql.JSONB(), nullable=False),
        sa.Column('payment_method', sa.String(80), nullable=False),
        sa.Column('status', sa.String(20), nullable=False, server_default='new'),
        sa.Column('assigned_user_id', sa.Integer(), sa.ForeignKey('users.id')),
        sa.Column('consent_version', sa.String(40), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint('organization_id','idempotency_key',name='uq_build_orders_receipt'))
    op.create_index('ix_build_orders_organization_id', 'build_orders', ['organization_id'])

def downgrade():
    op.drop_table('build_orders')
    op.drop_table('build_order_contacts')
