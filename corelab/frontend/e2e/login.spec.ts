import { test, expect } from '@playwright/test'

test('the public home and obsolete registration URL lead to OVER login', async ({ page }) => {
  for (const path of ['/', '/register']) {
    await page.goto(path)
    await expect(page).toHaveURL(/\/admin\/login$/)
    await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible()
    await expect(page.getByText('OVER', { exact: true })).toBeVisible()
    await expect(page.getByRole('link')).toHaveCount(0)
  }
})

test('login shows an invalid password and lets the user retry', async ({ page }) => {
  await page.route('**/api/v1/admin/auth/login', route => route.fulfill({ status: 401 }))
  await page.goto('/admin/login')
  const password = page.getByLabel('Пароль', { exact: true })
  await page.getByLabel('Логин', { exact: true }).fill('over')
  await password.fill('invalid-password')
  await page.getByRole('button', { name: 'Показать пароль' }).click()
  await expect(password).toHaveAttribute('type', 'text')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('Неверный логин или пароль')
  await expect(page.getByRole('button', { name: 'Войти', exact: true })).toBeEnabled()
})
