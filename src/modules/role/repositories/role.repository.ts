import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, IsNull, Repository } from 'typeorm';
import { PermissionEntity } from '../entities/permission.entity';
import { PlatformMenuEntity } from '../entities/platform-menu.entity';
import { RolePermissionEntity } from '../entities/role-permission.entity';
import { RoleEntity } from '../entities/role.entity';
import { RoleScope } from '../enums/role-scope.enum';
import { RoleStatus } from '../enums/role-status.enum';

/** Data access for roles (TEMPLATE, TENANT, PLATFORM) and their permission sets. */
@Injectable()
export class RoleRepository {
  constructor(
    @InjectRepository(RoleEntity)
    private readonly roles: Repository<RoleEntity>,
    @InjectRepository(PermissionEntity)
    private readonly permissions: Repository<PermissionEntity>,
  ) {}

  private scoped(manager?: EntityManager): Repository<RoleEntity> {
    return manager ? manager.getRepository(RoleEntity) : this.roles;
  }

  create(data: Partial<RoleEntity>): RoleEntity {
    return this.roles.create(data);
  }

  save(entity: RoleEntity, manager?: EntityManager): Promise<RoleEntity> {
    return this.scoped(manager).save(entity);
  }

  findByScope(scope: RoleScope, tenantId: string | null): Promise<RoleEntity[]> {
    return this.roles.find({
      where: { scope, ...(tenantId ? { tenantId } : {}) },
      order: { name: 'ASC' },
    });
  }

  /** A live role by id (any scope); callers check scope and tenant. */
  findById(id: string, manager?: EntityManager): Promise<RoleEntity | null> {
    return this.scoped(manager).findOne({ where: { id } });
  }

  /** Live role codes of a tenant (or templates when `tenantId` is null), for code generation. */
  async findCodes(
    scope: RoleScope,
    tenantId: string | null,
    manager?: EntityManager,
  ): Promise<string[]> {
    const rows = await this.scoped(manager).find({
      where: { scope, ...(tenantId ? { tenantId } : {}) },
      select: { code: true },
    });
    return rows.map((row) => row.code);
  }

  /** Template/platform codes share the `tenant_id IS NULL` space of `uq_role_tenant_code`. */
  existsGlobalCode(code: string): Promise<boolean> {
    return this.roles.exists({ where: { code, tenantId: IsNull() } });
  }

  /**
   * Case-insensitive live-name clash inside a tenant (BR-RL-02); `null` = among templates, which
   * are copied into every new tenant and would otherwise break `uq_role_tenant_name` there.
   */
  existsName(
    tenantId: string | null,
    name: string,
    excludeId: string | null,
    manager?: EntityManager,
  ): Promise<boolean> {
    const qb = this.scoped(manager)
      .createQueryBuilder('r')
      .where('lower(r.name) = lower(:name)', { name });
    if (tenantId) qb.andWhere('r.tenantId = :tenantId', { tenantId });
    else qb.andWhere('r.scope = :scope', { scope: RoleScope.Template });
    if (excludeId) qb.andWhere('r.id <> :excludeId', { excludeId });
    return qb.getExists();
  }

  /** Live permissions granted to a role (active and inactive), ordered by code. */
  findPermissionsOfRole(roleId: string, manager?: EntityManager): Promise<PermissionEntity[]> {
    return (manager ? manager.getRepository(PermissionEntity) : this.permissions)
      .createQueryBuilder('p')
      .innerJoin(RolePermissionEntity, 'rp', 'rp.permissionId = p.id AND rp.deletedAt IS NULL')
      .where('rp.roleId = :roleId', { roleId })
      .orderBy('p.code', 'ASC')
      .getMany();
  }

  /**
   * What a client may read back and send again (GET /roles/:id): the granted permissions minus those
   * hidden from the matrix. Echoing a hidden one (e.g. a retired `user_role.revoke`) would 422 on PUT.
   */
  async findVisiblePermissionsOfRole(roleId: string): Promise<PermissionEntity[]> {
    const granted = await this.findPermissionsOfRole(roleId);
    if (granted.length === 0) return granted;
    const hidden = new Set(
      await this.hiddenPermissionIds(
        granted.map((p) => p.id),
        this.roles.manager,
      ),
    );
    return granted.filter((p) => !hidden.has(p.id));
  }

