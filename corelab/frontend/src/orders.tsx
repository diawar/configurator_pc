import { useEffect, useRef, useState } from 'react'
import { useOutletContext, useSearchParams } from 'react-router-dom'
import { adminFetch as fetch } from './admin-fetch'
import { AppIcon } from './icons'
import { ManagerTelegram } from './manager-telegram'
import './catalog.css'
import './orders.css'
const API=import.meta.env.VITE_API_URL??''
type TrackingStatus='calculation_only'|'website_handoff'|'website_order_placed'|'build_running'|'build_ready'|'build_unfinished'|'build_no_fit'|'build_error'
type RemoteStatus={cancelled?:boolean;dateCanceled?:string;reasonCanceled?:string;checkFailed?:boolean;checkedAt?:number}
type Summary={bitrix?:{state:string;number?:string;id?:number;url?:string;error?:string;warning?:string;attempts:number;remoteStatus?:RemoteStatus}|null;id:number;status:string;tracking_status?:TrackingStatus|null;website_order_number?:string|null;created_at:string;total:number|null;city:string;pickup_branch:string|null;ready_date:string|null;urgent?:boolean;payment_method:string;assigned_username?:string|null;assigned_to_me?:boolean;can_release?:boolean;assigned_user_id:number|null;last_step?:string|null;last_step_at?:number|null;failure_reason?:string|null}
type Finding={wish:string;priority:string;interpretation:string;status:string;evidence:string}
type Review={reason:string;findings?:Finding[]
 changes?:{from:number;to:number;reason:string;added:string[]}[]
 role?:string;readyDate?:string;cases?:{name:string;total:number;findings:Finding[]}[]}
type Preferences={
 turns:{role:'assistant'|'user';text:string}[];changed:boolean
 audit?:Review & {state:string;priceSearch?:{considered:number;pruned:number;evaluated:number;earlyCuts:number};groups?:Review[];omitted?:number}
}
const wishLabels:Record<string,string>={met:'Выполнено',met_with_limitations:'Подходит с оговорками',partial:'Частично',unmet:'Не выполнено',unknown:'Нет данных'}
function Findings({items}:{items?:Finding[]}){
 return <>{items?.map((item,i)=><div className="wish-item" key={i}>
   <strong>«{item.wish}»</strong>
   <small>{item.priority==='required'?'Обязательно':'Желательно'} · <b className={'wish-'+item.status}>{wishLabels[item.status]}</b></small>
   <p>{item.interpretation}</p><p>{item.evidence}</p>
  </div>)}</>
}
function CustomerPreferences({data}:{data:Preferences}){
 const {audit,turns,changed}=data
 const groups=audit?.groups??(audit?[audit]:[])
 return <section className="orders-detail-section order-wishes"><h3>Анализ пожеланий клиента</h3>
  {changed&&<p className="wish-warning">Состав изменён после проверки. Ниже приведён анализ исходного предложения.</p>}
  {audit?.priceSearch&&<p>Поиск минимальной цены · Комбинаций рассмотрено — {audit.priceSearch.considered}, отсеяно — {audit.priceSearch.pruned}, прошли проверку подбора — {audit.priceSearch.evaluated}.<br/>Ветвей поиска исключено заранее по цене — {audit.priceSearch.earlyCuts}. На аудит ИИ передана лучшая сборка.</p>}
  {!audit&&<p>Проверка пожеланий не проводилась.</p>}
  {groups.map((group,index)=>{
   const first=group.cases?.[0]
   const label=group.role==='performance'?'Мощнее':group.role==='earliest'?'Ранняя выдача':'Вариант '+(index+1)
   const body=<>
    <Findings items={group.findings}/>
    {group.changes?.map((change,i)=><div className="wish-item" key={i}>
     <strong>Корректировка {i+1} · {money(change.from)} → {money(change.to)}</strong>
     <p>{change.added.join(', ')}</p><p>{change.reason}</p>
    </div>)}
    <p>{group.reason}</p>
    {group.cases?.slice(1).map((c,i)=><details key={i}><summary>Замена · {c.name} · {money(c.total)}</summary>
      <Findings items={c.findings}/></details>)}
   </>
   return first?<details key={index} open={index===0}><summary>{label} · {first.name} · {money(first.total)}</summary>{body}</details>:<div key={index}>{body}</div>
  })}
  {!!audit?.omitted&&<p>Скрыто вариантов после проверки — {audit.omitted}.</p>}
  {audit?.state==='unresolved'&&<p className="wish-warning">Сборка не прошла проверку обязательных требований.</p>}
  {!!turns.length&&<details><summary>Переписка при подборе · {turns.length}</summary>
   {turns.map((t,i)=><div key={i} className="wish-item"><strong>{t.role==='user'?'Клиент':'Помощник'}</strong><p>{t.text}</p></div>)}
  </details>}
 </section>
}
type Detail=Summary & {telegram_connected?:boolean;telegram_delivery?:string|null;telegram_retry_attempt?:number;telegram_calculation_id?:number|null;quote_ref?:string|null;customer:{name:string;contact:string}|null;can_view_customer:boolean;consent_version?:string;snapshot:{cancellationReason?:string;journey?:{firstOfferMs?:number;totalMs?:number};tracking?:{preferences?:Preferences;attempt:number;lastFailure?:{reason:string;at:number;phase?:string}};purpose?:string;budget?:number|null;intercityDelivery?:boolean;deliveryCity?:string;checkoutUrl?:string;parts:{skuOver:string;name:string;quantity:number;price:number}[];pickupBranch:{name?:string;address?:string}}}
const trackingLabels:Record<TrackingStatus,string>={
 build_running:'Расчёт выполняется',
 build_ready:'Расчёт готов',
 build_unfinished:'Расчёт не завершён',
 build_no_fit:'Не удалось подобрать',
 build_error:'Ошибка расчёта',
 calculation_only:'Только расчёт',
 website_handoff:'Переход на сайт OVER',
 website_order_placed:'Заказ оформлен на сайте',
}
const stepLabels:Record<string,string>={
 calculating:'Подбор комплектующих',ready:'Сборка сформирована',proposal:'Предложение показано',editing:'Редактор сборки',pickup:'Выбор филиала',
 payment:'Выбор оплаты',review:'Проверка условий',contact:'Форма контактов',saved:'Сохранение расчёта',submitted:'Отправка заявки',
}
const failurePhaseLabels:Record<string,string>={selection:'Подбор комплектующих',audit:'Аудит сборки',wish_audit:'Аудит пожеланий',retry:'Повтор расчёта',
 catalog:'Загрузка каталога',accounting:'Регистрация расчёта',finalization:'Подготовка предложения',resource_review:'Проверка запаса ресурсов',recovery:'Резервный подбор по каталогу'}
