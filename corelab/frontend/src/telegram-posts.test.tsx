import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderPostCover } from './telegram-post-cover'
import { coverDetails, measuredFps, TelegramPostsPage } from './telegram-posts'

vi.mock('./telegram-post-cover', async importOriginal => ({
  ...await importOriginal<typeof import('./telegram-post-cover')>(),
  renderPostCover: vi.fn().mockResolvedValue('data:image/png;base64,AA=='),
}))

const calculation = {
  id: 8, city: 'Павлодар', cities: ['Павлодар', 'Алматы'], checked_at: '2026-12-07T09:00:00Z',
  available: true, loan_price: '430900', purpose: 'gaming',
  parts: [
    { name: 'Процессор AMD Ryzen 5 5600', sku: '1', quantity: 1 },
    { name: 'Видеокарта GeForce RTX 5060 Ti', sku: '2', quantity: 1 },
    { name: 'Вентилятор корпуса 120 мм', sku: '3', quantity: 2 },
  ],
}

function openEditor() {
  const context = { organization: { id: 1, name: 'OVER' }, username: 'test' }
  return render(<MemoryRouter initialEntries={['/admin/telegram-posts']}><Routes>
    <Route path="/admin" element={<Outlet context={context} />}>
      <Route path="telegram-posts" element={<TelegramPostsPage />} />
    </Route>
  </Routes></MemoryRouter>)
}

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })

it('matches the exact GPU model and memory and never estimates a missing game test',()=>{
 const calc={...calculation,purpose:'gaming' as const}
 const sample=(name:string)=>measuredFps({...calc,parts:[{name:'Видеокарта '+name,quantity:1,sku:'3'}]})
 expect(sample('Gigabyte Radeon RX 9070 GRE Gaming OC 12GB')?.fps).toBe('469,1')
 expect(sample('GeForce RTX 5060 Ti 8GB')?.fps).toBe('374,3')
 expect(sample('RTX 5060 Ti 16GB')?.fps).toBe('376,4')
 expect(sample('RTX 5060 Ti')).toBeUndefined()
 expect(sample('RTX 5060 Ti 12GB')).toBeUndefined()
 expect(sample('RTX 3060 8GB')).toBeUndefined()
})
it('counts memory kits once and includes drive capacity, power and VRAM', () => {
  const part = (name: string, quantity = 1) => ({ name, quantity, sku: '1' })
  const result = coverDetails([part('Оперативная память DDR4 3200/16Gb', 2),
    part('SSD M.2 NVMe 1TB'), part('Блок питания Formula V FV-750WD 750W'),
    part('Видеокарта Gigabyte Radeon RX 9070 GRE 12GB')])
  expect(result.vram).toBe('12')
  expect(result.rows.map(r => r.value)).toEqual(['32 ГБ DDR4', '1 ТБ NVMe', '750 Вт'])
  expect(coverDetails([part('Оперативная память DDR5 32GB (2x16GB)')]).rows[0].value).toBe('32 ГБ DDR5')
  expect(coverDetails([part('Оперативная память DDR5 2x16GB')]).rows[0].value).toBe('32 ГБ DDR5')
})

