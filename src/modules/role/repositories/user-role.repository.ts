import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { UserEntity } from '../../../shared/auth/entities/user.entity';
import { TenantUserEntity } from '../../user/entities/tenant-user.entity';
import { TenantUserStatus } from '../../user/enums/tenant-user-status.enum';
import { UserStatus } from '../../user/enums/user-status.enum';
import { PermissionEntity } from '../entities/permission.entity';
import { RolePermissionEntity } from '../entities/role-permission.entity';
import { RoleEntity } from '../entities/role.entity';
import { UserRoleEntity } from '../entities/user-role.entity';
import { RoleScope } from '../enums/role-scope.enum';
import { RoleStatus } from '../enums/role-status.enum';

/** One (role, permission) pair granted to a user; `permissionCode` is null for a role without permissions. */
export interface EffectiveGrantRow {
  readonly roleId: string;
  readonly roleCode: string;
  readonly roleName: string;
  readonly roleScope: RoleScope;
  readonly permissionCode: string | null;
}

interface RawGrantRow {
  role_id: string;
  role_code: string;
  role_name: string;
  role_scope: RoleScope;
  permission_code: string | null;
}

/** Permissions that make a user an access manager (Dynamic RBAC BR-RL-06). */
export const ACCESS_MANAGER_PERMISSIONS = ['identity.role.update', 'identity.user_role.assign'];

/** Data access for {@link UserRoleEntity} (Dynamic RBAC spec §7.5: one live tenant role per user). */
@Injectable()
export class UserRoleRepository {
  constructor(
    @InjectRepository(UserRoleEntity)
    private readonly repository: Repository<UserRoleEntity>,
  ) {}

  private scoped(manager?: EntityManager): Repository<UserRoleEntity> {
    return manager ? manager.getRepository(UserRoleEntity) : this.repository;
  }

  create(data: Partial<UserRoleEntity>): UserRoleEntity {
    return this.repository.create(data);
  }

  save(entity: UserRoleEntity, manager?: EntityManager): Promise<UserRoleEntity> {
    return this.scoped(manager).save(entity);
  }

  /** The user's live tenant assignment with its role (soft-deleted roles included), or `null`. */
  findLiveTenantAssignment(
    userId: string,
    tenantId: string,
    manager?: EntityManager,
  ): Promise<UserRoleEntity | null> {
    return this.scoped(manager)
      .createQueryBuilder('ur')
      .withDeleted()
      .innerJoinAndSelect('ur.role', 'r')
      .where('ur.userId = :userId', { userId })
      .andWhere('ur.tenantId = :tenantId', { tenantId })
      .andWhere('ur.deletedAt IS NULL')
      .getOne();
  }

  /** Change role = soft delete the live tenant row(s) + insert a new one (rows are never updated). */
  async softDeleteTenantAssignments(
    userId: string,
    tenantId: string,
    actorId: string,
    manager: EntityManager,
  ): Promise<void> {
    await this.scoped(manager)
      .createQueryBuilder()
      .update()
      .set({ deletedAt: () => 'now()', deletedBy: actorId, updatedBy: actorId })
      .where('user_id = :userId AND tenant_id = :tenantId AND deleted_at IS NULL', {
        userId,
        tenantId,
      })
      .execute();
  }

  async holdsPlatformRole(userId: string): Promise<boolean> {
    return this.repository
      .createQueryBuilder('ur')
      .innerJoin(RoleEntity, 'r', 'r.id = ur.roleId AND r.deletedAt IS NULL AND r.scope = :scope', {
        scope: RoleScope.Platform,
      })
      .where('ur.userId = :userId AND ur.deletedAt IS NULL', { userId })
      .getExists();
  }

  /** Users with an active account + active membership holding the role (BR-RL-05). */
  async countActiveHolders(roleId: string, manager?: EntityManager): Promise<number> {
    const counts = await this.countActiveHoldersByRole([roleId], manager);
    return counts.get(roleId) ?? 0;
  }

