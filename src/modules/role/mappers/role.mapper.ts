import {
  PermissionResponseDto,
  PlatformMenuResponseDto,
  RoleDetailResponseDto,
  RoleListItemResponseDto,
  RoleResponseDto,
} from '../dto/role-response.dto';
import { PermissionEntity } from '../entities/permission.entity';
import { PlatformMenuEntity } from '../entities/platform-menu.entity';
import { RoleEntity } from '../entities/role.entity';
import type { RoleDetail, RoleListItem } from '../services/role.service';

export class RoleMapper {
  static toResponse(entity: RoleEntity): RoleResponseDto {
    return {
      id: entity.id,
      tenantId: entity.tenantId,
      code: entity.code,
      name: entity.name,
      description: entity.description,
      scope: entity.scope,
      isSystem: entity.isSystem,
      status: entity.status,
    };
  }

  static toListItem(item: RoleListItem): RoleListItemResponseDto {
    return { ...RoleMapper.toResponse(item.role), holderCount: item.holderCount };
  }

  static toDetail(detail: RoleDetail): RoleDetailResponseDto {
    return {
      ...RoleMapper.toResponse(detail.role),
      permissions: detail.permissions.map((p) => p.code),
      permissionIds: detail.permissions.map((p) => p.id),
    };
  }

  static toMenu(entity: PlatformMenuEntity): PlatformMenuResponseDto {
    return {
      id: entity.id,
      parentId: entity.parentId,
      code: entity.code,
      name: entity.name,
      audience: entity.audience,
      routePath: entity.routePath,
      icon: entity.icon,
      sortOrder: entity.sortOrder,
      isActive: entity.isActive,
    };
  }

  static toPermission(entity: PermissionEntity): PermissionResponseDto {
    return {
      id: entity.id,
      code: entity.code,
      name: entity.name,
      description: entity.description,
      menuId: entity.menuId,
      isPlatform: entity.isPlatform,
      isActive: entity.isActive,
      sortOrder: entity.sortOrder,
    };
  }
}
