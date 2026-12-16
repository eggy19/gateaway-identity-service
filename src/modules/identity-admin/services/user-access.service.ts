import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { ActorScope, FORBIDDEN_MESSAGE } from '../../../shared/auth/actor-scope';
import { UserEntity } from '../../../shared/auth/entities/user.entity';
import { AuditService } from '../../audit/services/audit.service';
import { BranchEntity } from '../../branch/entities/branch.entity';
import { BranchService } from '../../branch/services/branch.service';
import { RoleStatus } from '../../role/enums/role-status.enum';
import { UserRoleRepository } from '../../role/repositories/user-role.repository';
import { AccessPolicyService } from '../../role/services/access-policy.service';
import { ActiveContextService } from '../../role/services/active-context.service';
import { RoleDetail, RoleService } from '../../role/services/role.service';
import { TenantService } from '../../tenant/services/tenant.service';
import { CreateUserDto, UserAccessDto } from '../../user/dto/create-user.dto';
import { MembershipStatusDto } from '../../user/dto/membership-status.dto';
import { TenantUserEntity } from '../../user/entities/tenant-user.entity';
import { BranchAccessType } from '../../user/enums/branch-access-type.enum';
import { TenantUserStatus } from '../../user/enums/tenant-user-status.enum';
import { TenantUserRepository } from '../../user/repositories/tenant-user.repository';
import { UserBranchRepository } from '../../user/repositories/user-branch.repository';
import { UserService } from '../../user/services/user.service';
import { UserAccessWriter } from './user-access.writer';

export interface UserAccessView {
  readonly role: { id: string; code: string; name: string } | null;
  readonly branchAccessType: BranchAccessType;
  readonly branches: Array<{ id: string; code: string; name: string }>;
  readonly status: TenantUserStatus;
}

/**
 * Tenant membership + role + permanent branch scope of a user (Dynamic RBAC §5.4, §8.1.3).
 * Every change is serialised per tenant and audited in the same transaction.
 */
@Injectable()
export class UserAccessService {
  constructor(
    private readonly userService: UserService,
    private readonly tenantUserRepository: TenantUserRepository,
    private readonly userBranchRepository: UserBranchRepository,
    private readonly userRoleRepository: UserRoleRepository,
    private readonly roleService: RoleService,
    private readonly policy: AccessPolicyService,
    private readonly activeContextService: ActiveContextService,
    private readonly branchService: BranchService,
    private readonly tenantService: TenantService,
    private readonly auditService: AuditService,
    private readonly writer: UserAccessWriter,
    private readonly dataSource: DataSource,
  ) {}

  /** Needs `identity.user.create` (route) + `identity.user_role.assign` (checked here). */
  async createUser(dto: CreateUserDto, actor: ActorScope): Promise<UserEntity> {
    if (!actor.permissions.includes('identity.user_role.assign')) {
      throw new ForbiddenException(FORBIDDEN_MESSAGE);
    }
    const tenantId = await this.tenantForNewUser(dto, actor);

    return this.userService.create(dto, actor.userId, async (userId, manager) => {
      // Checked under the tenant lock so a concurrent role/scope change cannot slip in between.
      await this.policy.lockTenant(tenantId, manager);
      const role = await this.grantableRole(dto.roleId, tenantId, actor);
      await this.validateScope(actor, tenantId, dto);
      await this.tenantUserRepository.save(
        this.tenantUserRepository.create({
          tenantId,
          userId,
          branchAccessType: dto.branchAccessType,
          status: TenantUserStatus.Active,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        }),
        manager,
      );
      await this.writer.writeScope(userId, tenantId, dto, actor.userId, manager);
      await this.writer.writeRole(userId, tenantId, role.role.id, actor.userId, manager);
      await this.audit(
        'USER_CREATED',
        tenantId,
        userId,
        null,
        await this.writer.snapshot(userId, tenantId, manager),
        actor,
        manager,
      );
    });
  }

