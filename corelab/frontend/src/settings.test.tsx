import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { SettingsPage } from './settings'

const fetchMock = vi.fn()
let configured = false
let aiEnabled = true
let organizationRole = 'chief_admin'
let profiles: { id: number; username: string; role: string; must_change_password: boolean }[] = []
beforeEach(() => {
  configured = false
  aiEnabled = true
  organizationRole = 'chief_admin'
  profiles = [{ id: 1, username: 'Diawar86', role: 'chief_admin', must_change_password: false }]
  document.cookie = 'corelab_csrf=settings-test'
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
    if (url.endsWith('/ai/active')) return { ok: true, json: async () => ({ provider: 'openai', enabled: aiEnabled }) }
    if (url.endsWith('/ai/openai/model')) return { ok: true, json: async () => ({ provider: 'openai', configured: true, model_id: JSON.parse(String(options?.body)).model_id }) }
    if (url.endsWith('/ai/mode')) {
      aiEnabled = JSON.parse(String(options?.body)).enabled
      return { ok: true, json: async () => ({ enabled: aiEnabled }) }
    }
    if (url.endsWith('/kimi')) return { ok: true, json: async () => ({ provider: 'Kimi', configured: options?.method === 'PUT', model_id: 'kimi-k2.6' }) }
    if (url.endsWith('/openrouter')) return { ok: true, json: async () => ({ provider: 'OpenRouter', configured: options?.method === 'PUT', model_id: 'moonshotai/kimi-k2.5' }) }
    if (url.endsWith('/organization')) return { ok: true, json: async () => ({ id: 1, name: 'ТОО "OVER-SHOP.KZ"', role: organizationRole }) }
    if (url.endsWith('/users') && options?.method === 'POST') {
      const body = JSON.parse(String(options.body))
      profiles.push({ id: 2, username: body.username, role: 'manager', must_change_password: true })
      return { ok: true, json: async () => profiles.at(-1) }
    }
    if (url.endsWith('/users')) return { ok: true, json: async () => ({ items: profiles }) }
    if (options?.method === 'PUT') configured = true
    if (options?.method === 'DELETE') configured = false
    return { ok: true, json: async () => options?.method === 'POST' ? { status: 'success', model_id: 'gpt-5.5' } : { provider: 'OpenAI', configured, model_id: 'gpt-5.5' } }
  })
})

it('switches to Kimi, saves its own key and clears the secret', async () => {
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  await screen.findByLabelText('API-ключ OpenAI')
  fireEvent.change(screen.getByLabelText('Провайдер AI'), { target: { value: 'kimi' } })
  const field = await screen.findByLabelText('API-ключ Kimi')
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Модель Kimi' })).toHaveValue('kimi-k2.6'))
  fireEvent.change(field, { target: { value: 'sk-kimi-test-0123456789012345' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить ключ' }))
  await screen.findByText('Ключ сохранён в зашифрованном виде.')
  expect(field).toHaveValue('')
  const call = fetchMock.mock.calls.find(([url, options]) => String(url).endsWith('/kimi') && options?.method === 'PUT')!
  expect(JSON.parse(String(call[1].body))).toEqual({ api_key: 'sk-kimi-test-0123456789012345', model_id: 'kimi-k2.6' })
})

it('activates an already configured provider on selection and restores it after reopening', async () => {
  const original = fetchMock.getMockImplementation()!
  let active = 'openai'
  fetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
    if (url.endsWith('/ai/active')) return { ok: true, json: async () => ({ provider: active, enabled: true }) }
    if (url.endsWith('/kimi')) return { ok: true, json: async () => ({ provider: 'Kimi', configured: true, model_id: 'kimi-k2.6' }) }
    if (url.endsWith('/ai/kimi/activate') && options?.method === 'POST') {
      active = 'kimi'
      return { ok: true, json: async () => ({ provider: active }) }
    }
    return original(url, options)
  })
  const view = render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  await screen.findByLabelText('API-ключ OpenAI')
  fireEvent.change(screen.getByLabelText('Провайдер AI'), { target: { value: 'kimi' } })
  await screen.findByText('Выбран Kimi. Настройка сохранена для каталога и мини-приложения.')
  expect(active).toBe('kimi')
  view.unmount()
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Модель Kimi' })).toHaveValue('kimi-k2.6'))
  expect(screen.getByLabelText('Провайдер AI')).toHaveValue('kimi')
})

it('does not activate a provider without a saved key', async () => {
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  await screen.findByLabelText('API-ключ OpenAI')
  fireEvent.change(screen.getByLabelText('Провайдер AI'), { target: { value: 'kimi' } })
  await screen.findByText(/Пока действует прежнее подключение/)
  expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/activate'))).toBe(false)
})

it('keeps the active provider and permits retry when activation fails', async () => {
  const original = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
    if (url.endsWith('/kimi')) return { ok: true, json: async () => ({ provider: 'Kimi', configured: true, model_id: 'kimi-k2.6' }) }
    if (url.endsWith('/activate')) return { ok: false, json: async () => ({ detail: 'Не удалось сохранить выбор' }) }
    return original(url, options)
  })
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  await screen.findByLabelText('API-ключ OpenAI')
  fireEvent.change(screen.getByLabelText('Провайдер AI'), { target: { value: 'kimi' } })
  await screen.findByText('Не удалось сохранить выбор')
  expect(screen.getByText(/Для всех функций используется: OpenAI/)).toBeInTheDocument()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Использовать Kimi' })).toBeEnabled())
})

