import {useEffect,useState} from 'react'
import {adminFetch} from './admin-fetch'
import './sales-analytics.css'

type Series=Record<string,number>
type Report={counts:Series; cities:string[]; stops:Series; reasons:Series; errors:Series}
const steps:Record<string,string>={proposal:'Предложение',ready:'Готовая сборка',editing:'Редактор',pickup:'Получение',payment:'Оплата',review:'Проверка заказа',contact:'Контакты',website:'Переход на сайт',calculating:'Расчёт',build_failed:'Сбой подбора',call_limit:'Лимит обращений к ИИ',ai_audit_incomplete:'Проверка пожеланий не завершена'}
function breakdown(title:string,series:Series){
 const rows=Object.entries(series).sort((a,b)=>b[1]-a[1])
 return <section><h2>{title}</h2>{!rows.length&&<small>Нет данных</small>}{rows.map(([key,n])=><div className="sales-line" key={key}><span>{steps[key]??key}</span><b>{n}</b></div>)}</section>
}
export function SalesAnalytics(){
 const [days,setDays]=useState('30'),[city,setCity]=useState(''),[version,refresh]=useState(0)
 const [report,setReport]=useState<Report>(),[error,setError]=useState(false)
 useEffect(()=>{
  const controller=new AbortController()
  setError(false);setReport(undefined)
  adminFetch((import.meta.env.VITE_API_URL??'')+'/api/v1/admin/sales-analytics?'+new URLSearchParams({days,city}),{credentials:'include',signal:controller.signal})
   .then(r=>{if(!r.ok)throw Error();return r.json()}).then(r=>{if(!controller.signal.aborted)setReport(r)})
   .catch(()=>{if(!controller.signal.aborted)setError(true)})
  return ()=>controller.abort()
 },[days,city,version])
 const c=report?.counts
 const percent=(n:number,d:number)=>d?(100*n/d).toLocaleString('ru-RU',{maximumFractionDigits:1})+'%':'—'
 return <section className="catalog-page sales-report">
  <div className="catalog-heading"><div><h1>Аналитика продаж</h1><p>По дате создания расчёта · время Казахстана</p></div></div>
  <div className="catalog-toolbar">
   <label className="catalog-select-label">Период<select value={days} onChange={e=>{setDays(e.target.value);setCity('')}}>{[1,7,30,90,365].map(d=><option key={d} value={d}>{d===1?'Сегодня':d+' дней'}</option>)}</select></label>
   <label className="catalog-select-label">Город сборки<select value={city} onChange={e=>setCity(e.target.value)}><option value="">Все города</option>{(report?.cities??(city?[city]:[])).map(x=><option key={x}>{x}</option>)}</select></label>
   <button className="catalog-button" onClick={()=>refresh(v=>v+1)}>Обновить</button>
  </div>
  {error?<p role="alert">Не удалось загрузить аналитику</p>:!c||!report?<p role="status">Загружаем расчёты…</p>:!c.calculations?<p>За этот период расчётов нет.</p>:<>
   <div className="sales-grid">{Object.entries({calculations:'Запущено расчётов',ready:'Готовые предложения',submitted:'Оформлено заказов',paid:'Оплачено в Битриксе'}).map(([key,label])=>
   <section key={key}>{label}<strong>{c[key]}</strong><small>{key==='calculations'?'Повторы учтены один раз':percent(c[key],c.calculations)+' от расчётов'}</small></section>)}</div>
   <p>Из готовых предложений в заказы перешло <b>{percent(c.submitted,c.ready)}</b>. Конверсия готовых предложений в оплату — <b>{percent(c.paid,c.ready)}</b>. Оформленные заказы включают последующие отмены. В оплатах учтены только подтверждённые данные Битрикса без отмен. Заказов без данных об оплате — {c.unknown_payment}.</p>
   <div className="sales-grid">
    {breakdown('Результат подбора',{'В процессе':c.pending,'Не завершён':c.unfinished,'Нет подходящей сборки':c.no_fit,'Ошибка':c.failed,'Только расчёт':c.saved,'Без решения':c.undecided,'Завершено менеджером':c.completed,'Отменено':c.cancelled})}
    {breakdown('Последний шаг без решения',report.stops)}
    {breakdown('Причины отмен',report.reasons)}
    {breakdown('Ошибки подбора',report.errors)}
   </div>
   <p>Отсчёт начинается при запуске расчёта. Закрытие диалога до расчёта не учитывается. Причины отмен сгруппированы по тексту из Битрикса или отметке менеджера. Если клиент не оформил заказ, причина отказа неизвестна.</p>
  </>}
 </section>
}