  /** Permission ids per role, for list screens. */
  async findPermissionIdsByRole(roleIds: string[]): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    if (roleIds.length === 0) return result;
    const rows = await this.roles.manager
      .getRepository(RolePermissionEntity)
      .find({ where: { roleId: In(roleIds) }, select: { roleId: true, permissionId: true } });
    for (const row of rows) {
      result.set(row.roleId, [...(result.get(row.roleId) ?? []), row.permissionId]);
    }
    return result;
  }

  /**
   * Full replacement of a role's permission set: removed rows are soft-deleted, new ones
   * inserted, unchanged rows kept (rows are never updated). Rows hidden from the role matrix are
   * kept too — a permission the CISO deactivated, or one under a deactivated menu (or parent):
   * clients cannot see or send them, and re-activation must restore the grant (BR-PM-03).
   */
  async replacePermissions(
    roleId: string,
    permissionIds: string[],
    actorId: string,
    manager: EntityManager,
  ): Promise<void> {
    const repo = manager.getRepository(RolePermissionEntity);
    const current = await repo.find({ where: { roleId } });
    const hidden =
      current.length === 0
        ? []
        : await this.hiddenPermissionIds(
            current.map((row) => row.permissionId),
            manager,
          );
    const wanted = new Set([...permissionIds, ...hidden]);
    const removed = current.filter((row) => !wanted.has(row.permissionId)).map((row) => row.id);
    if (removed.length > 0) {
      await repo.update(
        { id: In(removed) },
        { deletedAt: new Date(), deletedBy: actorId, updatedBy: actorId },
      );
    }
    const kept = new Set(current.map((row) => row.permissionId));
    const added = permissionIds.filter((id) => !kept.has(id));
    if (added.length > 0) {
      await repo.insert(
        added.map((permissionId) => ({
          roleId,
          permissionId,
          createdBy: actorId,
          updatedBy: actorId,
        })),
      );
    }
  }

  /** BR-TPL-02: copy every active template (with its permissions) into a new tenant. */
  async copyTemplatesToTenant(
    tenantId: string,
    actorId: string,
    manager: EntityManager,
  ): Promise<void> {
    const templates = await manager
      .getRepository(RoleEntity)
      .find({ where: { scope: RoleScope.Template, status: RoleStatus.Active } });
    for (const template of templates) {
      const role = await manager.getRepository(RoleEntity).save(
        this.roles.create({
          tenantId,
          code: template.code,
          name: template.name,
          description: template.description,
          scope: RoleScope.Tenant,
          isSystem: false,
          status: RoleStatus.Active,
          createdBy: actorId,
          updatedBy: actorId,
        }),
      );
      const permissions = await this.findPermissionsOfRole(template.id, manager);
      await this.replacePermissions(
        role.id,
        permissions.map((p) => p.id),
        actorId,
        manager,
      );
    }
  }

  /** Granted permissions a client cannot see in the matrix: inactive, or under an inactive menu chain. */
  private async hiddenPermissionIds(
    permissionIds: string[],
    manager: EntityManager,
  ): Promise<string[]> {
    const [permissions, menus] = await Promise.all([
      manager.getRepository(PermissionEntity).find({
        select: { id: true, isActive: true, menuId: true },
        where: { id: In(permissionIds) },
      }),
      manager
        .getRepository(PlatformMenuEntity)
        .find({ select: { id: true, parentId: true, isActive: true } }),
    ]);
    const menuById = new Map(menus.map((menu) => [menu.id, menu]));
    const menuChainActive = (id: string | null): boolean => {
      if (!id) return true;
      const menu = menuById.get(id);
      return !!menu && menu.isActive && menuChainActive(menu.parentId);
    };
    return permissions.filter((p) => !p.isActive || !menuChainActive(p.menuId)).map((p) => p.id);
  }
}
