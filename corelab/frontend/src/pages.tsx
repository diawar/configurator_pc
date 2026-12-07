import { adminFetch as fetch } from './admin-fetch'
import { AppIcon } from './icons'
import { APP_NAME } from './app-name'
import { canEditCatalog, roleLabel } from './roles'
import { FormEvent, ReactNode, useEffect, useLayoutEffect, useState } from 'react'
import { E2E_COLOR, initialColor, rememberColor, themeStyle, validColor } from './organization-theme'
import { Link, matchPath, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import './auth.css'
import './onboarding.css'

const API = import.meta.env.VITE_API_URL ?? ''
type Session = { username: string; role: string; organization_context?: string; onboarding_required?: boolean; organization?: { id: number; name: string; short_name?: string | null; logo_url?: string | null; primary_color?: string }; csrf_token?: string; must_change_password?: boolean }

export function LoginPage() {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [mfa, setMfa] = useState<{ mode: 'verify' | 'setup'; secret?: string; enrollment?: string }>()
  const [recovery, setRecovery] = useState<{ session: Session; codes: string[] }>()
  const navigate = useNavigate()
  const location = useLocation()
  useEffect(() => {
    const previousTitle = document.title
    document.title = `Вход — ${APP_NAME}`
    return () => { document.title = previousTitle }
  }, [])
  function enterWorkspace(session: Session) {
    if (session.organization) rememberColor(session.organization.id, session.organization.primary_color)
    sessionStorage.setItem('corelab_session', JSON.stringify(session))
    const from = location.state?.from
    const managerDestination = typeof from === 'string' && /^\/admin\/orders\?order=[1-9]\d{0,9}$/.test(from) ? from : '/admin/orders'
    navigate(session.role === 'platform_admin' ? '/admin/organizations' : session.role === 'manager' ? managerDestination : session.onboarding_required ? '/admin/setup' : '/admin/catalog', { replace: true })
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (recovery) { enterWorkspace(recovery.session); return }
    setError(''); setBusy(true)
    const form = event.currentTarget
    const data = new FormData(form)
    try {
      const response = await fetch(`${API}/api/v1/admin/auth/login`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: data.get('username'), password: data.get('password'),
          mfa_code: data.get('mfa_code')?.toString().trim(), mfa_enrollment: mfa?.enrollment }),
      })
      if (!response.ok) {
        const reason = (await response.json().catch(() => ({}))).detail
        setError(response.status === 429 ? 'Слишком много попыток. Подождите минуту.' :
          response.status === 401 ? reason === 'Invalid or expired two-factor code'
            ? 'Код неверен, уже использован или истёк. Попробуйте новый код.' : 'Неверный логин или пароль'
            : 'Не удалось войти')
        return
      }
      const result = await response.json()
      if (response.status === 202) {
        setMfa({ mode: result.mfa, secret: result.secret, enrollment: result.enrollment })
        return
      }
      const { recovery_codes: codes, ...session } = result
      form.reset()
      if (Array.isArray(codes) && codes.length) setRecovery({ session, codes })
      else enterWorkspace(session)
    } catch { setError('Сервер пока недоступен') } finally { setBusy(false) }
  }

  if (recovery) return <AuthFrame title="Коды восстановления" onSubmit={submit} submitLabel="Продолжить вход">
    <p className="over-auth-description">Сохраните эти коды в безопасном месте. Каждый код можно использовать один раз, если приложение-аутентификатор недоступно.</p>
    <ul className="over-recovery-codes">{recovery.codes.map(code => <li key={code}><code>{code}</code></li>)}</ul>
  </AuthFrame>
  return <AuthFrame title="Вход" onSubmit={submit} submitLabel={busy ? 'Входим…' : 'Войти'} disabled={busy}>
    <label htmlFor="login-username">Логин</label>
    <input id="login-username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required aria-invalid={!!error} />
    <label htmlFor="login-password">Пароль</label>
    <div className="over-password-field">
      <input id="login-password" name="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" required aria-invalid={!!error} />
      <button type="button" aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'} aria-pressed={showPassword} onClick={() => setShowPassword(value => !value)}>
        {showPassword ? 'Скрыть' : 'Показать'}
      </button>
    </div>
    {mfa?.mode === 'setup' && <div className="over-auth-mfa">
      <p className="over-auth-description">Добавьте учётную запись {APP_NAME} в приложение-аутентификатор по этому ключу. Выберите код по времени.</p>
      <code>{mfa.secret}</code>
    </div>}
    {mfa && <>
      <label htmlFor="login-mfa">{mfa.mode === 'setup' ? 'Код из приложения' : 'Код из приложения или код восстановления'}</label>
      <input id="login-mfa" name="mfa_code" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required autoFocus maxLength={24} />
      <button className="over-mfa-restart" type="button" onClick={() => { setMfa(undefined); setError('') }}>Вернуться к входу</button>
    </>}
    {error && <p className="over-auth-error" role="alert">{error}</p>}
  </AuthFrame>
}

