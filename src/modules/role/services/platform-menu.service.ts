import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { AuditService } from '../../audit/services/audit.service';
import { ActiveFlagDto, CreateMenuDto, UpdateMenuDto } from '../dto/platform-catalog.dto';
import { PlatformMenuEntity } from '../entities/platform-menu.entity';
import { MenuAudience } from '../enums/menu-audience.enum';
import { PermissionRepository } from '../repositories/permission.repository';
import { PlatformMenuRepository } from '../repositories/platform-menu.repository';
import {
  buildMenuTree,
  MAX_MENU_DEPTH,
  MenuNode,
  menuDepth,
  subtreeHeight,
  UserMenu,
  visibleMenus,
} from '../utils/menu-tree';

const snapshot = (menu: PlatformMenuEntity): Record<string, unknown> => ({
  code: menu.code,
  name: menu.name,
  audience: menu.audience,
  parentId: menu.parentId,
  routePath: menu.routePath,
  icon: menu.icon,
  sortOrder: menu.sortOrder,
  isActive: menu.isActive,
});

/** CISO menu catalog (Dynamic RBAC §5.1, BR-MN-01..05) and the menu trees built from it. */
@Injectable()
export class PlatformMenuService {
  constructor(
    private readonly menuRepository: PlatformMenuRepository,
    private readonly permissionRepository: PermissionRepository,
    private readonly auditService: AuditService,
    private readonly dataSource: DataSource,
  ) {}

  /** Full tree (active + inactive) with every permission (`GET /platform/menus`). */
  async findTree(): Promise<MenuNode[]> {
    const [menus, permissions] = await Promise.all([
      this.menuRepository.findAll(),
      this.permissionRepository.findAll(),
    ]);
    return buildMenuTree(menus, permissions);
  }

  /** Role-matrix source (`GET /permissions`): active TENANT menus with active tenant permissions. */
  async findTenantPermissionTree(): Promise<MenuNode[]> {
    const [menus, permissions] = await Promise.all([
      this.menuRepository.findAll(),
      this.permissionRepository.findAll(),
    ]);
    const tree = buildMenuTree(
      menus.filter((menu) => menu.isActive && menu.audience === MenuAudience.Tenant),
      permissions.filter((permission) => permission.isActive && !permission.isPlatform),
    );
    const prune = (nodes: MenuNode[]): MenuNode[] =>
      nodes
        .map((node) => ({ ...node, children: prune(node.children) }))
        .filter((node) => node.permissions.length > 0 || node.children.length > 0);
    return prune(tree);
  }

  /** Sidebar of `/auth/me`: platform accounts get PLATFORM + TENANT menus. */
  async findUserMenus(permissions: string[], isPlatform: boolean): Promise<UserMenu[]> {
    const audiences = new Set(
      isPlatform ? [MenuAudience.Tenant, MenuAudience.Platform] : [MenuAudience.Tenant],
    );
    return visibleMenus(await this.findTree(), new Set(permissions), audiences);
  }

  async create(dto: CreateMenuDto, actor: ActorScope): Promise<PlatformMenuEntity> {
    if (await this.menuRepository.existsByCode(dto.code)) {
      throw new ConflictException(`Kode menu "${dto.code}" sudah dipakai`);
    }
    const parentId = dto.parentId ?? null;
    await this.assertParent(parentId, dto.audience, 1);
    return this.dataSource.transaction(async (manager) => {
      const menu = await this.menuRepository.save(
        this.menuRepository.create({
          code: dto.code,
          name: dto.name,
          audience: dto.audience,
          parentId,
          routePath: dto.routePath ?? null,
          icon: dto.icon ?? null,
          sortOrder: dto.sortOrder ?? 0,
          isActive: true,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        }),
        manager,
      );
      await this.audit('MENU_CREATED', menu, null, snapshot(menu), actor, manager);
      return menu;
    });
  }