  /** GET /users/:id/access: outside the actor's branch range = 404 (BR-BR-10). */
  async getAccess(userId: string, actor: ActorScope): Promise<UserAccessView> {
    await this.userService.findByIdInScopeOrThrow(userId, actor);
    await this.policy.assertCanView(actor, userId);
    return this.accessOf(userId, actor);
  }

  /** Also the response of access writes: a write may legitimately move the target out of view. */
  private async accessOf(userId: string, actor: ActorScope): Promise<UserAccessView> {
    const membership = await this.membershipInScopeOrThrow(userId, actor);
    const [assignment, effective] = await Promise.all([
      this.userRoleRepository.findLiveTenantAssignment(userId, membership.tenantId),
      this.scopeBranches(membership),
    ]);
    return {
      role: assignment
        ? { id: assignment.role.id, code: assignment.role.code, name: assignment.role.name }
        : null,
      branchAccessType: membership.branchAccessType,
      branches: effective.map((branch) => ({
        id: branch.id,
        code: branch.code,
        name: branch.name,
      })),
      status: membership.status,
    };
  }

  /** BR-RL-06..08, BR-BR-03..05. The target's role and scope are replaced as a whole. */
  async updateAccess(
    userId: string,
    dto: UserAccessDto,
    actor: ActorScope,
  ): Promise<UserAccessView> {
    if (userId === actor.userId) {
      throw new ForbiddenException('Anda tidak dapat mengubah akses Anda sendiri');
    }
    await this.dataSource.transaction(async (manager) => {
      const membership = await this.lockForChange(userId, actor, manager);
      const tenantId = membership.tenantId;
      const role = await this.grantableRole(dto.roleId, tenantId, actor);
      await this.validateScope(actor, tenantId, dto);
      const before = await this.writer.snapshot(userId, tenantId, manager);
      membership.branchAccessType = dto.branchAccessType;
      membership.updatedBy = actor.userId;
      await this.tenantUserRepository.save(membership, manager);
      await this.writer.writeScope(userId, tenantId, dto, actor.userId, manager);
      if (before.roleId !== role.role.id) {
        await this.userRoleRepository.softDeleteTenantAssignments(
          userId,
          tenantId,
          actor.userId,
          manager,
        );
        await this.writer.writeRole(userId, tenantId, role.role.id, actor.userId, manager);
      }
      await this.policy.assertAccessManagerRemains(tenantId, manager);
      const after = await this.writer.snapshot(userId, tenantId, manager);
      await this.audit('USER_ACCESS_CHANGED', tenantId, userId, before, after, actor, manager);
    });
    return this.accessOf(userId, actor);
  }

  /** BR-BR-08: an inactive membership grants no branch and no tenant permission. */
  async updateMembershipStatus(
    userId: string,
    dto: MembershipStatusDto,
    actor: ActorScope,
  ): Promise<UserAccessView> {
    if (userId === actor.userId) {
      throw new ForbiddenException('Anda tidak dapat mengubah akses Anda sendiri');
    }
    await this.dataSource.transaction(async (manager) => {
      const membership = await this.lockForChange(userId, actor, manager);
      const before = { status: membership.status };
      membership.status = dto.status;
      membership.updatedBy = actor.userId;
      await this.tenantUserRepository.save(membership, manager);
      await this.policy.assertAccessManagerRemains(membership.tenantId, manager);
      await this.audit(
        'MEMBERSHIP_STATUS_CHANGED',
        membership.tenantId,
        userId,
        before,
        { status: dto.status },
        actor,
        manager,
      );
    });
    return this.accessOf(userId, actor);
  }

  /** Tenant lock first, then a fresh membership read and the BR-RL-08 target check. */
  private async lockForChange(
    userId: string,
    actor: ActorScope,
    manager: EntityManager,
  ): Promise<TenantUserEntity> {
    const { tenantId } = await this.membershipInScopeOrThrow(userId, actor);
    await this.policy.lockTenant(tenantId, manager);
    const membership = await this.tenantUserRepository.findByUser(userId, manager);
    if (!membership || membership.tenantId !== tenantId) {
      throw new NotFoundException(`User ${userId} has no tenant membership`);
    }
    await this.policy.assertCanManageUser(actor, userId, tenantId);
    return membership;
  }