function AuthFrame({ title, description, submitLabel, disabled, onSubmit, children }: {
  title: string
  description?: string
  submitLabel: string
  disabled?: boolean
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  children: ReactNode
}) {
  return <main className="over-auth-page">
    <form className="over-auth-card" aria-labelledby="auth-heading" onSubmit={onSubmit}>
      <div className="over-auth-brand">{APP_NAME}</div>
      <h1 id="auth-heading">{title}</h1>
      {description && <p className="over-auth-description">{description}</p>}
      {children}
      <button className="over-auth-submit" type="submit" disabled={disabled}>{submitLabel}</button>
    </form>
  </main>
}

export function AdminLayout() {
  const location = useLocation(); const navigate = useNavigate()
  const [session, setSession] = useState<Session | null>(() => { try { return JSON.parse(sessionStorage.getItem('corelab_session') ?? 'null') } catch { return null } })
  const [color, setColor] = useState<string | null>(() => initialColor(session?.organization?.id, session?.organization?.primary_color))
  useLayoutEffect(() => {
    const id = session?.organization?.id
    const update = (event: Event) => { const detail = (event as CustomEvent).detail; if (detail.id === id && validColor(detail.color)) setColor(detail.color) }
    window.addEventListener('corelab:brand-color', update)
    const sync = (event: StorageEvent) => { if (id && event.key === `corelab:brand-color:${id}` && validColor(event.newValue)) setColor(event.newValue) }
    window.addEventListener('storage', sync)
    return () => { window.removeEventListener('corelab:brand-color', update); window.removeEventListener('storage', sync) }
  }, [session?.organization?.id])
  useEffect(() => {
    if (!session) return
    fetch(`${API}/api/v1/admin/auth/me`, { credentials: 'include' }).then(async r => {
      if (!r.ok) { sessionStorage.removeItem('corelab_session'); setSession(null); return }
      const current: Session = { ...await r.json(), ...(session.organization_context ? { organization_context: session.organization_context } : {}) }
      if (current.organization) rememberColor(current.organization.id, current.organization.primary_color)
      setColor(validColor(current.organization?.primary_color) ? current.organization.primary_color : E2E_COLOR)
      setSession(current); sessionStorage.setItem('corelab_session', JSON.stringify(current))
    }).catch(() => { sessionStorage.removeItem('corelab_session'); setSession(null) })
  }, [])
  if (!session) return <Navigate to="/admin/login" replace state={{ from: location.pathname + location.search }} />
  if (session.must_change_password) return <PasswordChange onComplete={() => {
    const updated = { ...session, must_change_password: false }
    sessionStorage.setItem('corelab_session', JSON.stringify(updated)); setSession(updated)
  }} />
  const isManager = session.role === 'manager'
  if (isManager && !['/admin/orders', '/admin/catalog', '/admin/catalog/:productId'].some(path => matchPath(path, location.pathname))) return <Navigate to="/admin/orders" replace />
  if (!isManager && session.onboarding_required && location.pathname !== '/admin/setup' && !(session.role === 'platform_admin' && ['/admin/organizations', '/admin/platform-users'].includes(location.pathname))) return <Navigate to="/admin/setup" replace />
  const platformPage = session.role === 'platform_admin' && ['/admin/organizations', '/admin/platform-users'].includes(location.pathname)
  const setupLocked = !!session.onboarding_required && !platformPage
  const brandLogo = !setupLocked && !platformPage && session.organization?.logo_url ? `${API}${session.organization.logo_url}` : null
  function menuItem(to: string, label: string, icon: ReactNode) {
    return setupLocked
      ? <span key={to} className="onboarding-nav-disabled" role="link" aria-disabled="true" aria-label={label} title="Доступно после завершения настройки"><span>{icon}</span>{label}</span>
      : <Link key={to} aria-label={label} className={(to === '/admin/properties' ? location.pathname.includes('properties') : location.pathname.startsWith(to)) ? 'active' : ''} to={to}><span>{icon}</span>{label}</Link>
  }
  async function logout() {
    const csrf = document.cookie.split('; ').find(x => x.startsWith('corelab_csrf='))?.split('=').slice(1).join('=') ?? session?.csrf_token ?? ''
    await fetch(`${API}/api/v1/admin/auth/logout`, { method: 'POST', credentials: 'include', headers: { 'X-CSRF-Token': decodeURIComponent(csrf) } }).catch(() => undefined)
    sessionStorage.removeItem('corelab_session'); setSession(null); navigate('/admin/login', { replace: true })
  }
  if (!color && !setupLocked) return <main className="content" role="status">Загрузка оформления организации…</main>
  return <div className={`admin-shell${setupLocked ? ' onboarding-shell' : ''}`} style={themeStyle(color || E2E_COLOR)}><aside className="sidebar"><div className={`brand${setupLocked ? ' onboarding-brand' : ''}`}>{brandLogo&&<span className="brand-mark small"><img src={brandLogo} alt={session.organization?.short_name?.trim() || session.organization?.name || ''} /></span>}<span>{APP_NAME}</span></div><p className="nav-caption">РАБОЧЕЕ ПРОСТРАНСТВО</p><nav aria-label="Рабочее пространство">
    {session.role === 'platform_admin' && <>{menuItem('/admin/organizations', 'Организации', <AppIcon name="globe" />)}{menuItem('/admin/platform-users', `Пользователи ${APP_NAME}`, <AppIcon name="user-plus" />)}</>}
    {menuItem('/admin/catalog', 'Каталог', <AppIcon name="layout-grid" />)}
    {!isManager && menuItem('/admin/properties', 'Свойства и значения', <AppIcon name="sliders-horizontal" />)}
    {!isManager && menuItem('/admin/sources', 'Источники', <AppIcon name="arrow-left-right" />)}
    {menuItem('/admin/orders', 'Заявки', <AppIcon name="file-spreadsheet" />)}
    {!isManager && menuItem('/admin/telegram-posts', 'Публикации в ТГ', <AppIcon name="message-circle" />)}
    {!isManager && menuItem('/admin/logs', 'Журнал', <AppIcon name="history" />)}
    {!isManager && menuItem('/admin/settings', 'Настройки', <AppIcon name="settings" />)}
  </nav>{setupLocked && <p className="onboarding-nav-note"><AppIcon name="shield-check" />Разделы откроются после настройки организации.</p>}<div className="sidebar-foot">{session.organization?.name ?? 'Организация'}</div></aside>
    <div className="main-column"><header><span>{platformPage ? `Администрирование ${APP_NAME}` : session.organization?.name ?? 'Панель управления'}</span><div className="user-menu"><span className="avatar">{session.username.slice(0, 1).toUpperCase()}</span><span>{session.username} · {roleLabel(session.role)}</span><button onClick={logout}>Выйти</button></div></header><main className="content">{session.role === 'platform_admin' && !platformPage && <div className="platform-context"><AppIcon name="shield-check" /><span>{roleLabel(session.role)} · {session.organization?.name}</span><Link to="/admin/organizations">Сменить организацию</Link></div>}{setupLocked && isManager ? <p>Администратор компании ещё настраивает организацию.</p> : <Outlet context={{ catalogReadOnly: !canEditCatalog(session.role), catalogToolsVisible: !isManager, role: session.role, organization: session.organization, username: session.username }} />}</main></div>
  </div>
}

