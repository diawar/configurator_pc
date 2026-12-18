import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AdminLayout, LoginPage } from './pages'
import './style.css'
import { SourcesPage } from './sources'
import { CatalogPage, CatalogProductPage } from './catalog'
import { PerformanceModelsPage } from './performance-models'
import { PropertyRulesPage } from './properties'
import { PropertiesIndexPage } from './properties-index'
import { PropertyValuesPage } from './property-values'
import { SettingsPage } from './settings'
import { OrdersPage } from './orders'
import { LogsPage } from './logs'
import { OrganizationsPage } from './organizations'
import { PlatformUsersPage } from './platform-users'
import { OnboardingPage } from './onboarding'
import './mini-theme.css'
import './icons.css'
import './admin-responsive.css'
import './organization-theme.css'

const SalesAnalytics = React.lazy(async () => ({ default: (await import('./sales-analytics')).SalesAnalytics }))
const SelectionAnalytics = React.lazy(async () => ({ default: (await import('./selection-analytics')).SelectionAnalytics }))
const TelegramPostsPage = React.lazy(async () => ({ default: (await import('./telegram-posts')).TelegramPostsPage }))

function App() {
  return <BrowserRouter><Routes>
    <Route path="/" element={<Navigate to="/admin/login" replace />} />
    <Route path="/admin/login" element={<LoginPage />} />
    <Route path="/admin" element={<AdminLayout />}>
      <Route index element={<Navigate to="catalog" replace />} />
      <Route path="catalog" element={<CatalogPage />} />
      <Route path="performance-models" element={<PerformanceModelsPage />} />
      <Route path="catalog/:productId" element={<CatalogProductPage />} />
      <Route path="properties" element={<PropertyValuesPage />} />
      <Route path="properties/categories" element={<PropertiesIndexPage />} />
      <Route path="categories/:categoryId/properties" element={<PropertyRulesPage />} />
      <Route path="sources" element={<SourcesPage />} />
      <Route path="orders" element={<OrdersPage />} />
      <Route path="analytics" element={<React.Suspense fallback={<p>Загрузка…</p>}><SalesAnalytics /></React.Suspense>} />
      <Route path="selection-analytics" element={<React.Suspense fallback={<p>Загрузка…</p>}><SelectionAnalytics /></React.Suspense>} />
      <Route path="telegram-posts" element={<React.Suspense fallback={<p role="status">Загрузка публикаций…</p>}><TelegramPostsPage /></React.Suspense>} />
      <Route path="logs" element={<LogsPage />} />
      <Route path="settings" element={<SettingsPage />} />
      <Route path="organizations" element={<OrganizationsPage />} />
      <Route path="platform-users" element={<PlatformUsersPage />} />
      <Route path="setup" element={<OnboardingPage />} />
    </Route>
    <Route path="*" element={<Navigate to="/admin/login" replace />} />
  </Routes></BrowserRouter>
}

ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)
