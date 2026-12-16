import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { ActorScope, canAccessTenant, FORBIDDEN_MESSAGE } from '../../../shared/auth/actor-scope';
import { AuditService } from '../../audit/services/audit.service';
import { TenantService } from '../../tenant/services/tenant.service';
import { RoleStatusDto, RoleWriteDto } from '../dto/role-write.dto';
import { PermissionEntity } from '../entities/permission.entity';
import { RoleEntity } from '../entities/role.entity';
import { RoleScope } from '../enums/role-scope.enum';
import { RoleStatus } from '../enums/role-status.enum';
import { RoleRepository } from '../repositories/role.repository';
import { UserRoleRepository } from '../repositories/user-role.repository';
import { roleCodeFromName } from '../utils/role-code';
import { AccessPolicyService } from './access-policy.service';

export interface RoleListItem {
  readonly role: RoleEntity;
  readonly holderCount: number;
}

export interface RoleDetail {
  readonly role: RoleEntity;
  readonly permissions: PermissionEntity[];
}

/** Tenant roles (Dynamic RBAC §5.3, BR-RL-01..08). */
@Injectable()
export class RoleService {
  constructor(
    private readonly roleRepository: RoleRepository,
    private readonly userRoleRepository: UserRoleRepository,
    private readonly policy: AccessPolicyService,
    private readonly tenantService: TenantService,
    private readonly auditService: AuditService,
    private readonly dataSource: DataSource,
  ) {}

  /** Own tenant; the platform must name one with `?tenantId=` (spec §8.1.2). */
  async tenantOf(actor: ActorScope, requested?: string): Promise<string> {
    if (actor.isPlatform) {
      if (!requested) throw new BadRequestException('tenantId wajib diisi untuk akun platform');
      await this.tenantService.findByIdOrThrow(requested);
      return requested;
    }
    if (!actor.tenantId) throw new ForbiddenException(FORBIDDEN_MESSAGE);
    return actor.tenantId;
  }

  async findAll(actor: ActorScope, tenantId?: string): Promise<RoleListItem[]> {
    const tenant = await this.tenantOf(actor, tenantId);
    const roles = await this.roleRepository.findByScope(RoleScope.Tenant, tenant);
    const counts = await this.userRoleRepository.countActiveHoldersByRole(roles.map((r) => r.id));
    return roles.map((role) => ({ role, holderCount: counts.get(role.id) ?? 0 }));
  }

  async findDetail(id: string, actor: ActorScope): Promise<RoleDetail> {
    const role = await this.findInScopeOrThrow(id, actor);
    return { role, permissions: await this.roleRepository.findVisiblePermissionsOfRole(role.id) };
  }

  /** For authorization checks: every ACTIVE grant, hidden-from-matrix ones included (they still reach the JWT). */
  async findDetailForGrant(id: string, actor: ActorScope): Promise<RoleDetail> {
    const role = await this.findInScopeOrThrow(id, actor);
    const permissions = await this.roleRepository.findPermissionsOfRole(role.id);
    return { role, permissions: permissions.filter((p) => p.isActive) };
  }

  async create(dto: RoleWriteDto, actor: ActorScope, tenantId?: string): Promise<RoleDetail> {
    const tenant = await this.tenantOf(actor, tenantId);
    const permissions = await this.policy.grantablePermissions(dto.permissionIds);
    this.policy.assertCanGrant(
      actor,
      permissions.map((p) => p.code),
    );

    const role = await this.dataSource.transaction(async (manager) => {
      await this.policy.lockTenant(tenant, manager);
      await this.assertNameFree(tenant, dto.name, null, manager);
      const taken = new Set(await this.roleRepository.findCodes(RoleScope.Tenant, tenant, manager));
      const saved = await this.roleRepository.save(
        this.roleRepository.create({
          tenantId: tenant,
          code: roleCodeFromName(dto.name, taken),
          name: dto.name,
          description: dto.description ?? null,
          scope: RoleScope.Tenant,
          isSystem: false,
          status: RoleStatus.Active,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        }),
        manager,
      );
      await this.roleRepository.replacePermissions(
        saved.id,
        dto.permissionIds,
        actor.userId,
        manager,
      );
      await this.audit('ROLE_CREATED', saved, null, snapshot(saved, permissions), actor, manager);
      return saved;
    });
    return { role, permissions };
  }