function PasswordChange({ onComplete }: { onComplete: () => void }) {
  const [error, setError] = useState('')
  useEffect(() => {
    const previousTitle = document.title
    document.title = `Смена пароля — ${APP_NAME}`
    return () => { document.title = previousTitle }
  }, [])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError('')
    const data = new FormData(event.currentTarget)
    const csrf = document.cookie.split('; ').find(x => x.startsWith('corelab_csrf='))?.split('=').slice(1).join('=') ?? ''
    const response = await fetch(`${API}/api/v1/admin/auth/change-password`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': decodeURIComponent(csrf) }, body: JSON.stringify({ current_password: data.get('current_password'), new_password: data.get('new_password') }) }).catch(() => null)
    if (!response?.ok) { setError('Проверьте текущий пароль; новый пароль должен содержать не менее 8 символов и хотя бы один спецсимвол.'); return }
    onComplete()
  }
  return <AuthFrame title="Смените пароль" description="Перед продолжением задайте постоянный пароль из 8 или более символов, включая хотя бы один спецсимвол." onSubmit={submit} submitLabel="Сохранить пароль">
    <label>Текущий пароль<input name="current_password" type="password" autoComplete="current-password" required /></label>
    <label>Новый пароль<input name="new_password" type="password" autoComplete="new-password" minLength={8} pattern={String.raw`.*[\p{P}\p{S}].*`} title="Минимум 8 символов и хотя бы один спецсимвол" required /></label>
    {error && <p className="over-auth-error" role="alert">{error}</p>}
  </AuthFrame>
}