describe('Telegram post editor', () => {
  it('only shows the selected reference test on the cover while its data still matches', async () => {
    const gpu = { name: 'Видеокарта GeForce RTX 5060 Ti 8GB', sku: '2', quantity: 1 }
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
      ok: true, json: async () => url.endsWith('/calculations') ? { items: [] }
        : { ...calculation, parts: [calculation.parts[0], gpu] },
    })))
    openEditor()
    fireEvent.change(screen.getByLabelText('Номер расчёта'), { target: { value: '8' } })
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить' }))
    const toggle = await screen.findByLabelText(/На обложку — тест видеокарты/)
    expect(toggle).not.toBeChecked()
    fireEvent.click(toggle)
    expect(renderPostCover).toHaveBeenLastCalledWith(expect.objectContaining({
      benchmark: expect.objectContaining({ fps: '374,3', resolution: '1080p', cpu: 'Ryzen 7 9800X3D' }),
    }))
    fireEvent.change(screen.getByLabelText('Средний FPS'), { target: { value: '120' } })
    expect(renderPostCover).toHaveBeenLastCalledWith(expect.objectContaining({ benchmark: undefined }))
  })

  it('generates a draft from a calculation and refreshes city price when reopening it', async () => {
    const request = vi.fn(async (url: string) => ({
      ok: true,
      json: async () => url.includes('/integration?') ? { status: 'not_configured', channel: '@over_shop_kz' }
        : url.endsWith('/calculations')
        ? { items: [{ id: 8, city: 'Павлодар', created_at: calculation.checked_at }] }
        : url.includes('?city=') ? { ...calculation, city: 'Алматы', loan_price: '420000' } : calculation,
    }))
    vi.stubGlobal('fetch', request)
    const editor = openEditor()
    const recent = await screen.findByLabelText('Последние расчёты')
    fireEvent.change(recent, { target: { value: '8' } })
    expect(await screen.findByLabelText('Заголовок')).toHaveValue('Игровой ПК')
    const preview = screen.getByRole('complementary', { name: 'Предпросмотр' })
    await waitFor(() => expect(preview).toHaveTextContent(/Цена в рассрочку.*430\s900\s₸/))
    expect(preview).toHaveTextContent('Вентилятор корпуса 120 мм × 2')
    expect(within(preview).getByRole('link', { name: 'Скачать обложку' })).toHaveAttribute('download', 'over-pc-8.png')
    expect(within(preview).getByRole('button', { name: 'Опубликовать в ТГ' })).toBeDisabled()

    const picker = screen.getByLabelText('Шаблон обложки')
    expect(picker).toHaveValue('auto')
    for(const layout of ['studio','arena','specs']){
      fireEvent.change(picker,{target:{value:layout}})
      expect(renderPostCover).toHaveBeenLastCalledWith(expect.objectContaining({layout,theme:'warm'}))
    }
    fireEvent.change(screen.getByLabelText('Заголовок'), { target: { value: 'ПК для Full HD' } })
    fireEvent.change(screen.getByLabelText('Город'), { target: { value: 'Алматы' } })
    await waitFor(() => expect(preview).toHaveTextContent(/в г\. Алматы.*420\s000/))
    expect(renderPostCover).toHaveBeenLastCalledWith(expect.objectContaining({
      city: 'Алматы', price: expect.stringMatching(/420\s000\s₸/), title: 'ПК для Full HD',
      hardware: ['Ryzen 5 5600', 'GeForce RTX 5060 Ti'], benchmark: undefined,
    }))
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }))
    expect(screen.getByText('Черновик сохранён в этом браузере.')).toBeInTheDocument()
    editor.unmount()
    openEditor()
    expect(await screen.findByLabelText('Заголовок')).toHaveValue('ПК для Full HD')
    expect(screen.getByLabelText('Шаблон обложки')).toHaveValue('specs')
    expect(request.mock.calls.filter(([url]) => url.includes('calculations/8')).at(-1)?.[0]).toContain(encodeURIComponent('Алматы'))
  })

  it('adds FPS to the post only after recording settings and source', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
      ok: true, json: async () => url.endsWith('/calculations') ? { items: [] } : calculation,
    })))
    openEditor()
    fireEvent.change(screen.getByLabelText('Номер расчёта'), { target: { value: '8' } })
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить замер' }))
    fireEvent.change(screen.getByLabelText('Игра'), { target: { value: 'CS2' } })
    fireEvent.change(screen.getByLabelText('Средний FPS'), { target: { value: '120' } })
    const preview = screen.getByRole('complementary', { name: 'Предпросмотр' })
    expect(preview).not.toHaveTextContent('120 FPS')
    fireEvent.change(screen.getByLabelText('Разрешение и настройки'), { target: { value: 'Full HD · высокие' } })
    fireEvent.change(screen.getByLabelText('Источник'), { target: { value: 'Замер OVER' } })
    expect(preview).toHaveTextContent('CS2 — 120 FPS · Full HD · высокие · Замер OVER')
  })

  it('schedules only after confirmation and uses Kazakhstan time without publishing now', async () => {
    const request=vi.fn(async(url:string)=>({ok:true,json:async()=>
      url.includes('/integration?')?{status:'ready',channel:'@over_shop_kz'}:
      url.endsWith('/calculations')||url.endsWith('/schedule')?{items:[]}:calculation}))
    vi.stubGlobal('fetch',request)
    openEditor()
    fireEvent.change(screen.getByLabelText('Номер расчёта'), {target:{value:'8'}})
    fireEvent.click(screen.getByRole('button',{name:'Загрузить'}))
    const scheduled=new Date(Date.now()+86400000).toISOString().slice(0,10)+'T12:30'
    fireEvent.change(screen.getByLabelText(/Отправить позже/),{target:{value:scheduled}})
    const button=screen.getByRole('button',{name:'Запланировать'})
    await waitFor(()=>expect(button).toBeEnabled())
    fireEvent.click(button)
    expect(request.mock.calls.some(([url])=>url.includes('schedule?'))).toBe(false)
    fireEvent.click(screen.getByText('Да, запланировать'))
    expect(await screen.findByText(/Пост запланирован/)).toBeVisible()
    expect(request.mock.calls.some(([url])=>url.endsWith('schedule?due_at='+Date.parse(scheduled+':00+05:00')/1000))).toBe(true)
    expect(request.mock.calls.some(([url])=>url.endsWith('/publish'))).toBe(false)
  })

  it('sends the post only after a separate confirmation and shows its channel link', async () => {
    const request = vi.fn(async (url: string, _options: RequestInit) => ({
      ok: true,
      json: async () => {
        if (url.includes('/integration?')) return { status: 'ready', channel: '@over_shop_kz' }
        if (url.endsWith('/calculations')) return { items: [] }
        if (url.endsWith('/publish')) return { message_id: 17, url: 'https://t.me/over_shop_kz/17' }
        return { ...calculation, slide: 'AA==', slide_hash: 'a'.repeat(64) }
      },
    }))
    vi.stubGlobal('fetch', request)
    openEditor()
    fireEvent.change(screen.getByLabelText('Номер расчёта'), { target: { value: '8' } })
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить' }))
    const publish = screen.getByRole('button', { name: 'Опубликовать в ТГ' })
    await waitFor(() => expect(publish).toBeEnabled())
    expect(screen.getByAltText('Преимущества сборки')).toBeVisible()
    expect(screen.getByRole('link', {name: 'Подобрать ПК'})).toHaveAttribute('href', 'https://t.me/over_pc_configurator_bot?startapp')
    fireEvent.click(publish)
    expect(screen.getByText('Отправить пост в публичный канал @over_shop_kz?')).toBeInTheDocument()
    expect(request.mock.calls.some(([url]) => url.endsWith('/publish'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Да, опубликовать' }))
    const link = await screen.findByRole('link', { name: 'Открыть пост в Telegram' })
    expect(link).toHaveAttribute('href', 'https://t.me/over_shop_kz/17')
    const sent = request.mock.calls.filter(([url]) => url.endsWith('/publish'))
    expect(sent).toHaveLength(1)
    expect(JSON.parse(String(sent[0][1].body))).toMatchObject({
      order_id: 8, city: 'Павлодар', loan_price: '430900', photo: 'AA==',
      slide_hash: 'a'.repeat(64), caption: expect.not.stringContaining('https://t.me/over_pc_configurator_bot'),
    })
  })
})