  /** PUT: name, description and the full permission list; the code never changes (BR-RL-02). */
  async update(id: string, dto: RoleWriteDto, actor: ActorScope): Promise<RoleDetail> {
    const permissions = await this.policy.grantablePermissions(dto.permissionIds);
    this.policy.assertCanGrant(
      actor,
      permissions.map((p) => p.code),
    );
    const role = await this.dataSource.transaction(async (manager) => {
      const { role, current } = await this.lockForChange(id, actor, manager);
      await this.assertNameFree(role.tenantId as string, dto.name, role.id, manager);
      const before = snapshot(role, current);
      Object.assign(role, {
        name: dto.name,
        description: dto.description ?? null,
        updatedBy: actor.userId,
      });
      await this.roleRepository.save(role, manager);
      await this.roleRepository.replacePermissions(
        role.id,
        dto.permissionIds,
        actor.userId,
        manager,
      );
      await this.policy.assertAccessManagerRemains(role.tenantId as string, manager);
      await this.audit('ROLE_UPDATED', role, before, snapshot(role, permissions), actor, manager);
      return role;
    });
    return { role, permissions };
  }

  /** BR-RL-04: an inactive role grants nothing; assignments stay. */
  async setStatus(id: string, dto: RoleStatusDto, actor: ActorScope): Promise<RoleEntity> {
    return this.dataSource.transaction(async (manager) => {
      const { role } = await this.lockForChange(id, actor, manager);
      const before = { status: role.status };
      role.status = dto.status;
      role.updatedBy = actor.userId;
      const saved = await this.roleRepository.save(role, manager);
      await this.policy.assertAccessManagerRemains(role.tenantId as string, manager);
      await this.audit(
        'ROLE_STATUS_CHANGED',
        saved,
        before,
        { status: saved.status },
        actor,
        manager,
      );
      return saved;
    });
  }

  /** BR-RL-05: soft delete only while no active user holds the role. */
  async remove(id: string, actor: ActorScope): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const { role, current } = await this.lockForChange(id, actor, manager);
      const holders = await this.userRoleRepository.countActiveHolders(role.id, manager);
      if (holders > 0) {
        throw new ConflictException(`Role masih dipakai ${holders} pengguna`);
      }
      const before = snapshot(role, current);
      Object.assign(role, {
        deletedAt: new Date(),
        deletedBy: actor.userId,
        updatedBy: actor.userId,
      });
      await this.roleRepository.save(role, manager);
      await this.audit('ROLE_DELETED', role, before, null, actor, manager);
    });
  }

  /**
   * Takes the tenant lock, then re-reads the role so concurrent changes are never overwritten.
   * BR-RL-07: not the actor's own role. BR-RL-08: the actor must already hold every
   * `identity.*` permission of the role, so a weaker manager cannot disable a stronger role.
   */
  private async lockForChange(
    id: string,
    actor: ActorScope,
    manager: EntityManager,
  ): Promise<{ role: RoleEntity; current: PermissionEntity[] }> {
    const { tenantId } = await this.findInScopeOrThrow(id, actor, manager);
    await this.policy.lockTenant(tenantId as string, manager);
    const role = await this.findInScopeOrThrow(id, actor, manager);
    await this.policy.assertNotOwnRole(actor, role.id, tenantId as string);
    const current = await this.roleRepository.findPermissionsOfRole(role.id, manager);
    this.policy.assertCanGrant(
      actor,
      current.filter((p) => p.isActive).map((p) => p.code), // a retired permission grants nothing
    );
    return { role, current };
  }

  /** A live tenant role the actor may see; other tenants' roles are 404 (BR-RL-01, BR-D1C-05). */
  async findInScopeOrThrow(
    id: string,
    actor: ActorScope,
    manager?: EntityManager,
  ): Promise<RoleEntity> {
    const role = await this.roleRepository.findById(id, manager);
    if (
      !role ||
      role.scope !== RoleScope.Tenant ||
      !canAccessTenant(actor, role.tenantId as string)
    ) {
      throw new NotFoundException(`Role ${id} not found`);
    }
    return role;
  }

  private async assertNameFree(
    tenantId: string,
    name: string,
    excludeId: string | null,
    manager: EntityManager,
  ): Promise<void> {
    if (await this.roleRepository.existsName(tenantId, name, excludeId, manager)) {
      throw new ConflictException(`Nama role "${name}" sudah dipakai`);
    }
  }

  private audit(
    action: string,
    role: RoleEntity,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
    actor: ActorScope,
    manager: EntityManager,
  ): Promise<void> {
    return this.auditService.record(
      {
        tenantId: role.tenantId,
        actorUserId: actor.userId,
        action,
        entityType: 'ROLE',
        entityId: role.id,
        before,
        after,
      },
      manager,
    );
  }
}

function snapshot(role: RoleEntity, permissions: PermissionEntity[]): Record<string, unknown> {
  return {
    code: role.code,
    name: role.name,
    description: role.description,
    status: role.status,
    permissions: permissions.map((p) => p.code).sort(),
  };
}
