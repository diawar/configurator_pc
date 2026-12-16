import { useEffect, useRef, useState, type FormEvent } from 'react'
import { adminFetch } from './admin-fetch'
import { AppIcon } from './icons'

type Integration = {
  status: 'not_configured' | 'configured' | 'ready' | 'missing_rights' | 'unavailable' | 'invalid_token'
  channel: string
  bot: string
}
type Post = { order_id: number; city: string; club_price: string; caption: string }
type Schedule={id:number;order_id:number;due_at:number;state:'pending'|'published'|'sending'|'blocked';result?:string}
const scheduleLabels={pending:'Запланировано',sending:'Отправка не подтверждена',blocked:'Требует проверки',published:'Опубликовано'}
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

  const tooLong = (post?.caption.length ?? 0) > 1024
  const showTokenForm = changingToken || integration?.status === 'not_configured'
  return <section className="telegram-post-section telegram-post-publisher">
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
      {jobs.map(j=><p key={j.id}>№{j.order_id} · {new Date(j.due_at*1000).toLocaleString('ru-RU',{timeZone:'Asia/Almaty'})} · {scheduleLabels[j.state]}{' '}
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
