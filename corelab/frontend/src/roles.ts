export type UserRole = 'manager' | 'chief_admin' | 'platform_admin'
export type CatalogAccess = { catalogReadOnly: boolean; catalogToolsVisible?: boolean }
export const canManageOrganization = (role?: string) => role === 'chief_admin' || role === 'platform_admin'
export const canEditCatalog = (role?: string) => role === 'platform_admin'
export const roleLabel = (role?: string) => role === 'platform_admin' ? 'Главный администратор' : role === 'chief_admin' ? 'Администратор компании' : role === 'manager' ? 'Менеджер' : 'Роль не назначена'
