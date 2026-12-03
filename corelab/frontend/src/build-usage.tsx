import { useEffect, useState } from 'react'
import { adminFetch } from './admin-fetch'

type Call = {model:string; stage:string; status:string; input?:number; cached?:number; output?:number; kzt?:string; usd_kzt?:string; error?:string|number}
type Run = {id:string; date:string; status:string; budget:number|null; calls:Call[]; partial:boolean; kzt:string}
const money=(n:string)=>Number(n).toLocaleString('ru-RU',{maximumFractionDigits:4})+' ₸'
const num=(v:number|undefined)=>v==null?'нет данных':v.toLocaleString('ru-RU')
const stages:Record<string,string>={selection:'Подбор',audit:'Аудит',audit_retry:'Повторный аудит'}
const states:Record<string,string>={started:'Нет итогового статуса',completed:'Завершён',failed:'Не завершён',ok:'Ответ получен',error:'Ошибка',pending:'Нет ответа'}

export function BuildUsage({revision}:{revision:number}){
  const [page,setPage]=useState(1),[runs,setRuns]=useState<Run[]>([]),[more,setMore]=useState(false),[error,setError]=useState(false)
  useEffect(()=>{
    const controller=new AbortController()
    setError(false)
    adminFetch((import.meta.env.VITE_API_URL??'')+'/api/v1/admin/logs/build-usage?page='+page,{credentials:'include',signal:controller.signal})
      .then(async r=>{if(!r.ok)throw Error();const data=await r.json();if(!controller.signal.aborted){setRuns(data.items);setMore(data.more)}})
      .catch(()=>{if(!controller.signal.aborted)setError(true)})
    return ()=>controller.abort()
  },[revision,page])
  return <section className="logs-panel"><h2>Расходы на подбор ПК</h2>
    {error?<p role="alert">Не удалось загрузить расходы.</p>:runs.length===0?<p>Расчётов с учётом токенов пока нет.</p>:runs.map(run=>{
      const knownTokens=run.calls.reduce((n,c)=>n+(c.input??0)+(c.output??0),0)
      const partialTokens=run.calls.some(c=>c.input==null||c.output==null)
      return <details className="logs-job" key={run.id}><summary>{new Date(run.date).toLocaleString('ru-RU')} · Бюджет {num(run.budget??undefined)} ₸ · {states[run.status]} · {run.calls.length} обращ. · {knownTokens.toLocaleString('ru-RU')} {partialTokens?'известных токенов':'токенов'} · {run.partial?'Известная часть: ':''}{money(run.kzt)}</summary>
        <p>Расчёт {run.id}</p>
        {run.calls.map((c,i)=><p key={i}>{i+1}. {stages[c.stage]} · {c.model} · {states[c.status]} {c.error??''}<br/>
          Вход {num(c.input)}, из него кэш {num(c.cached)}, выход {num(c.output)} · {c.kzt==null?'Стоимость неизвестна':money(c.kzt)+' по курсу '+c.usd_kzt+' ₸/$'}</p>)}
      </details>})}
    {(page>1||more)&&<div className="logs-pagination"><button disabled={page===1} onClick={()=>setPage(page-1)}>Назад</button><span>{page}</span><button disabled={!more} onClick={()=>setPage(page+1)}>Далее</button></div>}
  </section>
}
