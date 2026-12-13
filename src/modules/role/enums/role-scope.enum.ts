/**
 * PLATFORM = platform (CISO) roles, no tenant. TEMPLATE = CISO role templates copied to every new
 * tenant. TENANT = roles owned by one tenant (Dynamic RBAC spec BR-TPL-01, BR-RL-01).
 */
export enum RoleScope {
  Platform = 'PLATFORM',
  Template = 'TEMPLATE',
  Tenant = 'TENANT',
}
