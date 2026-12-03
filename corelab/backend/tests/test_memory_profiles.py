import httpx
from sqlalchemy import select

from app.catalog_import import import_snapshot
from app.memory_profiles import lookup
from app.models import Attribute, Category, Product, ProductAttribute
from app.profile_specs import evidence
from test_catalog_import import sample_snapshot, session


def test_import_fills_new_sku_and_preserves_entered_value(session):
    snapshot = sample_snapshot()
    item = snapshot['items'][0]
    item.update(category='Оперативная память', manufacturer='GoodRAM', article='IR-6400D564L32S/32GDC')
    import_snapshot(session, snapshot, 'a' * 64)
    category = session.scalar(select(Category).where(Category.name == 'Оперативная память'))
    category.property_template_code = 'ram'
    session.add(Attribute(code='memory_profiles', label='Профили', value_type='list'))
    session.flush()
    item['skuOver'] = 'NEW-SKU'
    import_snapshot(session, snapshot, 'b' * 64)
    new = session.scalar(select(Product).where(Product.sku == 'p1:NEW-SKU'))
    value = session.scalar(select(ProductAttribute).where(ProductAttribute.product_id == new.id))
    assert value.value_json == ['EXPO', 'XMP 3.0']
    assert value.source_url.startswith('https://www.goodram.com/')
    value.value_json = ['EXPO']
    value.source_kind = 'manual'
    session.flush()
    import_snapshot(session, snapshot, 'c' * 64)
    assert value.value_json == ['EXPO'] and value.source_kind == 'manual'


def test_unlisted_model_from_live_spec_requires_exact_match():
    def page(request):
        return httpx.Response(200, text='<title>PRO B760 TEST</title><p>Supports Memory Overclocking and Intel XMP 3.0</p>')
    with httpx.Client(transport=httpx.MockTransport(page)) as client:
        assert lookup(client, 'motherboard', 'msi', 'PRO B760 TEST', [])['profiles'] == ['XMP 3.0']
        assert lookup(client, 'motherboard', 'msi', 'PRO B760 TEST WIFI', []) is None


def test_family_disclaimer_and_unverified_revision_stay_unknown():
    assert not evidence('ram', 'TEAM', 'ABC-123', 'https://www.teamgroupinc.com/spec.pdf', '',
                        'ABC-123\nIf XMP 2.0 is not enabled, memory runs at JEDEC.', 'pdf')
    assert not evidence('ram', 'Kingston', 'KIT-16', 'https://kingston.com/spec.pdf', '',
                        'KIT-16B\nSupports Intel XMP 3.0', 'pdf')
    title = 'TEST (Rev. 1.0) Motherboard Specifications - GIGABYTE Global'
    doc = ('https://www.gigabyte.com/Motherboard/TEST-rev-10/sp', title,
           'Rev. 1.0\nRev. 1.1\nSupport for Extreme Memory Profile (XMP) memory modules', 'html')
    assert not evidence('motherboard', 'Gigabyte', 'TEST', *doc)


def test_asrock_manual_recognizes_intel_xmp_with_exact_model():
    source = 'https://download.asrock.com/Manual/B760M%20Pro%20RSD4.pdf'
    text = 'B760M Pro RS/D4\n• Supports Intel® Extreme Memory Profile (XMP) 2.0'

    assert evidence('motherboard', 'ASRock', 'B760M PRO RS/D4', source, '', text, 'pdf')['profiles'] == ['XMP 2.0']
    assert evidence('motherboard', 'ASRock', 'B760M PRO RS', source, '', text, 'pdf') is None
    assert evidence('motherboard', 'ASRock', 'B760M PRO RS/D4 WIFI', source, '', text, 'pdf') is None


def test_untrusted_redirect_never_fetched():
    seen = []
    def redirect(request):
        seen.append(request.url.host)
        return httpx.Response(302, headers={'Location': 'https://elsewhere.example/product'})
    with httpx.Client(transport=httpx.MockTransport(redirect)) as client:
        assert lookup(client, 'ram', 'kingston', 'KIT-6000', []) is None
    assert seen == ['www.kingston.com']
