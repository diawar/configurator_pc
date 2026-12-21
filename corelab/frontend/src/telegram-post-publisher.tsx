import { useEffect, useRef, useState, type FormEvent } from 'react'
import { postLayouts, type PostLayout } from './telegram-post-cover'
import { adminFetch } from './admin-fetch'
import { AppIcon } from './icons'

type Integration = {
  status: 'not_configured' | 'configured' | 'ready' | 'missing_rights' | 'unavailable' | 'invalid_token'
  channel: string
  bot: string
}
type Post = { winter_until?:number; slide_hash?:string; order_id: number; city: string; loan_price: string; caption: string }
type Schedule={id:number;order_id:number|null;due_at:number;state:'review'|'rejected'|'expired'|'pending'|'published'|'sending'|'blocked';result?:string}
const scheduleLabels={review:"Ждёт подтверждения",rejected:"Отклонено",expired:"Время вышло",pending:'Запланировано',sending:'Отправка не подтверждена',blocked:'Требует проверки',published:'Опубликовано'}
type Receipt = { message_id: number; url: string }

const labels: Record<Integration['status'], string> = {
  not_configured: 'Добавьте токен бота из BotFather.',
  configured: 'Токен сохранён. Проверьте право публикации.',
  ready: 'Бот может публиковать в канале.',
  missing_rights: 'Telegram не подтвердил право бота публиковать в канале.',
  unavailable: 'Telegram временно недоступен.',
  invalid_token: 'Telegram отклонил сохранённый токен.',
}

