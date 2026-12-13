import { RoleScope } from '../enums/role-scope.enum';
import { RoleStatus } from '../enums/role-status.enum';

export class RoleResponseDto {
  id!: string;
  tenantId!: string | null;
  code!: string;
  name!: string;
  description!: string | null;
  scope!: RoleScope;
  isSystem!: boolean;
  status!: RoleStatus;
}

export class RoleListItemResponseDto extends RoleResponseDto {
  /** Active users holding the role (BR-RL-05). */
  holderCount!: number;
}

export class RoleDetailResponseDto extends RoleResponseDto {
  /** Permission codes (kept for compatibility). */
  permissions!: string[];
  permissionIds!: string[];
}

export class PlatformMenuResponseDto {
  id!: string;
  parentId!: string | null;
  code!: string;
  name!: string;
  audience!: string;
  routePath!: string | null;
  icon!: string | null;
  sortOrder!: number;
  isActive!: boolean;
}

export class PermissionResponseDto {
  id!: string;
  code!: string;
  name!: string;
  description!: string;
  menuId!: string;
  isPlatform!: boolean;
  isActive!: boolean;
  sortOrder!: number;
}
