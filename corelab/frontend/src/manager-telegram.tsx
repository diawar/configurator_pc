import { useEffect, useState } from 'react'
import { adminFetch } from './admin-fetch'

type Status = { available: boolean; linked: boolean }
type Pairing = { url: string; expires_at: number }

async function request<T>(method = 'GET'): Promise<T> {
  const csrf = decodeURIComponent(document.cookie.split('; ').find(value => value.startsWith('corelab_csrf='))?.slice('corelab_csrf='.length) ?? '')
  const response = await adminFetch(`${import.meta.env.VITE_API_URL ?? ''}/api/v1/admin/manager-telegram`, {
    method, credentials: 'include', headers: { 'X-CSRF-Token': csrf },
  })
  const data = await response.json()
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Не удалось обновить привязку Telegram')
  return data
}

export function ManagerTelegram() {
  const [status, setStatus] = useState<Status>()
  const [pairing, setPairing] = useState<Pairing>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    request<Status>().then(value => { if (active) setStatus(value) })
      .catch(() => { if (active) setError('Не удалось проверить подключение Telegram') })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!pairing) return
    let active = true
    async function refresh() {
      try {
        const next = await request<Status>()
        if (active && next.linked) { setStatus(next); setPairing(undefined); setError('') }
      } catch { /* The active link remains usable while the status check is retried. */ }
    }
    const interval = window.setInterval(() => void refresh(), 3000)
    const timeout = window.setTimeout(() => { setPairing(undefined); setError('Срок ссылки истёк. Получите новую.') },
      Math.max(0, pairing.expires_at * 1000 - Date.now()))
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      window.clearInterval(interval)
      window.clearTimeout(timeout)
      window.removeEventListener('focus', refresh)
    }
  }, [pairing])

  async function change(method: 'POST' | 'DELETE') {
    if (busy) return
    setBusy(true); setError('')
    try {
      if (method === 'POST') setPairing(await request<Pairing>(method))
      else {
        await request(method)
        setStatus(value => value ? { ...value, linked: false } : value)
        setPairing(undefined)
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось обновить привязку Telegram') }
    finally { setBusy(false) }
  }

  return <section className="catalog-toolbar orders-toolbar orders-telegram" aria-label="Уведомления в Telegram">
    <strong>Уведомления в Telegram</strong>
    {status?.linked ? <><span role="status">Подключены</span><button className="catalog-button" disabled={busy} onClick={() => void change('DELETE')}>Отключить</button></> :
      pairing ? <><a className="catalog-button" href={pairing.url} target="_blank" rel="noreferrer">Открыть бота</a>
        <span>Нажмите «Старт» в личном чате с ботом.</span>
        <button className="catalog-button" disabled={busy} onClick={() => void change('DELETE')}>Отменить подключение</button></> :
        status?.available ? <button className="catalog-button" disabled={busy} onClick={() => void change('POST')}>Подключить Telegram</button> :
          status && <span>Бот организации пока недоступен</span>}
    {error && <span className="orders-error" role="alert">{error}</span>}
  </section>
}
