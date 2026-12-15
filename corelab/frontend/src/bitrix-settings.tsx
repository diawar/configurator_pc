import { type FormEvent, useEffect, useState } from 'react'

type MethodResult = {
  method: string
  http_status: number | null
  exists: boolean | null
  available: boolean | null
}
type CheckResult = { ok: boolean; methods: MethodResult[] }
type Request = (path: string, method?: string, body?: unknown) => Promise<unknown>

function methodStatus(method: MethodResult) {
  if (method.http_status === null) return 'Нет ответа'
  if (method.http_status !== 200) return `HTTP ${method.http_status}`
  if (method.exists === false) return 'Метод отсутствует'
  if (method.exists === true && method.available === false) return 'Метод недоступен'
  if (method.exists === true && method.available === true) return 'Доступен'
  return 'Неожиданный ответ'
}

export function BitrixSettings({ request }: { request: Request }) {
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [busy, setBusy] = useState<'save' | 'check' | null>(null)
  const [error, setError] = useState('')
  const [result, setResult] = useState<CheckResult | null>(null)

  useEffect(() => {
    let active = true
    request('/bitrix').then(data => {
      if (active) setConfigured((data as { configured: boolean }).configured)
    }).catch(reason => {
      if (active) setError(reason.message)
    })
    return () => { active = false }
  }, [request])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const field = event.currentTarget.elements.namedItem('webhook_url') as HTMLInputElement
    setBusy('save')
    setError('')
    setResult(null)
    try {
      await request('/bitrix', 'PUT', { webhook_url: field.value.trim() })
      setConfigured(true)
      field.value = ''
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось сохранить вебхук.')
    } finally {
      setBusy(null)
    }
  }

  async function check() {
    setBusy('check')
    setError('')
    setResult(null)
    try {
      setResult(await request('/bitrix/check', 'POST') as CheckResult)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось проверить подключение.')
    } finally {
      setBusy(null)
    }
  }

  return <section className="settings-card" aria-labelledby="bitrix-settings-title">
    <div className="settings-card-heading">
      <div><h2 id="bitrix-settings-title">Битрикс</h2><p>Подключение к интернет-магазину over-shop.kz</p></div>
      {configured !== null && <span className={`settings-status ${configured ? 'connected' : ''}`}>
        {configured ? 'Вебхук сохранён' : 'Вебхук не добавлен'}
      </span>}
    </div>
    <form className="mini-app-integration" onSubmit={save}>
      <label>Адрес входящего вебхука
        <input name="webhook_url" type="password" autoComplete="off" spellCheck={false}
          maxLength={512} required disabled={busy !== null} />
      </label>
      <p className="settings-help">Вставьте базовый адрес вебхука без названия REST-метода.</p>
      <div className="settings-inline-actions">
        <button className="catalog-button button-cta" type="submit" disabled={busy !== null}>
          {busy === 'save' ? 'Сохранение…' : 'Сохранить'}
        </button>
        <button className="catalog-button" type="button" disabled={!configured || busy !== null} onClick={() => void check()}>
          {busy === 'check' ? 'Проверка…' : 'Проверить подключение'}
        </button>
      </div>
    </form>
    {error && <p className="settings-message error" role="alert">{error}</p>}
    {result && <div role="status">
      <p>{result.ok ? 'Подключение работает. Все необходимые методы доступны.' : 'Подключение не прошло полную проверку.'}</p>
      <ul>{result.methods.map(method => <li key={method.method}><code>{method.method}</code> — {methodStatus(method)}</li>)}</ul>
    </div>}
  </section>
}
