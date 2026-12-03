import { useEffect, useRef, useState, type FormEvent } from 'react'
import { adminFetch } from './admin-fetch'

const API = import.meta.env.VITE_API_URL ?? ''
type Schedule = { enabled: boolean; interval_minutes: number }
type Refresh = Schedule & {
  configured: boolean
  status: 'idle' | 'queued' | 'running' | 'completed' | 'failed'
  next_run_at: string | null
  last_error: string | null
  snapshot_at: string | null
}
const statuses: Record<Refresh['status'], string> = {
  idle: 'Ожидает запуска',
  queued: 'Ожидает запуска на сервере',
  running: 'Каталог обновляется',
  completed: 'Каталог обновлён',
  failed: 'Обновление не удалось',
}
const localTime = (value: string) => new Date(value).toLocaleString('ru-RU', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Qyzylorda',
})

export function P1Refresh({ sourceId, onSnapshot }: { sourceId: number; onSnapshot: () => void }) {
  const endpoint = `${API}/api/v1/admin/sources/${sourceId}/refresh`
  const [state, setState] = useState<Refresh | null>(null)
  const [draft, setDraft] = useState<Schedule | null>(null)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const snapshot = useRef<string | null | undefined>(undefined)

  useEffect(() => {
    if (busy) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const response = await adminFetch(endpoint, { credentials: 'include', signal: controller.signal })
        if (!response.ok) throw new Error()
        const status: Refresh = await response.json()
        if (controller.signal.aborted) return
        setState(status)
        setLoadError('')
        if (snapshot.current !== undefined && status.snapshot_at !== snapshot.current) onSnapshot()
        snapshot.current = status.snapshot_at
      } catch {
        if (!controller.signal.aborted) setLoadError('Не удалось проверить состояние обновления.')
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 5000)
      }
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [endpoint, onSnapshot, busy])

  async function apply(method: 'PUT' | 'POST', event?: FormEvent) {
    event?.preventDefault()
    if (busy) return
    setBusy(true)
    setActionError('')
    const csrf = decodeURIComponent(document.cookie.split('; ').find(value => value.startsWith('corelab_csrf='))?.slice('corelab_csrf='.length) ?? '')
    try {
      const response = await adminFetch(endpoint, {
        method, credentials: 'include', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        ...(method === 'PUT' ? { body: JSON.stringify(draft) } : {}),
      })
      if (!response.ok) {
        const data = await response.json().catch(() => null)
        throw new Error(typeof data?.detail === 'string' ? data.detail : 'Не удалось выполнить действие.')
      }
      setState(await response.json())
      if (method === 'PUT') setDraft(null)
    } catch (error) {
      setActionError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const settings = draft ?? state
  const running = state?.status === 'running' || state?.status === 'queued'
  return <section className="source-refresh" aria-labelledby="p1-refresh-heading">
    <h3 id="p1-refresh-heading">Обновление каталога P1</h3>
    {settings && state?.configured && <form className="source-refresh-controls" onSubmit={event => void apply('PUT', event)}>
      <label><input type="checkbox" checked={settings.enabled}
        onChange={event => setDraft({ interval_minutes: settings.interval_minutes, enabled: event.target.checked })} /> Автообновление</label>
      <label>Интервал, мин <input type="number" min={1} max={1440} required value={settings.interval_minutes || ''}
        onChange={event => setDraft({ enabled: settings.enabled, interval_minutes: Number(event.target.value) })} /></label>
      <button className="soft-button" type="submit" disabled={busy || !draft}>Сохранить</button>
      <button className="soft-button" type="button" disabled={busy || running} onClick={() => void apply('POST')}>Обновить сейчас</button>
    </form>}
    {state && <p role="status">{state.configured ? statuses[state.status] : 'На сервере не настроен ключ P1.'}
      {state.configured && state.enabled && state.next_run_at && <> · Следующее обновление {localTime(state.next_run_at)}</>}
      {state.configured && !state.enabled && <> · Автообновление выключено</>}
    </p>}
    {(actionError || loadError || state?.last_error) && <p role="alert">{actionError || loadError || state?.last_error}</p>}
  </section>
}
