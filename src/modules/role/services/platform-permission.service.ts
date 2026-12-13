import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { AuditService } from '../../audit/services/audit.service';
import {
  ActiveFlagDto,
  CreatePermissionDto,
  UpdatePermissionDto,
} from '../dto/platform-catalog.dto';
import { PermissionEntity } from '../entities/permission.entity';
import { PlatformMenuEntity } from '../entities/platform-menu.entity';
import { MenuAudience } from '../enums/menu-audience.enum';
import { PermissionRepository } from '../repositories/permission.repository';
import { PlatformMenuService } from './platform-menu.service';

const snapshot = (p: PermissionEntity): Record<string, unknown> => ({
  code: p.code,
  name: p.name,
  description: p.description,
  menuId: p.menuId,
  isPlatform: p.isPlatform,
  isActive: p.isActive,
  sortOrder: p.sortOrder,
});

/**
 * CISO permission catalog (Dynamic RBAC §5.1, BR-PM-01..04). Codes never change; retired
 * permissions are deactivated (they drop out of everyone's effective permissions at once).
 */
@Injectable()
export class PlatformPermissionService {
  constructor(
    private readonly permissionRepository: PermissionRepository,
    private readonly menuService: PlatformMenuService,
    private readonly auditService: AuditService,
    private readonly dataSource: DataSource,
  ) {}

  async create(dto: CreatePermissionDto, actor: ActorScope): Promise<PermissionEntity> {
    if (await this.permissionRepository.existsByCode(dto.code)) {
      throw new ConflictException(`Kode permission "${dto.code}" sudah ada`);
    }
    const menu = await this.pageMenuOrThrow(dto.menuId);
    const [service, resource, action] = dto.code.split('.');
    return this.dataSource.transaction(async (manager) => {
      const permission = await this.permissionRepository.save(
        this.permissionRepository.create({
          code: dto.code,
          service,
          resource,
          action,
          name: dto.name,
          description: dto.description,
          menuId: menu.id,
          // BR-MN-03: platform permissions live only under PLATFORM menus.
          isPlatform: menu.audience === MenuAudience.Platform,
          isActive: true,
          sortOrder: dto.sortOrder ?? 0,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        }),
        manager,
      );
      await this.audit('PERMISSION_CREATED', permission, null, actor, manager);
      return permission;
    });
  }

  async update(id: string, dto: UpdatePermissionDto, actor: ActorScope): Promise<PermissionEntity> {
    const permission = await this.findByIdOrThrow(id);
    const before = snapshot(permission);
    const menu = await this.pageMenuOrThrow(dto.menuId);
    if ((menu.audience === MenuAudience.Platform) !== permission.isPlatform) {
      throw new UnprocessableEntityException('Permission tidak boleh pindah audience menu');
    }
    Object.assign(permission, {
      name: dto.name,
      description: dto.description,
      menuId: menu.id,
      sortOrder: dto.sortOrder ?? permission.sortOrder,
      updatedBy: actor.userId,
    });
    return this.dataSource.transaction(async (manager) => {
      const saved = await this.permissionRepository.save(permission, manager);
      await this.audit('PERMISSION_UPDATED', saved, before, actor, manager);
      return saved;
    });
  }

  /** BR-PM-03: `role_permission` rows stay, so re-activating restores the old grants. */
  async setActive(id: string, dto: ActiveFlagDto, actor: ActorScope): Promise<PermissionEntity> {
    const permission = await this.findByIdOrThrow(id);
    const before = snapshot(permission);
    permission.isActive = dto.isActive;
    permission.updatedBy = actor.userId;
    return this.dataSource.transaction(async (manager) => {
      const saved = await this.permissionRepository.save(permission, manager);
      const action = dto.isActive ? 'PERMISSION_ACTIVATED' : 'PERMISSION_DEACTIVATED';
      await this.audit(action, saved, before, actor, manager);
      return saved;
    });
  }

  private async findByIdOrThrow(id: string): Promise<PermissionEntity> {
    const permission = await this.permissionRepository.findById(id);
    if (!permission) {
      throw new NotFoundException(`Permission ${id} not found`);
    }
    return permission;
  }

  /** BR-PM-01 / BR-MN-02: permissions belong to a page menu (one with a route). */
  private async pageMenuOrThrow(menuId: string): Promise<PlatformMenuEntity> {
    const menu = await this.menuService.findByIdOrThrow(menuId);
    if (!menu.routePath) {
      throw new UnprocessableEntityException('Permission hanya boleh di menu halaman (ber-route)');
    }
    return menu;
  }

  private audit(
    action: string,
    permission: PermissionEntity,
    before: Record<string, unknown> | null,
    actor: ActorScope,
    manager: EntityManager,
  ): Promise<void> {
    return this.auditService.record(
      {
        tenantId: null,
        actorUserId: actor.userId,
        action,
        entityType: 'PERMISSION',
        entityId: permission.id,
        before,
        after: snapshot(permission),
      },
      manager,
    );
  }
}
