"""Track anonymous quotes and orders placed on the OVER website."""

from alembic import op
import sqlalchemy as sa

revision = "0040_over_shop_attribution"
down_revision = "0039_customer_build_jobs"


def upgrade():
    op.add_column("build_orders", sa.Column("quote_hash", sa.String(64)))
    op.add_column("build_orders", sa.Column("quote_ref", sa.String(32)))
    op.add_column("build_orders", sa.Column("website_order_number", sa.String(64)))
    op.create_unique_constraint("uq_build_orders_quote_ref", "build_orders", ["quote_ref"])
    op.create_unique_constraint("uq_build_orders_website_number", "build_orders", ["website_order_number"])
    op.execute(
        "UPDATE build_orders SET quote_ref = replace(gen_random_uuid()::text, '-', '') "
        "WHERE organization_id = 1 AND snapshot ? 'checkoutUrl'"
    )


def downgrade():
    op.drop_constraint("uq_build_orders_website_number", "build_orders", type_="unique")
    op.drop_constraint("uq_build_orders_quote_ref", "build_orders", type_="unique")
    op.drop_column("build_orders", "website_order_number")
    op.drop_column("build_orders", "quote_ref")
    op.drop_column("build_orders", "quote_hash")
