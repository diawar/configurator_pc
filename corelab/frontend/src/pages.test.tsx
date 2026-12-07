import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AdminLayout, LoginPage } from './pages'

describe('admin routing smoke', () => {
  it('shows login screen', () => {
    render(<MemoryRouter initialEntries={['/admin/login']}><LoginPage /></MemoryRouter>)
    expect(document.title).toBe('Вход — Over AI Конфигуратор ПК')
    expect(screen.getByRole('heading', { name: 'Вход' })).toBeInTheDocument()
    expect(screen.getByText('Over AI Конфигуратор ПК')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Войти' })).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Логин')).toBeInTheDocument()
    expect(screen.getByLabelText('Пароль')).toBeInTheDocument()
  })

  it('completes enrollment and shows recovery codes without putting them in browser storage', async () => {
    sessionStorage.clear()
    const code = '0123456789ABCDEF01234567'
    const request = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 202, json: async () => ({ mfa: 'setup', secret: 'BASE32KEY', enrollment: 'test-challenge' }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ role: 'chief_admin', username: 'test', recovery_codes: [code] }) })
    vi.stubGlobal('fetch', request)
    try {
      render(<MemoryRouter initialEntries={['/admin/login']}><Routes>
        <Route path="/admin/login" element={<LoginPage />} />
        <Route path="/admin/catalog" element={<h1>Каталог</h1>} />
      </Routes></MemoryRouter>)
      fireEvent.change(screen.getByLabelText('Логин'), { target: { value: 'test' } })
      fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'test-password' } })
      fireEvent.click(screen.getByRole('button', { name: 'Войти' }))
      expect(await screen.findByText('BASE32KEY')).toBeInTheDocument()
      fireEvent.change(screen.getByLabelText('Код из приложения'), { target: { value: '123456' } })
      fireEvent.click(screen.getByRole('button', { name: 'Войти' }))
      expect(await screen.findByText(code)).toBeInTheDocument()
      expect(JSON.parse(request.mock.calls[1][1].body)).toMatchObject({ mfa_code: '123456', mfa_enrollment: 'test-challenge' })
      fireEvent.click(screen.getByRole('button', { name: 'Продолжить вход' }))
      expect(await screen.findByRole('heading', { name: 'Каталог' })).toBeInTheDocument()
      const session = sessionStorage.getItem('corelab_session')
      expect(session).toContain('chief_admin')
      expect(session).not.toContain(code)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('redirects unauthenticated admin routes to login', async () => {
    sessionStorage.clear()
    render(<MemoryRouter initialEntries={['/admin/catalog']}><Routes><Route path="/admin/login" element={<LoginPage />} /><Route path="/admin" element={<AdminLayout />}><Route path="catalog" element={<h1>Каталог</h1>} /></Route></Routes></MemoryRouter>)
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument()
  })
})
