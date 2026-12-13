import { Injectable } from '@nestjs/common';
import { BranchEntity } from '../../branch/entities/branch.entity';
import { BranchStatus } from '../../branch/enums/branch-status.enum';
import { BranchService } from '../../branch/services/branch.service';
import { TenantStatus } from '../../tenant/enums/tenant-status.enum';
import { TenantService } from '../../tenant/services/tenant.service';
import { TenantUserEntity } from '../../user/entities/tenant-user.entity';
import { BranchAccessType } from '../../user/enums/branch-access-type.enum';
import { TenantUserStatus } from '../../user/enums/tenant-user-status.enum';
import { TenantUserRepository } from '../../user/repositories/tenant-user.repository';
import { UserBranchRepository } from '../../user/repositories/user-branch.repository';
import { RoleScope } from '../enums/role-scope.enum';
import { SessionContextRepository } from '../repositories/session-context.repository';
import { UserRoleRepository } from '../repositories/user-role.repository';

/** `branch_inactive` = the member has no usable (active) branch left. */
export type ActiveContextStatus = 'active' | 'tenant_inactive' | 'branch_inactive';

export interface BranchRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface ActiveContextInfo {
  readonly tenantId: string;
  readonly tenantName: string;
  readonly tenantCode: string;
  /** Active branch of the session (BR-AB-01); `null` while none is chosen. */
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly branchCode: string | null;
  readonly branchAccessType: BranchAccessType;
  readonly activeBranch: BranchRef | null;
  /** More than one effective branch and none chosen yet (BR-AB-03). */
  readonly needsBranchSelection: boolean;
  readonly status: ActiveContextStatus;
}

/** Old `/auth/me` shape, kept until FE phase 2 (spec §8.1.6). `isPrimary` = active branch. */
export interface UserBranchInfo {
  readonly branchId: string;
  readonly branchName: string;
  readonly isPrimary: boolean;
}

export interface TenantRoleInfo {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

/** Output of the single active-context resolver (BR-D1B-01, Dynamic RBAC BR-RT-01). */
export interface ActiveContext {
  /** `null` when the user has no active tenant membership. */
  readonly context: ActiveContextInfo | null;
  /** All effective role codes, sorted (includes PLATFORM roles). */
  readonly roles: string[];
  /** Subset of `roles` whose scope is PLATFORM (never sent to downstream, BR-D1B-05). */
  readonly platformRoles: string[];
  /** Effective permissions, no duplicates, sorted alphabetically (BR-D1B-04). */
  readonly permissions: string[];
  /** The member's tenant role (one per user, AS-3). */
  readonly role: TenantRoleInfo | null;
  readonly effectiveBranches: BranchRef[];
  readonly branches: UserBranchInfo[];
}

/** Role codes for the Internal JWT: every effective role except PLATFORM roles (BR-D1B-05). */
export function jwtRoles(ctx: ActiveContext): string[] {
  return ctx.roles.filter((role) => !ctx.platformRoles.includes(role));
}

/**
 * Permissions for the Internal JWT of one downstream service. The prefix is the
 * `GATEWAY_ROUTES` key itself (BR-D1B-12), so `identity.*` is never included.
 */
export function jwtPermissions(ctx: ActiveContext, serviceKey: string): string[] {
  const prefix = `${serviceKey}.`;
  return ctx.permissions.filter((permission) => permission.startsWith(prefix));
}

const byCode = (a: BranchEntity, b: BranchEntity): number => a.code.localeCompare(b.code);
const toRef = (branch: BranchEntity): BranchRef => ({
  id: branch.id,
  code: branch.code,
  name: branch.name,
});

/**
 * The one place that decides a user's tenant, effective branches, active branch, roles and
 * permissions. Evaluated on every call, no cache (BR-RT-02). User status is enforced earlier
 * by SessionGuard.
 */
@Injectable()
export class ActiveContextService {
  constructor(
    private readonly tenantUserRepository: TenantUserRepository,
    private readonly userBranchRepository: UserBranchRepository,
    private readonly branchService: BranchService,
    private readonly tenantService: TenantService,
    private readonly userRoleRepository: UserRoleRepository,
    private readonly sessionContextRepository: SessionContextRepository,
  ) {}

  /** `sessionId` is omitted for a session that has no stored choice yet (e.g. right after login). */
  async resolve(userId: string, sessionId?: string): Promise<ActiveContext> {
    const found = await this.tenantUserRepository.findByUser(userId);
    const membership = found?.status === TenantUserStatus.Active ? found : null;
    const effective = membership ? await this.effectiveBranches(membership) : [];
    const context = membership ? await this.buildContext(membership, effective, sessionId) : null;

    const grants = await this.userRoleRepository.findEffectiveGrants(
      userId,
      membership?.tenantId ?? null,
    );
    const roles = new Set<string>();
    const platformRoles = new Set<string>();
    const permissions = new Set<string>();
    let role: TenantRoleInfo | null = null;
    for (const grant of grants) {
      roles.add(grant.roleCode);
      if (grant.roleScope === RoleScope.Platform) platformRoles.add(grant.roleCode);
      else role = { id: grant.roleId, code: grant.roleCode, name: grant.roleName };
      if (grant.permissionCode) permissions.add(grant.permissionCode);
    }

    return {
      context,
      roles: [...roles].sort(),
      platformRoles: [...platformRoles].sort(),
      permissions: [...permissions].sort(),
      role,
      effectiveBranches: effective.map(toRef),
      branches: effective.map((branch) => ({
        branchId: branch.id,
        branchName: branch.name,
        isPrimary: branch.id === context?.branchId,
      })),
    };
  }

  /** BR-BR-02: ALL = every active branch of the tenant; otherwise the live scope rows. */
  async effectiveBranches(membership: TenantUserEntity): Promise<BranchEntity[]> {
    let branches: BranchEntity[];
    if (membership.branchAccessType === BranchAccessType.All) {
      branches = await this.branchService.findByTenant(membership.tenantId);
    } else {
      const scope = await this.userBranchRepository.findByUser(membership.userId);
      branches = await this.branchService.findByIdsWithDeleted(
        scope.filter((row) => row.tenantId === membership.tenantId).map((row) => row.branchId),
      );
    }
    return branches
      .filter((branch) => !branch.deletedAt && branch.status === BranchStatus.Active)
      .sort(byCode);
  }

  private async buildContext(
    membership: TenantUserEntity,
    effective: BranchEntity[],
    sessionId: string | undefined,
  ): Promise<ActiveContextInfo> {
    const [tenant] = await this.tenantService.findByIdsWithDeleted([membership.tenantId]);
    const tenantOk = !!tenant && !tenant.deletedAt && tenant.status === TenantStatus.Active;

    // BR-AB-02/04: a stored choice counts only while it is still effective.
    const storedId = sessionId
      ? await this.sessionContextRepository.findActiveBranchId(sessionId)
      : null;
    const active =
      effective.find((branch) => branch.id === storedId) ??
      (effective.length === 1 ? effective[0] : null);

    return {
      tenantId: membership.tenantId,
      tenantName: tenant?.name ?? '',
      tenantCode: tenant?.code ?? '',
      branchId: active?.id ?? null,
      branchName: active?.name ?? null,
      branchCode: active?.code ?? null,
      branchAccessType: membership.branchAccessType,
      activeBranch: active ? toRef(active) : null,
      needsBranchSelection: !active && effective.length > 1,
      status: !tenantOk ? 'tenant_inactive' : effective.length === 0 ? 'branch_inactive' : 'active',
    };
  }
}
