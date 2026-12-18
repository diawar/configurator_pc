import {useEffect,useState} from 'react'
import {Link} from 'react-router-dom'
import {adminFetch} from './admin-fetch'
import './catalog.css'
import './sales-analytics.css'
import './selection-analytics.css'

type Part={sku:string;category:string;name:string;price:number|null;quantity:number}
type Change={kind:'replace'|'quantity'|'add'|'remove';before:Part|null;after:Part|null}
type Step={stage:'draft'|'revise'|'case';variant:number;attempt:number;at:number;previous:number;total:number;restored:boolean;changes:Change[]}
type Entry={id:number;city:string;purpose:string;budget:number;outcome:string;confirmed:boolean;truncated:boolean;original:{parts:Part[];total:number};events:Step[]}
type Report={counts:Record<string,number>;cities:string[];purposes:string[];categories:[string,number][];entries:Entry[]
 pairs:{category:string;before:string;after:string;fromSku:string;toSku:string;count:number}[]}
const money=(v:number)=>v.toLocaleString('ru-RU',{maximumFractionDigits:2})+' ₸'
const time=new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'medium',timeZone:'Asia/Almaty'})
const kinds={replace:'Замена',quantity:'Количество',add:'Добавление',remove:'Удаление'}
function PartInfo({part}:{part:Part|null}){
 return part?<span>{part.name}<small>SKU {part.sku} · {part.quantity} шт.{part.price!=null?' · '+money(part.price):''}</small></span>:<span>—</span>
}
function History({entry:e}:{entry:Entry}){
 return <details className="selection-entry">
  <summary><b>№{e.id}</b> · {e.city} · {e.purpose} · {money(e.budget)} <span>{e.confirmed?'Замены применены':e.events.some(s=>s.stage==='case')?'Выбор корпуса':'Только черновик'} · {e.outcome}</span></summary>
  <Link to={'/admin/orders?order='+e.id}>Открыть заявку №{e.id}</Link>
  <details><summary>Исходное предложение последнего успешного расчёта · {money(e.original.total)}</summary>
   {e.original.parts.map((p,i)=><PartInfo part={p} key={i}/>)}</details>
  {e.truncated&&<p>Показаны последние 150 событий.</p>}
  {e.events.map((s,i)=><section key={i}>
   <small>{time.format(s.at*1000)} · Попытка {s.attempt} · Вариант {s.variant}</small>
   <b>{s.stage==='revise'?'Применено к расчёту':s.stage==='case'?'Выбор корпуса в предложении':s.restored?'Возврат к исходному составу':'Черновик'}</b>
   {' · '}{money(s.previous)} → {money(s.total)} ({s.total>s.previous?'+':''}{money(s.total-s.previous)})
   {s.changes.map((c,j)=><div key={j}>
    <small>{kinds[c.kind]} · {(c.after??c.before)?.category}</small>
    <div className="selection-pair"><PartInfo part={c.before}/><span>→</span><PartInfo part={c.after}/></div>
   </div>)}
  </section>)}
 </details>
}
export function SelectionAnalytics(){
 const [filters,setFilters]=useState({days:'30',city:'',purpose:'',budget:'',page:'1'})
 const [version,refresh]=useState(0)
 const [report,setReport]=useState<Report>(),[error,setError]=useState(false)
 const page=Number(filters.page)
 useEffect(()=>{
  const controller=new AbortController()
  const {budget,...query}=filters
  const [minimum,maximum]=budget.split('-')
  const params=new URLSearchParams({...query,...(minimum?{minimum}:{}),...(maximum?{maximum}:{})})
  setReport(undefined);setError(false)
  adminFetch((import.meta.env.VITE_API_URL??'')+'/api/v1/admin/selection-analytics?'+params,{credentials:'include',signal:controller.signal})
   .then(r=>{if(!r.ok)throw Error();return r.json()})
   .then(data=>{if(!controller.signal.aborted)setReport(data)})
   .catch(()=>{if(!controller.signal.aborted)setError(true)})
  return ()=>controller.abort()
 },[filters,version])
 function select(key:keyof typeof filters,label:string,options:[string,string][]){
  return <label className="catalog-select-label">{label}<select value={filters[key]} onChange={e=>{
   setFilters({...filters,...(key==='days'?{city:'',purpose:''}:{}),[key]:e.target.value,page:'1'})
  }}>{options.map(([value,text])=><option key={value} value={value}>{text}</option>)}</select></label>
 }
 const c=report?.counts
 return <section className="catalog-page sales-report selection-report">
  <div className="catalog-heading"><div><h1>Аналитика подбора</h1><p>По дате создания заявки · время Казахстана</p></div></div>
  <div className="catalog-toolbar">
   {select('days','Период',[['1','Сегодня'],['7','7 дней'],['30','30 дней'],['90','90 дней'],['365','365 дней']])}
   {select('city','Город',[['','Все города'],...(report?.cities??[filters.city].filter(Boolean)).map((v):[string,string]=>[v,v])])}
   {select('purpose','Назначение',[['','Все цели'],...(report?.purposes??[filters.purpose].filter(Boolean)).map((v):[string,string]=>[v,v])])}
   {select('budget','Бюджет, ₸',[['','Любой'],['0-299999','До 300 000'],['300000-499999','300 000 – 499 999'],['500000-799999','500 000 – 799 999'],['800000-999999','800 000 – 999 999'],['1000000','От 1 000 000']])}
   <button onClick={()=>refresh(v=>v+1)}>Обновить</button>
  </div>
  {error?<p role="alert">Не удалось загрузить аналитику. Попробуйте обновить отчёт.</p>:!report||!c?<p role="status">Загружаем историю…</p>:<>
   <div className="sales-grid">{Object.entries({ready:'Готовые расчёты',opened:'Открыли редактор',cases:'Сменили корпус в предложении',changed:'Изменили состав или количество',confirmed:'Применили в редакторе'}).map(([k,title])=>
    <section key={k}>{title}<strong>{c[k]}</strong><small>{k==='ready'?'С сохранённой историей':c.ready?Math.round(100*c[k]/c.ready)+'% от готовых расчётов':'—'}</small></section>)}</div>
   <p>После изменений, включая черновики · Только расчёт — {c.saved} · Оформили заказ — {c.submitted} · Отменили — {c.cancelled}</p>
   <div className="sales-grid">
    <section><h2>Что меняли</h2>{report.categories.map(([label,n])=><div className="sales-line" key={label}><span>{label}</span><b>{n}</b></div>)}
     {!report.categories.length&&'Нет применённых изменений.'}</section>
    <section><h2>Частые замены · до 20 пар</h2>{report.pairs.map((p,i)=><div className="sales-line" key={i}>
     <span>{p.before} → {p.after}<small>{p.category} · SKU {p.fromSku} → {p.toSku}</small></span><b>{p.count}</b></div>)}
     {!report.pairs.length&&'Нет применённых замен.'}</section>
   </div>
   <p>Категории и пары учитываются один раз на заявку по применённым изменениям. В историю попадают только прошедшие проверку составы.</p>
   <h2>История изменений · {c.changed}</h2>
   {report.entries.map(e=><History key={e.id} entry={e}/>)}
   {!report.entries.length&&<p>За выбранный период изменений нет. Старые расчёты без истории не учитываются.</p>}
   {c.changed>20&&<div className="catalog-toolbar">
    <button disabled={page===1} onClick={()=>setFilters({...filters,page:String(page-1)})}>Назад</button>
    <span>{page} из {Math.ceil(c.changed/20)}</span>
    <button disabled={page*20>=c.changed} onClick={()=>setFilters({...filters,page:String(page+1)})}>Далее</button></div>}
  </>}
 </section>
}