  private async membershipInScopeOrThrow(
    userId: string,
    actor: ActorScope,
  ): Promise<TenantUserEntity> {
    await this.userService.findByIdInScopeOrThrow(userId, actor);
    const membership = await this.tenantUserRepository.findByUser(userId);
    if (!membership) {
      throw new NotFoundException(`User ${userId} has no tenant membership`);
    }
    return membership;
  }

  private async tenantForNewUser(dto: CreateUserDto, actor: ActorScope): Promise<string> {
    let tenantId: string | null = actor.tenantId;
    if (actor.isPlatform) {
      if (!dto.tenantId) throw new BadRequestException('tenantId wajib diisi untuk akun platform');
      tenantId = dto.tenantId;
    }
    if (!tenantId) throw new ForbiddenException(FORBIDDEN_MESSAGE);
    await this.tenantService.findActiveByIdOrThrow(tenantId);
    return tenantId;
  }

  /** A live active role of the tenant that the actor may grant (BR-RL-01, BR-RL-08). */
  private async grantableRole(
    roleId: string,
    tenantId: string,
    actor: ActorScope,
  ): Promise<RoleDetail> {
    const detail = await this.roleService.findDetailForGrant(roleId, actor);
    if (detail.role.tenantId !== tenantId) {
      throw new NotFoundException(`Role ${roleId} not found`);
    }
    if (detail.role.status !== RoleStatus.Active) {
      throw new UnprocessableEntityException('Role tidak aktif');
    }
    this.policy.assertCanGrant(
      actor,
      detail.permissions.map((p) => p.code),
    );
    return detail;
  }

  /** BR-BR-03 (row count), BR-BR-04 (same tenant, 404), BR-BR-05 (actor's own branches, 403). */
  private async validateScope(
    actor: ActorScope,
    tenantId: string,
    dto: UserAccessDto,
  ): Promise<void> {
    const count = dto.branchIds.length;
    const countOk =
      dto.branchAccessType === BranchAccessType.All
        ? count === 0
        : dto.branchAccessType === BranchAccessType.Single
          ? count === 1
          : count >= 2;
    if (!countOk) {
      throw new UnprocessableEntityException(
        'Jumlah cabang tidak sesuai tipe akses (SINGLE = 1, MULTIPLE >= 2, ALL = 0)',
      );
    }
    const branches = await this.branchService.findByIdsWithDeleted(dto.branchIds);
    const valid = branches.filter((branch) => !branch.deletedAt && branch.tenantId === tenantId);
    if (valid.length !== count) {
      throw new NotFoundException('Cabang tidak ditemukan');
    }
    if (actor.isPlatform) return;
    const own = await this.activeContextService.resolve(actor.userId);
    if (own.context?.branchAccessType === BranchAccessType.All) return;
    const ownIds = new Set(own.effectiveBranches.map((branch) => branch.id));
    if (
      dto.branchAccessType === BranchAccessType.All ||
      dto.branchIds.some((id) => !ownIds.has(id))
    ) {
      throw new ForbiddenException('Anda hanya dapat memberi akses ke cabang Anda sendiri');
    }
  }

  private async scopeBranches(membership: TenantUserEntity): Promise<BranchEntity[]> {
    if (membership.branchAccessType === BranchAccessType.All) {
      return this.activeContextService.effectiveBranches(membership);
    }
    const rows = await this.userBranchRepository.findByUser(membership.userId);
    return this.branchService.findByIdsWithDeleted(
      rows.filter((row) => row.tenantId === membership.tenantId).map((row) => row.branchId),
    );
  }

  private audit(
    action: string,
    tenantId: string,
    userId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown>,
    actor: ActorScope,
    manager: EntityManager,
  ): Promise<void> {
    return this.auditService.record(
      {
        tenantId,
        actorUserId: actor.userId,
        action,
        entityType: 'USER_ACCESS',
        entityId: userId,
        before,
        after,
      },
      manager,
    );
  }
}
