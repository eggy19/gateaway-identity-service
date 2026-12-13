import type { ActiveContext } from '../../modules/role/services/active-context.service';

/** 403 message of the standard Gateway envelope (spec §8.3). */
export const FORBIDDEN_MESSAGE = 'Anda tidak memiliki izin untuk aksi ini';

/**
 * Who is acting and which tenant they are confined to (BR-D1C-02/03). Built from the single
 * active-context resolver output (BR-D1B-01); never from request input.
 */
export interface ActorScope {
  readonly userId: string;
  /** Tenant of the actor; `null` when the actor has no active tenant membership. */
  readonly tenantId: string | null;
  /** Holds a PLATFORM-scope role (SUPER_ADMIN): not confined to a tenant. */
  readonly isPlatform: boolean;
  /** Effective role codes (tenant role plus platform roles). */
  readonly roles: readonly string[];
  /** Effective permissions (anti-escalation checks, Dynamic RBAC BR-RL-08). */
  readonly permissions: readonly string[];
}

export function buildActorScope(userId: string, active: ActiveContext): ActorScope {
  return {
    userId,
    tenantId: active.context?.tenantId ?? null,
    isPlatform: active.platformRoles.length > 0,
    roles: active.roles,
    permissions: active.permissions,
  };
}

/** True when the actor may see data of `tenantId` (own tenant, or platform). */
export function canAccessTenant(actor: ActorScope, tenantId: string): boolean {
  return actor.isPlatform || (actor.tenantId !== null && actor.tenantId === tenantId);
}