async function publisherRequest<T>(path: string, options: { method?: string; payload?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const { method = 'GET', payload, signal } = options
  const csrf = decodeURIComponent(document.cookie.split('; ').find(item => item.startsWith('corelab_csrf='))?.slice('corelab_csrf='.length) ?? '')
  const response = await adminFetch(`${import.meta.env.VITE_API_URL ?? ''}/api/v1/admin/telegram-posts/${path}`, {
    method, credentials: 'include', signal,
    ...(payload === undefined ? {} : {
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(payload),
    }),
  })
  const body = await response.json().catch(() => null)
  if (!response.ok || !body) throw new Error(typeof body?.detail === 'string' ? body.detail : 'Не удалось выполнить запрос к Telegram.')
  return body
}

export function TelegramPostPublisher({ post, preview, renderPhoto }: {
  post: Post | null
  preview: string
  renderPhoto: () => Promise<string>
}) {
  const [integration, setIntegration] = useState<Integration>()
  const [checking, setChecking] = useState(true)
  const [changingToken, setChangingToken] = useState(false)
  const [integrationError, setIntegrationError] = useState('')
  const [sending, setSending] = useState(false)
  const [publishError, setPublishError] = useState('')
  const [confirmation, setConfirmation] = useState<{ key: string; preview: string }>()
  const [published, setPublished] = useState<{ key: string; preview: string; receipt: Receipt }>()
  const [when,setWhen]=useState('')
  const [jobs,setJobs]=useState<Schedule[]>([])
  const [notice,setNotice]=useState('')
  async function refreshJobs(){
    try{const list=await publisherRequest<{items:Schedule[]}>('schedule');setJobs(list.items??[])}
    catch{setPublishError('Не удалось загрузить расписание.')}
  }
  useEffect(()=>{void refreshJobs()},[])
  async function cancelJob(id:number){
    try{await publisherRequest('schedule/'+id,{method:'DELETE',payload:{}});setNotice('Публикация снята.');await refreshJobs()}
    catch(e){setPublishError((e as Error).message)}
  }
  const inFlight = useRef(false)
  const key = post && preview ? JSON.stringify([post,when]) : ''
  const confirming = Boolean(key && confirmation?.key === key && confirmation.preview === preview)
  const receipt = published?.key === key && published.preview === preview ? published.receipt : undefined

  useEffect(() => {
    const controller = new AbortController()
    publisherRequest<Integration>('integration?check=true', { signal: controller.signal })
      .then(status => { if (!controller.signal.aborted) setIntegration(status) })
      .catch(error => { if (!controller.signal.aborted) setIntegrationError(error.message) })
      .finally(() => { if (!controller.signal.aborted) setChecking(false) })
    return () => controller.abort()
  }, [])

  async function checkAccess() {
    setConfirmation(undefined)
    setChecking(true)
    setIntegrationError('')
    try { setIntegration(await publisherRequest<Integration>('integration?check=true')) }
    catch (error) { setIntegrationError(error instanceof Error ? error.message : 'Не удалось проверить право публикации.') }
    finally { setChecking(false) }
  }

  async function saveToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (checking || sending) return
    const form = event.currentTarget
    const token = String(new FormData(form).get('publishing-token') ?? '').trim()
    if (!token) return
    form.reset()
    setChecking(true)
    setIntegrationError('')
    try {
      setIntegration(await publisherRequest<Integration>('integration', { method: 'PUT', payload: { token } }))
      setChangingToken(false)
    } catch (error) {
      setIntegrationError(error instanceof Error ? error.message : 'Не удалось сохранить токен.')
    } finally { setChecking(false) }
  }

  async function publish() {
    if (!post || !confirming || inFlight.current || integration?.status !== 'ready') return
    inFlight.current = true
    setSending(true)
    setPublishError('')
    setConfirmation(undefined)
    try {
      const photo = (await renderPhoto()).split(',')[1]
      if (!photo) throw new Error('Не удалось подготовить фото для Telegram.')
      if(when){
        const due=Math.floor(Date.parse(when+':00+05:00')/1000)
        if(!Number.isFinite(due)||due<=Date.now()/1000)throw Error('Выберите время в будущем.')
        await publisherRequest('schedule?due_at='+due,{method:'POST',payload:{...post,photo}})
        setNotice('Пост запланирован. Перед отправкой проверим цену, состав и наличие.')
        await refreshJobs()
        return
      }
      const receipt = await publisherRequest<Receipt>('publish', { method: 'POST', payload: { ...post, photo } })
      setPublished({ key, preview, receipt })
    } catch (error) {
      setPublishError(error instanceof Error ? error.message : 'Не удалось опубликовать пост.')
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }

  async function sendTest() {
    if (!post || !preview || inFlight.current) return
    inFlight.current = true
    setSending(true)
    setConfirmation(undefined)
    setPublishError('')
    setNotice('')
    try {
      const photo = (await renderPhoto()).split(',')[1]
      const result = await publisherRequest<{message_id:number}>('test', {method:'POST',payload:{...post,photo}})
      setNotice('Тест отправлен в ваш личный Telegram · №' + result.message_id)
    } catch (error) {
      setPublishError((error as Error).message)
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }
  const tooLong = (post?.caption.length ?? 0) > 1024
  const showTokenForm = changingToken || integration?.status === 'not_configured'
  return <section className="telegram-post-section telegram-post-publisher">
    <button className="catalog-button" type="button" disabled={!post || !preview || sending || tooLong}
      onClick={()=>void sendTest()}>Тест в мой Telegram</button>
    <h2>Публикация в канале</h2>
    {checking ? <p role="status">Проверяем подключение…</p> : integration && <p>{labels[integration.status]}</p>}
    {integrationError && <p className="telegram-post-error" role="alert">{integrationError}</p>}
    {showTokenForm ? <form className="telegram-post-section" onSubmit={saveToken}>
      <label>Токен @over_pc_posts_bot<input name="publishing-token" type="password" autoComplete="new-password" maxLength={121} required /></label>
      <div className="telegram-post-actions">
        <button className="catalog-button" disabled={checking || sending}>Сохранить токен</button>
        {changingToken && <button className="catalog-button" type="button" disabled={checking} onClick={() => setChangingToken(false)}>Отмена</button>}
      </div>
    </form> : <div className="telegram-post-actions">
      <button className="catalog-button" type="button" disabled={checking || sending} onClick={() => void checkAccess()}><AppIcon name="refresh-cw" /> Проверить права</button>
      {integration && <button className="catalog-button" type="button" disabled={checking || sending} onClick={() => { setConfirmation(undefined); setChangingToken(true) }}>Заменить токен</button>}
    </div>}
    <label>Отправить позже · время Казахстана (UTC+5)
      <input type="datetime-local" value={when} disabled={sending} onChange={e=>{setWhen(e.target.value);setConfirmation(undefined);setNotice('')}}/>
    </label>
    <small>Оставьте дату пустой для отправки сейчас.</small>
    {notice&&<p role="status">{notice}</p>}
    <details><summary>Расписание и история ({jobs.length})</summary>
      <button className="catalog-button" onClick={()=>void refreshJobs()}>Обновить</button>
      {jobs.map(j=><p key={j.id}>{j.order_id === null ? 'Автосборка' : '№'+j.order_id} · {new Date(j.due_at*1000).toLocaleString('ru-RU',{timeZone:'Asia/Almaty'})} · {scheduleLabels[j.state]}{' '}
        {j.state==='published'&&j.result?<a href={j.result} target="_blank" rel="noreferrer">Открыть пост</a>:j.result}
        {j.state==='pending'&&<button className="catalog-button" onClick={()=>void cancelJob(j.id)}>Снять с публикации</button>}
      </p>)}
    </details>
    {tooLong && <p className="telegram-post-error" role="alert">Подпись длиннее 1024 знаков. Сократите вступление, состав или замеры.</p>}
    {publishError && <p className="telegram-post-error" role="alert">{publishError}</p>}
    {receipt ? <p role="status">Опубликовано. <a href={receipt.url} target="_blank" rel="noreferrer">Открыть пост в Telegram</a></p>
      : confirming ? <div className="telegram-post-section">
        <p>Отправить пост в публичный канал {integration?.channel}{when?' · '+when.replace('T',' ')+' UTC+5':''}?</p>
        <div className="telegram-post-actions">
          <button className="catalog-button telegram-post-primary" type="button" disabled={checking || integration?.status !== 'ready'} onClick={() => void publish()}>{when?'Да, запланировать':'Да, опубликовать'}</button>
          <button className="catalog-button" type="button" onClick={() => setConfirmation(undefined)}>Отмена</button>
        </div>
      </div> : <button className="catalog-button telegram-post-primary" type="button"
        disabled={!key || tooLong || checking || sending || showTokenForm || integration?.status !== 'ready'}
        onClick={() => { setPublishError(''); setConfirmation({ key, preview }) }}>
        <AppIcon name="message-circle" /> {sending ? 'Отправляем…' : when?'Запланировать':'Опубликовать в ТГ'}
      </button>}
  </section>
}

type Plan = {enabled:boolean; at:string; city:string; types:string[]; budgets:number[]; layout?:PostLayout}
type Automation = {mine:boolean; linked:boolean; plan:Plan; notice:string}
const weekdays=['Пн','Вт','Ср','Чт','Пт','Сб','Вс']
const kinds={gaming:'Игровой',office:'Офисный',creative:'Творчество',any:'Любой',off:'Пропустить'}

export function AutoPosts(){
  const [status,setStatus]=useState<Automation>()
  const [plan,setPlan]=useState<Plan>()
  const [url,setUrl]=useState('')
  const [reviewOrder,setReviewOrder]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  async function run(action=''){
    setBusy(true)
    setError('')
    try{
      if(action==='link'){
        const data=await publisherRequest<{url:string}>('automation/link',{method:'POST',payload:{}})
        setUrl(data.url)
      }else if(action){
        await publisherRequest(action==='prepare'?'automation/prepare':'automation',{
          method:action==='prepare'?'POST':action==='unlink'?'DELETE':'PUT',payload:action==='save'?plan:action==='prepare'&&reviewOrder?{order_id:Number(reviewOrder)}:{},
        })
      }
      const next=await publisherRequest<Automation>('automation')
      setStatus(next)
      setPlan(next.plan)
      if(next.linked || action==='unlink')setUrl('')
    }catch(e){setError((e as Error).message)}
    finally{setBusy(false)}
  }
  return <details className="catalog-card telegram-automation" onToggle={e=>{if(e.currentTarget.open&&!status&&!busy)void run()}}>
    <summary>Автопубликации с согласованием в Telegram</summary>
    <p>Для ПК с видеокартой проверяем мощность и сертификат БП. Минимум для бюджетных моделей — 500 Вт и 80 PLUS Standard.</p>
    <p>За два часа до выхода бот проверит готовые расчёты. Если подходящего нет, подберёт новую сборку для выбранного города в пределах бюджета. Без вашего одобрения пост не выйдет.</p>
    {error&&<p role="alert">{error}</p>}
    {status&&!status.mine&&<p>Согласование закреплено за другим администратором.</p>}
    {status?.mine&&!status.linked&&<>
      <button type="button" disabled={busy} className="catalog-button" onClick={()=>void run('link')}>Привязать мой Telegram</button>
      {url&&<p><a href={url} target="_blank" rel="noreferrer">Открыть @over_pc_posts_bot</a> и нажать «Старт». Ссылка личная, действует 10 минут. Затем обновите статус.</p>}
    </>}
    {status?.linked&&plan&&<fieldset disabled={busy} className="telegram-post-benchmark">
      <legend>Мой Telegram подключён</legend>
      <label className="telegram-post-toggle"><input type="checkbox" checked={plan.enabled}
        onChange={e=>setPlan({...plan,enabled:e.target.checked})}/>Включить расписание</label>
      <label>Город<select value={plan.city} onChange={e=>setPlan({...plan,city:e.target.value})}>
        {['Алматы','Павлодар','Астана'].map(city=><option key={city}>{city}</option>)}</select></label>
      <label>Время выхода по Астане<input type="time" value={plan.at} onChange={e=>setPlan({...plan,at:e.target.value})}/></label>
      <label>Шаблон обложки<select value={plan.layout ?? 'auto'} onChange={e=>setPlan({...plan,layout:e.target.value as PostLayout})}>
        {postLayouts.map(layout=><option key={layout.value} value={layout.value}>{layout.title}</option>)}
      </select></label>
      <p>Назначение и бюджет в ₸. Ноль — без лимита.</p>
      {weekdays.map((day,i)=><div key={day} className="telegram-post-benchmark-pair">
        <label>{day}<select value={plan.types[i]} onChange={e=>setPlan({...plan,types:plan.types.map((v,j)=>i===j?e.target.value:v)})}>
          {Object.entries(kinds).map(([v,label])=><option value={v} key={v}>{label}</option>)}</select></label>
        <label>До, ₸<input type="number" min="0" max="100000000" value={plan.budgets[i]}
          onChange={e=>setPlan({...plan,budgets:plan.budgets.map((v,j)=>i===j?Number(e.target.value):v)})}/></label>
      </div>)}
      <small>Изменение расписания снимет подготовленные автопосты, включая одобренные.</small>
      <button type="button" className="catalog-button telegram-post-primary" disabled={!plan.at} onClick={()=>void run('save')}>Сохранить расписание</button>
      {status.plan.enabled&&<label>Номер расчёта для согласования
        <input type="number" min="1" step="1" value={reviewOrder} onChange={e=>setReviewOrder(e.target.value)}
          placeholder="Пусто — подбор по расписанию" />
      </label>}
      {status.plan.enabled&&<button type="button" className="catalog-button" disabled={JSON.stringify(plan)!==JSON.stringify(status.plan)||Boolean(reviewOrder&&!/^[1-9]\d*$/.test(reviewOrder))}
        onClick={()=>void run('prepare')}>Предложить ближайший пост сейчас</button>}
      <button type="button" className="catalog-button" onClick={()=>{if(window.confirm('Отключить согласование и снять автопосты?'))void run('unlink')}}>Отвязать Telegram</button>
    </fieldset>}
    {status?.notice&&<p role="status">{status.notice}</p>}
    <button type="button" disabled={busy} className="catalog-button" onClick={()=>void run()}>{busy?'Проверяем…':'Обновить статус'}</button>
  </details>
}
