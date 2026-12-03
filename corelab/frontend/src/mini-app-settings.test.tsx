import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MiniAppSettings } from './mini-app-settings'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('saves the HTTPS origin and new token without putting it back into the input', async () => {
  const put = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async (url: string, request?: RequestInit) => {
    let body: unknown = {enabled:true}
    if (url.endsWith('/settings/organization')) body = {id:1,role:'chief_admin'}
    if (url.endsWith('/mini-app/integration')) {
      if (request?.method === 'PUT') {
        put(JSON.parse(String(request.body)))
        body = {bot_username:'over_pc_configurator_bot',token_configured:true,public_url:'https://app.example.kz/mini-app/'}
      } else body = {bot_username:'over_pc_configurator_bot',token_configured:true,public_url:null}
    }
    return {ok:true,json:async()=>body}
  }))
  render(<MiniAppSettings />)
  const address = await screen.findByLabelText('HTTPS-адрес Mini App')
  const token = screen.getByLabelText('Новый токен бота')
  const save = screen.getByRole('button', { name: 'Сохранить подключение' })
  await waitFor(() => expect(save).toBeEnabled())
  expect(token).toHaveAttribute('type','password')
  fireEvent.change(address,{target:{value:'https://app.example.kz'}})
  fireEvent.change(token,{target:{value:'123456:token-for-form-regression'}})
  fireEvent.click(save)
  expect(await screen.findByText('Настройки сохранены.')).toBeInTheDocument()
  expect(put).toHaveBeenCalledWith({public_url:'https://app.example.kz',token:'123456:token-for-form-regression'})
  expect(token).toHaveValue('')
  expect(screen.getByLabelText('Адрес для меню в BotFather')).toHaveValue(
    'https://app.example.kz/mini-app/?organization_id=1&bot=over_pc_configurator_bot')
})

it('previews the current organization through bearer-authenticated read-only API', async () => {
  document.cookie = 'corelab_csrf=preview-csrf'
  const requests: { url: string; options?: RequestInit }[] = []
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true,
    value: function(this: HTMLDialogElement) { this.open = true } })
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    requests.push({ url, options })
    let data: unknown = {}
    if (url.endsWith('/mini-app/settings')) data = { enabled: false }
    if (url.endsWith('/settings/organization')) data = { role: 'chief_admin' }
    if (url.endsWith('/mini-app/preview')) data = { access_token: 'preview-only', organization: { id: 1, short_name: 'Shop One', logo_url: null } }
    if (url.includes('/api/v1/products?')) data = { total: 1, page: 1, page_size: 10, items: [{ id: 9, name: 'Approved processor', price: '1200.00', currency: 'KZT', attributes: [{ code: 'cores', label: 'Ядра', value: 8, unit: null }] }] }
    return { ok: true, json: async () => data }
  }))
  render(<MiniAppSettings />)
  await screen.findByLabelText('Магазин доступен в Mini App')
  fireEvent.click(screen.getByRole('button', { name: 'Товары для Mini App' }))
  expect(await screen.findByText('Approved processor')).toBeInTheDocument()
  expect(screen.getByText('Shop One')).toBeInTheDocument()
  const productRequest = requests.find(r => r.url.includes('/api/v1/products?'))!
  expect(productRequest.options?.headers).toEqual({ Authorization: 'Bearer preview-only' })
  expect(productRequest.options?.credentials).toBe('omit')
  const previewRequest = requests.find(r => r.url.endsWith('/mini-app/preview'))!
  expect(previewRequest.options?.method).toBe('POST')
  expect(previewRequest.options?.headers).toMatchObject({ 'X-CSRF-Token': 'preview-csrf' })
})