  async countActiveHoldersByRole(
    roleIds: string[],
    manager?: EntityManager,
  ): Promise<Map<string, number>> {
    if (roleIds.length === 0) return new Map();
    const rows = await this.activeHolders(manager)
      .select('ur.roleId', 'role_id')
      .addSelect('COUNT(DISTINCT ur.userId)', 'count')
      .andWhere('ur.roleId IN (:...roleIds)', { roleIds })
      .groupBy('ur.roleId')
      .getRawMany<{ role_id: string; count: string }>();
    return new Map(rows.map((row) => [row.role_id, Number(row.count)]));
  }

  /**
   * Active users of the tenant whose active role holds every {@link ACCESS_MANAGER_PERMISSIONS}
   * as an active permission (BR-RL-06). Called inside the changing transaction, after the change.
   */
  async countAccessManagers(tenantId: string, manager: EntityManager): Promise<number> {
    const row = await this.activeHolders(manager)
      .select('COUNT(DISTINCT ur.userId)', 'count')
      .innerJoin(
        RoleEntity,
        'r',
        'r.id = ur.roleId AND r.deletedAt IS NULL AND r.status = :roleActive',
        {
          roleActive: RoleStatus.Active,
        },
      )
      .andWhere('ur.tenantId = :tenantId', { tenantId })
      .andWhere(
        (qb) =>
          `(${qb
            .subQuery()
            .select('COUNT(DISTINCT p.code)')
            .from(RolePermissionEntity, 'rp')
            .innerJoin(
              PermissionEntity,
              'p',
              'p.id = rp.permissionId AND p.deletedAt IS NULL AND p.isActive = true',
            )
            .where('rp.roleId = r.id AND rp.deletedAt IS NULL')
            .andWhere('p.code IN (:...managerCodes)')
            .getQuery()}) = :managerCount`,
      )
      .setParameters({
        managerCodes: ACCESS_MANAGER_PERMISSIONS,
        managerCount: ACCESS_MANAGER_PERMISSIONS.length,
      })
      .getRawOne<{ count: string }>();
    return Number(row?.count ?? 0);
  }

  private activeHolders(manager?: EntityManager) {
    return this.scoped(manager)
      .createQueryBuilder('ur')
      .innerJoin(UserEntity, 'u', 'u.id = ur.userId AND u.status = :userActive', {
        userActive: UserStatus.Active,
      })
      .innerJoin(
        TenantUserEntity,
        'tu',
        'tu.userId = ur.userId AND tu.tenantId = ur.tenantId AND tu.deletedAt IS NULL AND tu.status = :memberActive',
        { memberActive: TenantUserStatus.Active },
      )
      .where('ur.deletedAt IS NULL');
  }

  /**
   * Effective grants (BR-RT-01): the live tenant role of `tenantId` (pass `null` when the user
   * has no active membership) plus PLATFORM roles. Only active live roles and active live
   * permissions count.
   */
  async findEffectiveGrants(userId: string, tenantId: string | null): Promise<EffectiveGrantRow[]> {
    const rows = await this.repository
      .createQueryBuilder('ur')
      .select('r.id', 'role_id')
      .addSelect('r.code', 'role_code')
      .addSelect('r.name', 'role_name')
      .addSelect('r.scope', 'role_scope')
      .addSelect('p.code', 'permission_code')
      .innerJoin(
        RoleEntity,
        'r',
        'r.id = ur.roleId AND r.deletedAt IS NULL AND r.status = :active',
        {
          active: RoleStatus.Active,
        },
      )
      .leftJoin(RolePermissionEntity, 'rp', 'rp.roleId = r.id AND rp.deletedAt IS NULL')
      .leftJoin(
        PermissionEntity,
        'p',
        'p.id = rp.permissionId AND p.deletedAt IS NULL AND p.isActive = true',
      )
      .where('ur.userId = :userId', { userId })
      .andWhere('ur.deletedAt IS NULL')
      .andWhere(
        '((r.scope = :tenantScope AND ur.tenantId = :tenantId AND r.tenantId = :tenantId)' +
          ' OR (r.scope = :platformScope AND ur.tenantId IS NULL))',
        { tenantScope: RoleScope.Tenant, platformScope: RoleScope.Platform, tenantId },
      )
      .getRawMany<RawGrantRow>();

    return rows.map((row) => ({
      roleId: row.role_id,
      roleCode: row.role_code,
      roleName: row.role_name,
      roleScope: row.role_scope,
      permissionCode: row.permission_code,
    }));
  }
}
