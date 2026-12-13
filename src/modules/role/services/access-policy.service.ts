import {
  ConflictException,
  ForbiddenException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { ActorScope, FORBIDDEN_MESSAGE } from '../../../shared/auth/actor-scope';
import { TenantService } from '../../tenant/services/tenant.service';
import { PermissionEntity } from '../entities/permission.entity';
import { PermissionRepository } from '../repositories/permission.repository';
import { RoleRepository } from '../repositories/role.repository';
import { UserRoleRepository } from '../repositories/user-role.repository';

export const ACCESS_MANAGER_REQUIRED =
  'Tenant harus memiliki minimal satu pengguna aktif yang dapat mengelola akses';

/** Rules shared by role and user-access changes (Dynamic RBAC BR-RL-03, BR-RL-06..08). */
@Injectable()
export class AccessPolicyService {
  constructor(
    private readonly tenantService: TenantService,
    private readonly userRoleRepository: UserRoleRepository,
    private readonly permissionRepository: PermissionRepository,
    private readonly roleRepository: RoleRepository,
  ) {}

  /** Serialises access changes of one tenant (BR-RL-06), inside the caller's transaction. */
  lockTenant(tenantId: string, manager: EntityManager): Promise<void> {
    return this.tenantService.lockByIds([tenantId], manager);
  }

  /** BR-RL-06: call after the change, inside the same locked transaction (409 rolls it back). */
  async assertAccessManagerRemains(tenantId: string, manager: EntityManager): Promise<void> {
    if ((await this.userRoleRepository.countAccessManagers(tenantId, manager)) === 0) {
      throw new ConflictException(ACCESS_MANAGER_REQUIRED);
    }
  }

  /**
   * BR-RL-08 (Q-05 option a): a role may only be granted or extended by an actor who holds
   * every `identity.*` permission in it. Operational permissions are free; platform exempt.
   */
  assertCanGrant(actor: ActorScope, permissionCodes: string[]): void {
    if (actor.isPlatform) return;
    const missing = permissionCodes.filter(
      (code) => code.startsWith('identity.') && !actor.permissions.includes(code),
    );
    if (missing.length > 0) {
      throw new ForbiddenException(FORBIDDEN_MESSAGE);
    }
  }

  /**
   * Managing another user (access, status, unlock): platform targets are platform-only, and the
   * actor must hold every `identity.*` permission of the target's role (BR-RL-08 applied to
   * the target, replacing the old OWNER/ADMIN hierarchy).
   */
  async assertCanManageUser(
    actor: ActorScope,
    targetId: string,
    tenantId: string | null,
  ): Promise<void> {
    if (actor.isPlatform) return;
    if (await this.userRoleRepository.holdsPlatformRole(targetId)) {
      throw new ForbiddenException(FORBIDDEN_MESSAGE);
    }
    if (!tenantId) return;
    const current = await this.userRoleRepository.findLiveTenantAssignment(targetId, tenantId);
    if (current) {
      const permissions = await this.roleRepository.findPermissionsOfRole(current.roleId);
      this.assertCanGrant(
        actor,
        permissions.map((p) => p.code),
      );
    }
  }

  /** BR-RL-07: nobody changes the permissions/status of the role they hold themselves. */
  async assertNotOwnRole(actor: ActorScope, roleId: string, tenantId: string): Promise<void> {
    const own = await this.userRoleRepository.findLiveTenantAssignment(actor.userId, tenantId);
    if (own?.roleId === roleId) {
      throw new ForbiddenException('Anda tidak dapat mengubah role yang sedang Anda pegang');
    }
  }

  /** BR-RL-03 / BR-TPL-01: only known, active, non-platform permissions (else 422). */
  async grantablePermissions(ids: string[], manager?: EntityManager): Promise<PermissionEntity[]> {
    const found = await this.permissionRepository.findByIds(ids, manager);
    const usable = found.filter((permission) => permission.isActive && !permission.isPlatform);
    if (usable.length !== ids.length) {
      throw new UnprocessableEntityException(
        'Permission tidak dikenal, nonaktif, atau khusus platform',
      );
    }
    return usable;
  }
}
