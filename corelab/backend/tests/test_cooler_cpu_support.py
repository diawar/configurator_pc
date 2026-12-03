from datetime import date
import pytest
from app.cooler_cpu_support import normalize_support
from app.manufacturer_cooler_sync import parse_table, fetch_table
from app.property_engine import normalize, RuleDefinition, evaluate
from test_catalog_views import catalog_client


def entry(**kwargs):
    return dict(cpu='Ryzen 5 7600', cooler='NH-D15', manufacturer='Noctua', socket='AM5',
        cpuPowerW=88, powerKind='ppt', powerSourceUrl='https://www.amd.com/en/products/test',
        performance='best', mounting='included', sourceUrl='https://www.noctua.at/en/compatibility/test',
        checkedAt=date.today().isoformat(), **kwargs)


def test_evidence_is_structured_and_not_arbitrary_list_or_nspr():
    assert normalize_support([entry()])[0]['cpuPowerW'] == 88
    for change in ({'cpuPowerW':True},{'cpuPowerW':float('nan')},{'sourceUrl':'https://shop.kz/test'},
                   {'powerSourceUrl':'https://noctua.at/ppt'},{'performance':'base_only'},
                   {'mounting':'upgrade_required'},{'checkedAt':'2020-01-01'},{'nspr':118}):
        with pytest.raises(ValueError): normalize_support([{**entry(),**change}])
    for value in ([],['NH-D15'],[entry(),entry()]):
        with pytest.raises(ValueError): normalize_support(value)


def test_watt_requirement_accepts_only_validated_pair_alternative():
    rules=[dict(code='cpu_cooler_tdp_w',label='W',value_type='number',minimum=1,level='required',required_alternatives=[['cpu_cooler_official_cpu_support']]),
           dict(code='cpu_cooler_official_cpu_support',label='Pair',value_type='list',level='optional')]
    assert evaluate(rules,{'cpu_cooler_official_cpu_support':{'state':'known','value':[entry()]}})['status']=='success'
    assert evaluate(rules,{'cpu_cooler_official_cpu_support':{'state':'known','value':['nspr 118']}})['status']=='error'


def test_official_tables_match_new_cooler_names_without_model_whitelist():
    html='<h1>Compatibility</h1><h1>AMD Ryzen 5 7600</h1><table><tr><th>Model</th><th>NSPR</th><th>Mounting</th><th>Performance</th></tr><tr><td>New Noctua Model</td><td>118</td><td><img alt="compatible"></td><td><img alt="oc3"></td></tr><tr><td>Kit cooler</td><td>200</td><td><img alt="upgrade"></td><td><img alt="oc3"></td></tr></table>'
    rows=parse_table(html,'Ryzen 5 7600 OEM')
    assert rows['newnoctuamodel']['performance']=='best'
    assert rows['kitcooler']['mounting']=='upgrade_required'
    with pytest.raises(ValueError):parse_table(html,'Ryzen 5 7600X')
    with pytest.raises(ValueError):parse_table('<h1>AMD Ryzen 5 7600</h1>','Ryzen 5 7600')


def test_rate_limit_does_not_certify_or_retry_in_a_loop(monkeypatch):
    import app.manufacturer_cooler_sync as sync
    import httpx
    monkeypatch.setattr(sync,'_backoff_until',0)
    calls=[]
    def get(url,**kwargs):
        calls.append(url)
        return httpx.Response(429,headers={'Retry-After':'3600'},request=httpx.Request('GET',url))
    with pytest.raises(RuntimeError,match='429'):fetch_table('Ryzen 5 7600','AMD',get)
    with pytest.raises(RuntimeError,match='retry_later'):fetch_table('Ryzen 5 7600','AMD',get)
    assert len(calls)==1


def test_import_queue_uses_import_database_and_tenant():
    from fastapi import BackgroundTasks
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from app.manufacturer_cooler_sync import enqueue_sync, sync_manufacturer_coolers
    engine=create_engine('sqlite://')
    with sessionmaker(bind=engine)() as db:
        db.info['organization_id']=9
        tasks=BackgroundTasks(); enqueue_sync(tasks,db)
        assert len(tasks.tasks)==1
        task=tasks.tasks[0]
        assert task.func is sync_manufacturer_coolers and task.args==(9,)
        assert task.kwargs['session_factory'].kw['bind'] is engine


def test_new_model_is_matched_and_retracted_when_official_result_changes(catalog_client):
    from test_catalog_views import seed
    from sqlalchemy import select
    from sqlalchemy.orm import sessionmaker
    from app.models import Category, Product, Attribute, ProductAttribute
    from app.manufacturer_cooler_sync import sync_manufacturer_coolers, identity
    _,db=catalog_client
    _,_,cpu=seed(db)
    db.info['organization_id']=1
    cpu.manufacturer='AMD';cpu.manufacturer_article='Ryzen 5 7600'
    power=Attribute(code='cpu_ppt_w',label='PPT',value_type='number')
    support=Attribute(code='cpu_cooler_official_cpu_support',label='Exact pair',value_type='list')
    sockets=Attribute(code='cpu_cooler_sockets',label='Sockets',value_type='list')
    db.add_all([power,support,sockets]);db.flush()
    cpu_socket=db.scalar(select(Attribute).where(Attribute.code=='socket'))
    db.add(ProductAttribute(product_id=cpu.id,attribute_id=power.id,value_number=88,value_state='known',source_url='https://www.amd.com/en/test'))
    db.scalar(select(ProductAttribute).where(ProductAttribute.product_id==cpu.id,ProductAttribute.attribute_id==cpu_socket.id)).value_state='known'
    category=Category(source_id=cpu.source_id,source_category_id='coolers',name='Coolers',selection_category=True)
    cooler=Product(source_id=cpu.source_id,sku='new-model',name='Future cooler',manufacturer='Noctua',manufacturer_article='Future Noctua 99',currency='KZT',status='active',raw_data={})
    cooler.categories.append(category);db.add(cooler);db.flush()
    db.add(ProductAttribute(product_id=cooler.id,attribute_id=sockets.id,value_json=['AM5'],value_state='known'))
    db.commit(); pid=cooler.id; aid=support.id
    factory=sessionmaker(bind=db.get_bind(),autoflush=False)
    calls=[]
    def fetch(model,brand):
        calls.append((model,brand))
        return 'https://www.noctua.at/en/compatibility/test',{identity('Future Noctua 99'):dict(cooler='Future Noctua 99',mounting='included',performance='best',comment='')}
    result=sync_manufacturer_coolers(1,fetch=fetch,session_factory=factory)
    assert result['changed_product_ids']==[pid] and calls==[('Ryzen 5 7600','AMD')]
    db.expire_all()
    row=db.scalar(select(ProductAttribute).where(ProductAttribute.product_id==pid,ProductAttribute.attribute_id==aid))
    assert row.value_json[0]['cooler']=='Future Noctua 99' and row.value_json[0]['cpuPowerW']==88
    # A successful refresh that no longer confirms the exact pair revokes it.
    result=sync_manufacturer_coolers(1,fetch=lambda *a:('https://www.noctua.at/en/compatibility/test',{}),session_factory=factory)
    assert result['changed_product_ids']==[pid]
    db.expire_all();assert row.value_state=='unknown' and row.value_json==[]