it('lets the chief admin turn AI off and back on without deleting a key', async () => {
  configured = true
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  const mode = await screen.findByLabelText('Режим AI')
  fireEvent.change(mode, { target: { value: 'off' } })
  expect(await screen.findByText('AI выключен для каталога и мини-приложения.')).toBeInTheDocument()
  expect(screen.getByText('AI выключен')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Удалить ключ' })).toBeEnabled()
  fireEvent.change(mode, { target: { value: 'on' } })
  expect(await screen.findByText('AI включён.')).toBeInTheDocument()
  const calls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/ai/mode'))
  expect(calls.map(([, options]) => JSON.parse(String(options?.body)))).toEqual([{ enabled: false }, { enabled: true }])
})

it('saves an OpenRouter model for all AI functions', async () => {
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  await screen.findByLabelText('API-ключ OpenAI')
  fireEvent.change(screen.getByLabelText('Провайдер AI'), { target: { value: 'openrouter' } })
  const field = await screen.findByLabelText('API-ключ OpenRouter')
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Модель OpenRouter' })).toHaveValue('moonshotai/kimi-k2.5'))
  fireEvent.change(field, { target: { value: 'sk-or-test-0123456789012345' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить ключ' }))
  await screen.findByText('Ключ сохранён в зашифрованном виде.')
  const call = fetchMock.mock.calls.find(([url, options]) => String(url).endsWith('/openrouter') && options?.method === 'PUT')!
  expect(JSON.parse(String(call[1].body))).toEqual({ api_key: 'sk-or-test-0123456789012345', model_id: 'moonshotai/kimi-k2.5' })
  expect(field).toHaveValue('')
})

it('lets the company administrator create a manager', async () => {
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Добавить менеджера' }))
  expect(screen.getByRole('dialog', { name: 'Новый менеджер' })).toBeVisible()
  expect(screen.getAllByText('Администратор компании').length).toBeGreaterThan(0)
  fireEvent.change(screen.getByLabelText('Логин профиля'), { target: { value: 'sales-manager' } })
  fireEvent.change(screen.getByLabelText('Пароль профиля'), { target: { value: 'temporary-password-123' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить профиль' }))
  expect(await screen.findByText('Менеджер · Смена пароля при входе')).toBeInTheDocument()
  const call = fetchMock.mock.calls.find(([url, options]) => String(url).endsWith('/users') && options?.method === 'POST')!
  expect(JSON.parse(String(call[1]?.body))).toEqual({ username: 'sales-manager', password: 'temporary-password-123' })
})

it('opens the selected manager in a modal and displays save errors there', async () => {
  profiles.push({ id: 2, username: 'old-manager', role: 'manager', must_change_password: false })
  const original = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
    if (!url.endsWith('/users/2') || options?.method !== 'PATCH') return original(url, options)
    const { username } = JSON.parse(String(options.body))
    if (username === 'taken-login') return { ok: false, json: async () => ({ detail: 'Такой логин уже занят' }) }
    profiles[1] = { ...profiles[1], username }
    return { ok: true, json: async () => profiles[1] }
  })
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Изменить' }))
  const dialog = screen.getByRole('dialog', { name: 'Изменить профиль' })
  const fields = within(dialog)
  const login = fields.getByLabelText('Логин профиля')
  expect(login).toHaveValue('old-manager')
  expect(fields.getByLabelText('Пароль профиля')).not.toBeRequired()
  fireEvent.change(login, { target: { value: 'taken-login' } })
  fireEvent.click(fields.getByRole('button', { name: 'Сохранить профиль' }))
  expect(await fields.findByRole('alert')).toHaveTextContent('Такой логин уже занят')
  fireEvent.change(login, { target: { value: 'new-manager' } })
  fireEvent.click(fields.getByRole('button', { name: 'Сохранить профиль' }))
  expect(await screen.findByText('new-manager')).toBeInTheDocument()
  await waitFor(() => expect(dialog).not.toHaveAttribute('open'))
  const changes = fetchMock.mock.calls.filter(([url, options]) => String(url).endsWith('/users/2') && options?.method === 'PATCH')
  expect(JSON.parse(String(changes.at(-1)?.[1].body))).toEqual({ username: 'new-manager', password: null })
})

it('opens the own password form from the company administrator row and disables self-deletion', async () => {
  profiles[0].username = 'over_admin'
  const openPasswordChange = vi.fn()
  render(<MemoryRouter initialEntries={['/settings']}><Routes>
    <Route element={<Outlet context={{ username: 'over_admin', openPasswordChange }} />}>
      <Route path="/settings" element={<SettingsPage />} />
    </Route>
  </Routes></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Изменить' }))
  expect(openPasswordChange).toHaveBeenCalledOnce()
  expect(screen.getByRole('button', { name: 'Удалить' })).toBeDisabled()
})

it('lets the platform administrator reset and confirm deletion of a company administrator', async () => {
  organizationRole = 'platform_admin'
  profiles[0].username = 'over_admin'
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Изменить' }))
  const editor = within(screen.getByRole('dialog', { name: 'Изменить профиль' }))
  expect(editor.getByLabelText('Логин профиля')).toHaveValue('over_admin')
  fireEvent.change(editor.getByLabelText('Пароль профиля'), { target: { value: 'temporary-password-123' } })
  fireEvent.click(editor.getByRole('button', { name: 'Сохранить профиль' }))
  await screen.findByText('Профиль изменён.')
  const edit = fetchMock.mock.calls.find(([url, options]) => String(url).endsWith('/users/1') && options?.method === 'PATCH')!
  expect(JSON.parse(String(edit[1].body))).toEqual({ username: 'over_admin', password: 'temporary-password-123' })

  fireEvent.click(screen.getByRole('button', { name: 'Удалить' }))
  const confirmation = within(screen.getByRole('dialog', { name: 'Удалить профиль' }))
  expect(confirmation.getByText(/Удалить учётную запись over_admin/)).toBeInTheDocument()
  expect(fetchMock.mock.calls.some(([url, options]) => String(url).endsWith('/users/1') && options?.method === 'DELETE')).toBe(false)
  fireEvent.click(confirmation.getByRole('button', { name: 'Подтвердить удаление' }))
  await screen.findByText('Профиль удалён.')
  expect(fetchMock.mock.calls.some(([url, options]) => String(url).endsWith('/users/1') && options?.method === 'DELETE')).toBe(true)
})

afterEach(() => { cleanup(); vi.unstubAllGlobals(); fetchMock.mockReset() })

it('selects Luna from a visible dropdown and saves without entering the existing key', async () => {
  configured = true
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  const model = await screen.findByRole('combobox', { name: 'Модель OpenAI' })
  expect(screen.getByRole('option', { name: 'GPT-6 Luna (Луна 6)' })).toBeInTheDocument()
  fireEvent.change(model, { target: { value: 'gpt-6-luna' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить модель' }))
  expect(await screen.findByText('Модель gpt-6-luna сохранена.')).toBeInTheDocument()
  const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/ai/openai/model'))!
  expect(call[1].method).toBe('PATCH')
  expect(JSON.parse(call[1].body)).toEqual({ model_id: 'gpt-6-luna' })
  expect(screen.getByLabelText('API-ключ OpenAI')).toHaveValue('')
})

it('allows a custom model ID without losing the preset choices', async () => {
  configured = true
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  const model = await screen.findByRole('combobox', { name: 'Модель OpenAI' })
  fireEvent.change(model, { target: { value: '__custom__' } })
  fireEvent.change(screen.getByLabelText('ID модели OpenAI'), { target: { value: 'custom-model' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить модель' }))
  expect(await screen.findByText('Модель custom-model сохранена.')).toBeInTheDocument()
  fireEvent.change(model, { target: { value: 'gpt-6-luna' } })
  expect(screen.queryByLabelText('ID модели OpenAI')).not.toBeInTheDocument()
})

it('saves the key through the settings page and clears the input', async () => {
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  const field = await screen.findByLabelText('API-ключ OpenAI') as HTMLInputElement
  expect(field).toHaveValue('')
  fireEvent.change(field, { target: { value: 'sk-test-0123456789abcdef' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить ключ' }))
  expect(await screen.findByText('Ключ сохранён в зашифрованном виде.')).toBeInTheDocument()
  expect(field).toHaveValue('')
  const call = fetchMock.mock.calls.find(([, options]) => options?.method === 'PUT')
  expect(JSON.parse(call?.[1].body)).toEqual({ api_key: 'sk-test-0123456789abcdef', model_id: 'gpt-5.5' })
  expect(call?.[1].headers['X-CSRF-Token']).toBe('settings-test')
})

it('tests and deletes a previously configured provider key', async () => {
  configured = true
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  const ai = within(await screen.findByRole('region', { name: 'AI для мини приложения' }))
  fireEvent.click(await ai.findByRole('button', { name: 'Проверить подключение' }))
  expect(await screen.findByText('Подключение работает. Модель gpt-5.5 доступна.')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Удалить ключ' }))
  expect(await screen.findByText('Ключ удалён.')).toBeInTheDocument()
  expect(screen.getByText('Ключ не добавлен')).toBeInTheDocument()
})

it('keeps color controls unavailable until a logo is uploaded', async () => {
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  await screen.findByRole('button', { name: 'Добавить менеджера' })
  expect(screen.getByLabelText('HEX-код основного цвета организации')).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Сохранить цвет' })).toBeDisabled()
  expect(screen.queryByRole('button', { name: /Выбрать цвет/ })).not.toBeInTheDocument()
})

it('shows only the logo palette and clears it after removing the logo', async () => {
  const original = fetchMock.getMockImplementation()!
  let logo = true
  fetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
    if (url.endsWith('/organization/logo') && options?.method === 'DELETE') { logo = false; return { ok:true, json:async()=>({logo_url:null}) } }
    if (url.endsWith('/organization')) return {ok:true,json:async()=>({id:1,name:'Organization',role:'chief_admin',primary_color:'#ff6020',logo_url:logo?'/logo?v=1':null,logo_palette:logo?['#FF6020','#00A050']:[]})}
    return original(url,options)
  })
  render(<MemoryRouter><SettingsPage /></MemoryRouter>)
  const green = await screen.findByRole('button', {name:'Выбрать цвет #00A050'})
  expect(screen.getAllByRole('button', {name:/Выбрать цвет/})).toHaveLength(2)
  fireEvent.click(green)
  expect(screen.getByLabelText('HEX-код основного цвета организации')).toHaveValue('#00A050')
  expect(screen.getByRole('button', {name:'Сохранить цвет'})).toBeEnabled()
  fireEvent.click(screen.getByRole('button', {name:'Удалить логотип'}))
  await screen.findByText('Логотип удалён.')
  expect(screen.queryByRole('button', {name:/Выбрать цвет/})).not.toBeInTheDocument()
  expect(screen.getByLabelText('HEX-код основного цвета организации')).toBeDisabled()
})
