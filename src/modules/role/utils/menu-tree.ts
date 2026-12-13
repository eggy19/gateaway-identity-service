import { PermissionEntity } from '../entities/permission.entity';
import { PlatformMenuEntity } from '../entities/platform-menu.entity';
import { MenuAudience } from '../enums/menu-audience.enum';

export interface PermissionNode {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly isPlatform: boolean;
  readonly isActive: boolean;
  readonly sortOrder: number;
}

export interface MenuNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly code: string;
  readonly name: string;
  readonly audience: MenuAudience;
  readonly routePath: string | null;
  readonly icon: string | null;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly permissions: PermissionNode[];
  readonly children: MenuNode[];
}

/** Sidebar entry of `/auth/me` (spec §8.1.6). */
export interface UserMenu {
  readonly code: string;
  readonly name: string;
  readonly icon: string | null;
  readonly routePath: string | null;
  readonly children: UserMenu[];
}

export const MAX_MENU_DEPTH = 3;

const toPermissionNode = (p: PermissionEntity): PermissionNode => ({
  id: p.id,
  code: p.code,
  name: p.name,
  description: p.description,
  isPlatform: p.isPlatform,
  isActive: p.isActive,
  sortOrder: p.sortOrder,
});

/** Builds the menu forest; menus/permissions are expected pre-sorted by `sortOrder`. */
export function buildMenuTree(
  menus: PlatformMenuEntity[],
  permissions: PermissionEntity[],
): MenuNode[] {
  const permissionsByMenu = new Map<string, PermissionNode[]>();
  for (const permission of permissions) {
    const list = permissionsByMenu.get(permission.menuId) ?? [];
    list.push(toPermissionNode(permission));
    permissionsByMenu.set(permission.menuId, list);
  }
  const build = (parentId: string | null): MenuNode[] =>
    menus
      .filter((menu) => menu.parentId === parentId)
      .map((menu) => ({
        id: menu.id,
        parentId: menu.parentId,
        code: menu.code,
        name: menu.name,
        audience: menu.audience,
        routePath: menu.routePath,
        icon: menu.icon,
        sortOrder: menu.sortOrder,
        isActive: menu.isActive,
        permissions: permissionsByMenu.get(menu.id) ?? [],
        children: build(menu.id),
      }));
  return build(null);
}

/** Depth of a menu (root = 1) following `parentId` links. */
export function menuDepth(menuId: string, byId: Map<string, PlatformMenuEntity>): number {
  let depth = 0;
  let current = byId.get(menuId);
  while (current) {
    depth += 1;
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return depth;
}

/** Height of a subtree (leaf = 1). */
export function subtreeHeight(menuId: string, menus: PlatformMenuEntity[]): number {
  const children = menus.filter((menu) => menu.parentId === menuId);
  return 1 + Math.max(0, ...children.map((child) => subtreeHeight(child.id, menus)));
}

/**
 * Menus a user sees (spec §8.1.6): active menus of the allowed audiences; a page shows when it
 * has no permission at all (visibility left to the FE route guard, Lampiran A) or the user holds
 * at least one of them; a group shows when at least one child shows.
 */
export function visibleMenus(
  tree: MenuNode[],
  held: ReadonlySet<string>,
  audiences: ReadonlySet<MenuAudience>,
): UserMenu[] {
  const result: UserMenu[] = [];
  for (const node of tree) {
    if (!node.isActive || !audiences.has(node.audience)) continue;
    const children = visibleMenus(node.children, held, audiences);
    const visible = node.routePath
      ? node.permissions.length === 0 || node.permissions.some((p) => held.has(p.code))
      : children.length > 0;
    if (visible) {
      result.push({
        code: node.code,
        name: node.name,
        icon: node.icon,
        routePath: node.routePath,
        children,
      });
    }
  }
  return result;
}