  /** PUT = full replacement of the editable fields; `code` and `audience` never change (BR-MN-04). */
  async update(id: string, dto: UpdateMenuDto, actor: ActorScope): Promise<PlatformMenuEntity> {
    const menu = await this.findByIdOrThrow(id);
    const before = snapshot(menu);
    const parentId = dto.parentId ?? null;
    const routePath = dto.routePath ?? null;

    if (parentId !== menu.parentId) {
      const menus = await this.menuRepository.findAll();
      if (parentId && this.isSelfOrDescendant(parentId, id, menus)) {
        throw new UnprocessableEntityException(
          'Menu tidak boleh menjadi anak dari dirinya sendiri',
        );
      }
      await this.assertParent(parentId, menu.audience, subtreeHeight(id, menus));
    }
    if (routePath && (await this.menuRepository.countChildren(id)) > 0) {
      throw new UnprocessableEntityException('Menu halaman (ber-route) tidak boleh punya sub-menu');
    }
    if (!routePath && (await this.permissionRepository.countByMenu(id)) > 0) {
      throw new UnprocessableEntityException(
        'Menu pengelompokan (tanpa route) tidak boleh punya permission',
      );
    }

    Object.assign(menu, {
      name: dto.name,
      parentId,
      routePath,
      icon: dto.icon ?? null,
      sortOrder: dto.sortOrder ?? menu.sortOrder,
      updatedBy: actor.userId,
    });
    return this.dataSource.transaction(async (manager) => {
      const saved = await this.menuRepository.save(menu, manager);
      await this.audit('MENU_UPDATED', saved, before, snapshot(saved), actor, manager);
      return saved;
    });
  }

  /** BR-MN-05: an inactive menu hides its whole subtree (handled when trees are built). */
  async setActive(id: string, dto: ActiveFlagDto, actor: ActorScope): Promise<PlatformMenuEntity> {
    const menu = await this.findByIdOrThrow(id);
    const before = snapshot(menu);
    menu.isActive = dto.isActive;
    menu.updatedBy = actor.userId;
    return this.dataSource.transaction(async (manager) => {
      const saved = await this.menuRepository.save(menu, manager);
      const action = dto.isActive ? 'MENU_ACTIVATED' : 'MENU_DEACTIVATED';
      await this.audit(action, saved, before, snapshot(saved), actor, manager);
      return saved;
    });
  }

  /** BR-MN-05: soft delete only when the menu has no sub-menu and no permission (409). */
  async remove(id: string, actor: ActorScope): Promise<void> {
    const menu = await this.findByIdOrThrow(id);
    await this.dataSource.transaction(async (manager) => {
      const children = await this.menuRepository.countChildren(id, manager);
      const permissions = await this.permissionRepository.countByMenu(id, manager);
      if (children > 0 || permissions > 0) {
        throw new ConflictException('Menu masih punya sub-menu atau permission');
      }
      await this.menuRepository.softDelete(id, actor.userId, manager);
      await this.audit('MENU_DELETED', menu, snapshot(menu), null, actor, manager);
    });
  }

  async findByIdOrThrow(id: string, manager?: EntityManager): Promise<PlatformMenuEntity> {
    const menu = await this.menuRepository.findById(id, manager);
    if (!menu) {
      throw new NotFoundException(`Menu ${id} not found`);
    }
    return menu;
  }

  /** BR-MN-01..03: parent is a live group menu of the same audience, depth stays <= 3. */
  private async assertParent(
    parentId: string | null,
    audience: MenuAudience,
    height: number,
  ): Promise<void> {
    if (!parentId) return;
    const menus = await this.menuRepository.findAll();
    const byId = new Map(menus.map((menu) => [menu.id, menu]));
    const parent = byId.get(parentId);
    if (!parent) {
      throw new NotFoundException(`Menu ${parentId} not found`);
    }
    if (parent.routePath) {
      throw new UnprocessableEntityException('Menu halaman (ber-route) tidak boleh punya sub-menu');
    }
    if (parent.audience !== audience) {
      throw new UnprocessableEntityException('Audience menu harus sama dengan parent');
    }
    if (menuDepth(parentId, byId) + height > MAX_MENU_DEPTH) {
      throw new UnprocessableEntityException(`Kedalaman menu maksimal ${MAX_MENU_DEPTH} tingkat`);
    }
  }

  private isSelfOrDescendant(
    candidateId: string,
    menuId: string,
    menus: PlatformMenuEntity[],
  ): boolean {
    const byId = new Map(menus.map((menu) => [menu.id, menu]));
    for (let current = byId.get(candidateId); current; ) {
      if (current.id === menuId) return true;
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return false;
  }

  private audit(
    action: string,
    menu: PlatformMenuEntity,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
    actor: ActorScope,
    manager: EntityManager,
  ): Promise<void> {
    return this.auditService.record(
      {
        tenantId: null,
        actorUserId: actor.userId,
        action,
        entityType: 'MENU',
        entityId: menu.id,
        before,
        after,
      },
      manager,
    );
  }
}