const failureLabels:Record<string,string>={
 catalog_recovery_failed:'Не удалось завершить резервный подбор',
 build_type_error:'Ошибка обработки данных сборки',build_reference_error:'Ошибка обращения к данным сборки',
 build_accounting_unavailable:'Не удалось зарегистрировать расчёт',build_worker_failed:'Внутренняя ошибка подбора',
 budget_too_low:'Бюджета не хватило',no_verified_build:'Подходящей сборки не найдено',
 requirements_unmet:'Не удалось подтвердить все обязательные параметры сборки',
 catalog_fallback_no_build:'В каталоге нет подходящих деталей',delivery_deadline_no_build:'Нет сборки с нужным сроком готовности',
 corelab_catalog_unavailable:'Каталог временно недоступен',build_timeout:'Истекло время расчёта',
 build_queue_expired:'Истекло время ожидания в очереди',build_queue_full:'Очередь подбора заполнена',
 planner_stalled:'Поиск перестал находить новые комбинации',planner_no_proposal:'Подбор не предложил состав',
 planner_proposal_limit:'Исчерпан лимит вариантов',
 ai_invalid_response:'Некорректный ответ ИИ',ai_output_limit:'Ответ ИИ превысил лимит',
 ai_build_unavailable:'Не удалось завершить выбор комплектующих',
 ai_provider_unavailable:'Провайдер ИИ недоступен',ai_funds_exhausted:'Исчерпан лимит ИИ',
 build_request_interrupted:'Запрос расчёта прерван',build_receipt_not_found:'Результат запроса недоступен',
 build_call_limit:'Достигнут лимит обращений к ИИ',ai_audit_incomplete:'Аудит пожеланий не завершился',
 ai_temporarily_limited:'Провайдер ИИ временно ограничил запросы',ai_provider_retry:'Временная ошибка провайдера ИИ',
 session_expired:'Сеанс расчёта истёк',calculation_interrupted:'Сервер перестал получать обновления расчёта',
}
function failureLabel(reason:string){return failureLabels[reason]??('Сбой подбора ('+reason+')')}
const legacyLabels:Record<string,string>={new:'Новая',in_progress:'В работе',completed:'Завершена',cancelled:'Отменена'}
function BitrixSync({sync}:{sync?:RemoteStatus}){
 if(!sync)return null
 const when=sync.dateCanceled
 const stamp=when&&new Date(when)
 return <>
  {sync.cancelled&&<dl className="orders-meta">
    {when&&<div><dt>Дата отмены</dt><dd>{stamp&&Number.isFinite(stamp.getTime())?(when.length===10?date(when):stamp.toLocaleString('ru-RU')):when}</dd></div>}
    {sync.reasonCanceled&&<div><dt>Причина</dt><dd style={{overflowWrap:'anywhere'}}>{sync.reasonCanceled}</dd></div>}
  </dl>}
  {sync.checkedAt&&<p className="orders-note">Сверено с Битриксом {new Date(sync.checkedAt*1000).toLocaleString('ru-RU')}</p>}
  {sync.checkFailed&&<p role="alert">Не удалось проверить статус в Битриксе. Повторим автоматически.</p>}
 </>
}
function OrderStatus({row}:{row:Summary}){
 const status=row.tracking_status??row.status
 const aboveBudget=row.tracking_status==='build_no_fit'&&row.last_step==='ready'&&row.failure_reason==='budget_too_low'&&row.total!=null
 const label=aboveBudget?'Сборка дороже бюджета':row.tracking_status?trackingLabels[row.tracking_status]:legacyLabels[row.status]
 return <span className={`orders-status orders-status-${status}`}>{label}</span>
}
const money=(n:number|null)=>n===null?'—':new Intl.NumberFormat('ru-RU').format(n)+' ₸'
const date=(value:string|null)=>value?.slice(0,10).split('-').reverse().join('.')||'Не указана'
function duration(ms?:number) {
 if (ms===undefined) return '—'
 const seconds=Math.floor(ms/1000)
 const values:[number,string][]=[
  [Math.floor(seconds/86400),'д'],[Math.floor(seconds/3600)%24,'ч'],[Math.floor(seconds/60)%60,'мин'],[seconds%60,'с']
 ]
 return values.filter(([amount])=>amount>0).map(([amount,unit])=>`${amount} ${unit}`).join(' ')||'Менее 1 с'
}
function owner(row:Summary){return row.assigned_to_me?'Вы':row.assigned_username||(row.assigned_user_id?'Сотрудник №'+row.assigned_user_id:'Без ответственного')}
export function OrdersPage(){
 const [cancelReason,setCancelReason]=useState('')
 const role=useOutletContext<{role?:string}|null>()?.role
 const [query,setQuery]=useSearchParams()
 const orderFromLink=query.get('order')
 const [items,setItems]=useState<Summary[]>([]),[selected,setSelected]=useState<Detail|null>(null),[status,setStatus]=useState(''),[assignment,setAssignment]=useState('all'),[page,setPage]=useState(1),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const listVersion=useRef(0),detailVersion=useRef(0),filterVersion=useRef(0)
 function closeDetail(){detailVersion.current++;setSelected(null)}
 async function load(){
  const version=++listVersion.current
  try{
   const r=await fetch(`${API}/api/v1/admin/orders?page=${page}&status=${status}&assignment=${assignment}`,{credentials:'include'})
   if(!r.ok)throw Error()
   const data=await r.json()
   if(version===listVersion.current)setItems(data.items)
  }catch{if(version===listVersion.current)setError('Не удалось загрузить заявки')}
 }
 useEffect(()=>{
  closeDetail();setItems([]);setError('');void load()
  return ()=>{filterVersion.current++;listVersion.current++;detailVersion.current++}
 },[status,assignment,page])
 async function open(id:number){
  setCancelReason('')
  const version=++detailVersion.current
  setSelected(null);setError('')
  try{
   const r=await fetch(`${API}/api/v1/admin/orders/${id}`,{credentials:'include'})
   if(!r.ok)throw Error()
   const data=await r.json()
   if(version===detailVersion.current)setSelected(data)
  }catch{if(version===detailVersion.current)setError('Не удалось открыть заявку')}
 }
 useEffect(()=>{
  if(orderFromLink&&/^[1-9]\d{0,9}$/.test(orderFromLink)&&Number(orderFromLink)<=2147483647)void open(Number(orderFromLink))
 },[orderFromLink])
 function closeLinkedDetail(){
  closeDetail()
  if(orderFromLink)setQuery(previous=>{const next=new URLSearchParams(previous);next.delete('order');return next},{replace:true})
 }
 async function change(next:string){if(!selected||busy)return;const detail=detailVersion.current,filter=filterVersion.current;setBusy(true);setError('');try{
  const csrf=decodeURIComponent(document.cookie.split('; ').find(x=>x.startsWith('corelab_csrf='))?.slice('corelab_csrf='.length)||'');
  const r=await fetch(`${API}/api/v1/admin/orders/${selected.id}`,{method:'PATCH',credentials:'include',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({status:next,...(next==='cancelled'&&cancelReason?{cancellation_reason:cancelReason}:{})})});if(r.status===409){const message=(await r.json()).detail;if(detail===detailVersion.current){await open(selected.id);if(detailVersion.current===detail+1)setError(message)}if(filter===filterVersion.current)await load();return}if(!r.ok)throw Error();if(detail===detailVersion.current)await open(selected.id);if(filter===filterVersion.current)await load()
 }catch{if(detail===detailVersion.current)setError('Не удалось изменить статус. Обновите заявку и повторите.')}finally{setBusy(false)}}
 async function pdf(){if(!selected)return;try{const r=await fetch(`${API}/api/v1/admin/orders/${selected.id}/pdf`,{credentials:'include'});if(!r.ok)throw Error();const url=URL.createObjectURL(await r.blob());const a=document.createElement('a');a.href=url;a.download=`order-${selected.id}-configuration.pdf`;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000)}catch{setError('Не удалось скачать PDF')}}
 return <section className="catalog-page orders-page">
  <div className="catalog-heading"><div><p className="catalog-kicker">ЗАЯВКИ ИЗ MINI APP</p><h1>Заявки</h1><p>Расчёты и заявки клиентов.</p></div><button className="catalog-button" onClick={()=>{void load();if(selected)void open(selected.id)}}><AppIcon name="refresh-cw" />Обновить</button></div>
  {(role==='manager'||role==='chief_admin')&&<ManagerTelegram/>}
  <div className="catalog-toolbar orders-toolbar"><label className="catalog-select-label">Статус<select value={status} onChange={e=>{const next=e.target.value;setStatus(next);setPage(1);if(Object.hasOwn(trackingLabels,next))setAssignment('all')}}><option value="">Все статусы</option>{Object.entries({...legacyLabels,...trackingLabels}).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>{(assignment!=='all'||items.some(row=>!row.tracking_status))&&<label className="catalog-select-label">Ответственный<select value={assignment} onChange={e=>{setAssignment(e.target.value);setPage(1)}}><option value="all">Все заявки</option><option value="free">Свободные</option><option value="mine">Мои</option></select></label>}<span className="catalog-found">{items.length>30?'30+ заявок на странице':`На странице: ${items.length}`}</span></div>
  {error&&<p className="orders-error" role="alert">{error}</p>}
  <div className={`orders-layout${selected?' has-detail':''}`}>
   <div className="orders-list">
    {items.length?<div className="catalog-table-wrap"><table className="catalog-table orders-table">
     <thead><tr><th>Заявка</th><th>Филиал</th><th>Готовность</th><th>Итого</th><th>Статус</th></tr></thead>
     <tbody>{items.slice(0,30).map(o=><tr key={o.id} className={selected?.id===o.id?'orders-selected':''}>
      <td><button className="orders-number" aria-pressed={selected?.id===o.id} onClick={()=>void open(o.id)}>№{o.id}<AppIcon name="chevron-right" /></button><small>{new Date(o.created_at).toLocaleString('ru-RU')}</small>{o.urgent&&<span className="orders-urgent">Срочно</span>}</td>
      <td>{o.pickup_branch||'Не указан'}<small>{o.city}</small></td>
      <td>{date(o.ready_date)}</td>
      <td className="orders-amount">{money(o.total)}</td>
      <td><OrderStatus row={o}/>{o.bitrix&&<small>{o.bitrix.state==='sent'?(o.bitrix.warning?'Частично · Битрикс №':'Битрикс №')+o.bitrix.number:o.bitrix.state==='error'?'Ошибка передачи в Битрикс':'Передача в Битрикс'}</small>}{o.website_order_number?<small>Заказ №{o.website_order_number}</small>:!o.tracking_status&&<small>{owner(o)}</small>}{o.last_step&&<small>{stepLabels[o.last_step]}</small>}</td>
     </tr>)}</tbody></table></div>:<div className="catalog-empty"><AppIcon name="file-spreadsheet" /><h2>Заявок пока нет</h2><p>Здесь появятся расчёты и переходы клиентов из Mini App.</p></div>}
    <div className="catalog-pagination orders-pagination"><span>Страница {page}</span><div><button className="catalog-button" disabled={page===1} onClick={()=>setPage(page-1)}><AppIcon name="arrow-left" />Назад</button><button className="catalog-button" disabled={items.length<=30} onClick={()=>setPage(page+1)}>Далее<AppIcon name="arrow-right" /></button></div></div>
   </div>
   {selected&&<article className="orders-detail" aria-label={`Заявка ${selected.id}`}>
    <div className="orders-detail-heading"><div><p className="catalog-kicker">КАРТОЧКА ЗАЯВКИ</p><h2>Заявка №{selected.id}</h2><OrderStatus row={selected}/>{selected.urgent&&<span className="orders-urgent">Срочно</span>}</div><button className="catalog-button orders-close" aria-label="Закрыть карточку заявки" onClick={closeLinkedDetail}><AppIcon name="x" /></button></div>
    {!selected.tracking_status?.startsWith('build_')&&<div className="orders-document"><button className="catalog-button" onClick={()=>void pdf()}><AppIcon name="file-spreadsheet" />{selected.customer?'Скачать PDF':'Скачать PDF без контактов'}</button>{!selected.tracking_status&&<span>Ответственный · {owner(selected)}</span>}</div>}
    {selected.last_step&&<section className="orders-detail-section"><h3>Ход расчёта</h3><dl className="orders-meta">
     <div><dt>Последний шаг</dt><dd>{stepLabels[selected.last_step]}{selected.last_step_at&&<small>{new Date(selected.last_step_at*1000).toLocaleString('ru-RU')}</small>}</dd></div>
     {selected.snapshot.tracking&&<div><dt>Попытка</dt><dd>{selected.snapshot.tracking.attempt}</dd></div>}
     {selected.failure_reason&&<div><dt>Причина</dt><dd>{failureLabel(selected.failure_reason)}</dd></div>}
     {selected.snapshot.tracking?.lastFailure&&(selected.snapshot.tracking.lastFailure.phase||!selected.failure_reason)&&
      <div><dt>Сбой при расчёте</dt><dd>{failureLabel(selected.snapshot.tracking.lastFailure.reason)}
       {selected.snapshot.tracking.lastFailure.phase&&<small>{failurePhaseLabels[selected.snapshot.tracking.lastFailure.phase]}</small>}</dd></div>}
     {selected.snapshot.budget!=null&&<div><dt>Бюджет</dt><dd>{money(selected.snapshot.budget)}</dd></div>}
     {selected.snapshot.purpose&&<div><dt>Цели</dt><dd>{selected.snapshot.purpose}</dd></div>}
    </dl></section>}
    {selected.tracking_status?(!selected.tracking_status.startsWith('build_')&&<section className="orders-detail-section"><h3>Оформление</h3><dl className="orders-meta">
     {selected.website_order_number&&<div><dt>Номер заказа OVER</dt><dd>{selected.website_order_number}</dd></div>}
     {selected.quote_ref&&<div><dt>Код расчёта</dt><dd>{selected.quote_ref}</dd></div>}
    </dl></section>):<section className="orders-detail-section"><h3>Клиент</h3>{selected.customer?<dl className="orders-meta"><div><dt>Имя</dt><dd>{selected.customer.name}</dd></div><div><dt>Контакт</dt><dd>{selected.customer.contact}</dd></div></dl>:<p className="catalog-muted">{selected.consent_version==='quote-v1;order-site-v1'?'Оформление продолжено на сайте OVER.':selected.can_view_customer?'Срок хранения контактов истёк.':selected.status==='cancelled'?'Контакты по отменённой заявке скрыты.':selected.assigned_user_id?'Контакты доступны ответственному менеджеру.':'Нажмите «Взять в работу», чтобы открыть контакты.'}</p>}</section>}
    {selected.snapshot.journey&&<section className="orders-detail-section"><h3>Время подбора</h3><dl className="orders-meta orders-journey">
     <div><dt>До первого предложения</dt><dd>{duration(selected.snapshot.journey.firstOfferMs)}</dd></div>
     <div><dt>От старта до завершения</dt><dd>{duration(selected.snapshot.journey.totalMs)}</dd></div>
    </dl></section>}
    {!selected.tracking_status?.startsWith('build_')&&<section className="orders-detail-section"><h3>Получение и оплата</h3><dl className="orders-meta">
     <div><dt>{selected.snapshot.intercityDelivery?'Филиал сборки':'Филиал'}</dt><dd>{selected.pickup_branch||'Не указан'}{selected.snapshot.pickupBranch.address&&<small>{selected.snapshot.pickupBranch.address}</small>}</dd></div>
     {selected.snapshot.intercityDelivery&&<div><dt>Город доставки</dt><dd>{selected.snapshot.deliveryCity||(selected.snapshot.checkoutUrl?'Указывается на сайте OVER':'Уточняется')}</dd></div>}
     <div><dt>{selected.snapshot.intercityDelivery?'Готовность к отправке':'Готовность'}</dt><dd>{date(selected.ready_date)}</dd></div>
     <div><dt>Оплата</dt><dd>{selected.payment_method}</dd></div>
    </dl>{selected.tracking_status!=='calculation_only'&&<p className="orders-note">{selected.snapshot.checkoutUrl?'Способ оплаты выбирается на сайте OVER.':'Способ выбран клиентом. Поступление оплаты не подтверждено.'}</p>}</section>}
    {selected.bitrix&&<section className="orders-detail-section"><h3>Заказ в Битрикс</h3><p>{selected.bitrix.remoteStatus?.cancelled?'Заказ отменён в Битриксе':selected.bitrix.state==='sent'?(selected.bitrix.warning?'Передан частично':'Передан'):selected.bitrix.state==='error'?'Ошибка передачи':selected.bitrix.state==='cancelled'?'Передача отменена':'Ожидает передачи'}</p><BitrixSync sync={selected.bitrix.remoteStatus}/>{selected.bitrix.url&&<p><a href={selected.bitrix.url} target="_blank" rel="noopener noreferrer">Заказ №{selected.bitrix.number}</a></p>}{selected.bitrix.warning&&<p role="alert" style={{whiteSpace:'pre-line'}}>{selected.bitrix.warning}</p>}{selected.bitrix.error&&<p role="alert">{selected.bitrix.error}</p>}<button className="catalog-button" onClick={()=>{void open(selected.id);void load()}}>Обновить состояние</button></section>}
    {(role==='platform_admin'||role==='chief_admin')&&<details className="orders-detail-section"><summary>Проверка интеграции Битрикс</summary><p>Связать копию расчёта с ранее созданным пробным заказом. Исходная заявка клиента сохранится.</p><form onSubmit={async e=>{e.preventDefault();const key=(e.currentTarget.elements.namedItem('test_key') as HTMLInputElement).value;setBusy(true);try{const csrf=decodeURIComponent(document.cookie.split('; ').find(c=>c.startsWith('corelab_csrf='))?.slice('corelab_csrf='.length)??'');const r=await fetch(API+'/api/v1/admin/orders/'+selected.id+'/bitrix-test',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({existing_test_key:key})});const data=await r.json();if(!r.ok)throw Error(typeof data.detail==='string'?data.detail:'Не удалось запустить проверку');await load();await open(data.id)}catch(reason){setError(reason instanceof Error?reason.message:'Не удалось запустить проверку')}finally{setBusy(false)}}}><label>Ключ пробного заказа<input name="test_key" required pattern="over-ai-test-[0-9]{8}-[1-9][0-9]*" /></label><button className="catalog-button" disabled={busy}>Сверить пробный заказ</button></form></details>}
    {selected.telegram_connected&&selected.status!=='cancelled'&&<section className="orders-detail-section">
     <h3>Расчёт в Telegram</h3>
     {selected.telegram_delivery&&<><p role="status">{({queued:'Ожидает отправки',sent:'Отправлено в Telegram',error:'Не удалось подтвердить отправку'} as Record<string,string>)[selected.telegram_delivery]??selected.telegram_delivery}</p>
       <button className="catalog-button" onClick={()=>void open(selected.id)}>Обновить статус</button></>}
     {(!selected.telegram_delivery||selected.telegram_delivery==='error'&&selected.telegram_retry_attempt!=null)&&
      <form key={selected.id+'-'+selected.telegram_retry_attempt} onSubmit={async e=>{
       e.preventDefault()
       const input=e.currentTarget.elements.namedItem('calculation_id') as HTMLInputElement|null
       const calculation_id=input?.value?Number(input.value):undefined
       const retry_attempt=selected.telegram_retry_attempt
       const prompt=retry_attempt!=null?'Telegram мог уже доставить PDF. Повторно отправить PDF расчёта №':'Отправить PDF расчёта №'
       if(!window.confirm(prompt+(calculation_id??selected.id)+' в исходный чат клиента по заявке №'+selected.id+'?'))return
       setBusy(true)
       try{
        const csrf=decodeURIComponent(document.cookie.split('; ').find(c=>c.startsWith('corelab_csrf='))?.slice('corelab_csrf='.length)??'')
        const response=await fetch(API+'/api/v1/admin/orders/'+selected.id+'/telegram',{method:'POST',credentials:'include',
          headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({calculation_id,retry_attempt})})
        if(!response.ok){const data=await response.json();throw Error(typeof data.detail==='string'?data.detail:'Не удалось отправить расчёт')}
        await open(selected.id)
       }catch(error){setError(error instanceof Error?error.message:'Не удалось отправить расчёт')}finally{setBusy(false)}
      }}>
       {(selected.status!=='build_ready'||selected.telegram_delivery==='error')&&<label>Номер готового расчёта <input name="calculation_id" defaultValue={selected.telegram_calculation_id??(selected.status==='build_ready'?selected.id:undefined)} type="number" min="1" step="1" required/></label>}
       <button className="catalog-button" disabled={busy}>{selected.telegram_delivery==='error'?'Повторить отправку в Telegram':'Отправить расчёт в Telegram'}</button>
      </form>}
    </section>}
    {selected.snapshot.tracking?.preferences&&<CustomerPreferences data={selected.snapshot.tracking.preferences}/>}
    {selected.snapshot.parts.length>0&&<section className="orders-detail-section"><h3>Комплектация</h3><ul className="orders-parts">{selected.snapshot.parts.map(p=><li key={p.skuOver}><div><span>{p.name}</span><small>Артикул {p.skuOver} · {p.quantity} шт.</small></div><strong>{money(p.price)}</strong></li>)}</ul><div className="orders-total"><span>Итого</span><strong>{money(selected.total)}</strong></div></section>}
    {selected.snapshot.cancellationReason&&<p>Причина отмены · {selected.snapshot.cancellationReason}</p>}
    {!selected.tracking_status&&(selected.status==='new'||(selected.status==='in_progress'&&(selected.assigned_to_me||!selected.assigned_user_id)))&&
      <label className="catalog-select-label">Причина при отмене
       <select value={cancelReason} onChange={e=>setCancelReason(e.target.value)}>
        <option value="">Не указана</option>
        {['Цена или бюджет','Нет в наличии','Срок или доставка','Не удалось связаться','Оплата или кредит','Дубликат','Отказ клиента','Прочие причины'].map(title=><option key={title}>{title}</option>)}
       </select>
      </label>}
    {!selected.tracking_status&&['new','in_progress'].includes(selected.status)&&<div className="orders-actions">{!selected.assigned_user_id&&<button className="catalog-button orders-primary" disabled={busy} onClick={()=>void change('in_progress')}><AppIcon name="check" />Взять в работу</button>}{selected.status==='in_progress'&&selected.assigned_to_me&&<button className="catalog-button orders-primary" disabled={busy} onClick={()=>void change('completed')}><AppIcon name="check" />Завершить</button>}{selected.can_release&&<button className="catalog-button" disabled={busy} onClick={()=>void change('new')}>Вернуть в очередь</button>}{(selected.status==='new'||selected.assigned_to_me||!selected.assigned_user_id)&&<button className="catalog-button orders-cancel" disabled={busy} onClick={()=>void change('cancelled')}>Отменить заявку</button>}</div>}
   </article>}
  </div>
 </section>
}
