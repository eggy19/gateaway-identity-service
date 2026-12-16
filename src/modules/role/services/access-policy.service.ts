import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { ActorScope, FORBIDDEN_MESSAGE } from '../../../shared/auth/actor-scope';
import { TenantService } from '../../tenant/services/tenant.service';
import { TenantUserEntity } from '../../user/entities/tenant-user.entity';
import { BranchAccessType } from '../../user/enums/branch-access-type.enum';
import { TenantUserRepository } from '../../user/repositories/tenant-user.repository';
import { PermissionEntity } from '../entities/permission.entity';
import { PermissionRepository } from '../repositories/permission.repository';
import { RoleRepository } from '../repositories/role.repository';
import { UserRoleRepository } from '../repositories/user-role.repository';
import { ActiveContextService } from './active-context.service';

export const ACCESS_MANAGER_REQUIRED =
  'Tenant harus memiliki minimal satu pengguna aktif yang dapat mengelola akses';
export const BRANCH_SCOPE_FORBIDDEN = 'Anda hanya dapat mengelola pengguna di cabang akses Anda';

/** Rules shared by role and user-access changes (Dynamic RBAC BR-RL-03, BR-RL-06..08). */
@Injectable()
export class AccessPolicyService {
  constructor(
    private readonly tenantService: TenantService,
    private readonly userRoleRepository: UserRoleRepository,
    private readonly permissionRepository: PermissionRepository,
    private readonly roleRepository: RoleRepository,
    private readonly tenantUserRepository: TenantUserRepository,
    private readonly activeContextService: ActiveContextService,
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
    await this.assertTargetWithinActorBranches(actor, targetId);
    const current = await this.userRoleRepository.findLiveTenantAssignment(targetId, tenantId);
    if (current) {
      const permissions = await this.roleRepository.findPermissionsOfRole(current.roleId);
      this.assertCanGrant(
        actor,
        permissions.filter((p) => p.isActive).map((p) => p.code), // a retired permission grants nothing
      );
    }
  }

  /**
   * BR-BR-09 (PB-01): an ALL actor is unrestricted; a SINGLE/MULTIPLE actor may only manage
   * targets whose every effective branch is one of the actor's, and never an ALL target.
   */
  async assertTargetWithinActorBranches(actor: ActorScope, targetId: string): Promise<void> {
    if (!(await this.isTargetWithinActorBranches(actor, targetId))) {
      throw new ForbiddenException(BRANCH_SCOPE_FORBIDDEN);
    }
  }

  /**
   * BR-BR-10 (PB-02): reading uses the same branch rule as BR-BR-09, plus the actor always sees
   * themselves. Out of range = 404 (not 403) so the account's existence is not leaked.
   */
  async assertCanView(actor: ActorScope, targetId: string): Promise<void> {
    if (targetId === actor.userId) return;
    if (!(await this.isTargetWithinActorBranches(actor, targetId))) {
      throw new NotFoundException(`User ${targetId} not found`);
    }
  }

  /**
   * Ids of the actor's tenant members the actor may see (BR-BR-10), or `null` for the platform
   * (no restriction). Callers pass them to SQL `IN (...)`, so pagination and `total` stay right.
   */
  async findViewableUserIds(actor: ActorScope): Promise<string[] | null> {
    if (actor.isPlatform) return null;
    if (!actor.tenantId) return [];
    const members = await this.tenantUserRepository.findByTenant(actor.tenantId);
    const mine = members.find((member) => member.userId === actor.userId);
    if (mine?.branchAccessType === BranchAccessType.All) return members.map((m) => m.userId);
    if (!mine) return [];
    // shortcut: one effectiveBranches query per member, fine for tens of users; bulk-query when a tenant passes ~500.
    const ownIds = await this.branchIdsOf(mine);
    const visible = await Promise.all(
      members.map(
        async (member) => member.userId === actor.userId || (await this.isWithin(ownIds, member)),
      ),
    );
    return members.filter((_, index) => visible[index]).map((member) => member.userId);
  }

  /** A non-platform actor that is not `ALL_BRANCHES` (BR-BR-10 applies to it). */
  async isBranchLimited(actor: ActorScope): Promise<boolean> {
    if (actor.isPlatform) return false;
    const mine = await this.tenantUserRepository.findByUser(actor.userId);
    return mine?.branchAccessType !== BranchAccessType.All;
  }

  /** Shared by manage (BR-BR-09) and view (BR-BR-10). A target without membership passes. */
  private async isTargetWithinActorBranches(actor: ActorScope, targetId: string): Promise<boolean> {
    if (actor.isPlatform) return true;
    const [mine, theirs] = await Promise.all([
      this.tenantUserRepository.findByUser(actor.userId),
      this.tenantUserRepository.findByUser(targetId),
    ]);
    if (mine?.branchAccessType === BranchAccessType.All || !theirs) return true;
    if (!mine) return false;
    return this.isWithin(await this.branchIdsOf(mine), theirs);
  }

  private async branchIdsOf(membership: TenantUserEntity): Promise<Set<string>> {
    const branches = await this.activeContextService.effectiveBranches(membership);
    return new Set(branches.map((branch) => branch.id));
  }

  /** Every effective branch of the target is the actor's; an ALL target or one without any is not. */
  private async isWithin(ownIds: Set<string>, theirs: TenantUserEntity): Promise<boolean> {
    if (theirs.branchAccessType === BranchAccessType.All) return false;
    const target = await this.activeContextService.effectiveBranches(theirs);
    return target.length > 0 && target.every((branch) => ownIds.has(branch.id));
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
