import { MenuAudience } from '../enums/menu-audience.enum';
import { buildMenuTree, menuDepth, subtreeHeight, visibleMenus } from './menu-tree';

const menu = (id: string, parentId: string | null, over: Record<string, unknown> = {}) =>
  ({
    id,
    parentId,
    code: id,
    name: id,
    audience: MenuAudience.Tenant,
    routePath: null,
    icon: null,
    sortOrder: 0,
    isActive: true,
    ...over,
  }) as never;
const perm = (code: string, menuId: string) =>
  ({ id: code, code, menuId, name: code, isActive: true }) as never;

const menus = [
  menu('inventory', null),
  menu('master', 'inventory'),
  menu('item', 'master', { routePath: '/item' }),
  menu('unit', 'master', { routePath: '/unit' }),
  menu('stock', 'inventory', { routePath: '/stock' }),
  menu('platform', null, { audience: MenuAudience.Platform }),
  menu('tenants', 'platform', { audience: MenuAudience.Platform, routePath: '/p/tenant' }),
];
const permissions = [
  perm('inventory.item.read', 'item'),
  perm('inventory.stock.read', 'stock'),
  perm('identity.tenant.create', 'tenants'),
];
const tenantOnly = new Set([MenuAudience.Tenant]);

describe('menu-tree (Dynamic RBAC §8.1.6, BR-MN-01/05)', () => {
  it('computes depth and subtree height', () => {
    const byId = new Map((menus as Array<{ id: string }>).map((m) => [m.id, m])) as never;
    expect(menuDepth('item', byId)).toBe(3);
    expect(subtreeHeight('inventory', menus)).toBe(3);
    expect(subtreeHeight('item', menus)).toBe(1);
  });

  it('shows pages whose permission is held, groups with a visible child, and permission-less pages', () => {
    const tree = buildMenuTree(menus, permissions);
    const visible = visibleMenus(tree, new Set(['inventory.item.read']), tenantOnly);

    expect(visible).toHaveLength(1);
    const master = visible[0].children;
    expect(master.map((m) => m.code)).toEqual(['master']);
    expect(master[0].children.map((m) => m.code)).toEqual(['item', 'unit']);
  });

  it('hides a group without visible children and other audiences', () => {
    const tree = buildMenuTree(menus, permissions);
    expect(
      visibleMenus(tree, new Set(['identity.tenant.create']), tenantOnly).map((m) => m.code),
    ).toEqual([
      'inventory', // only through the permission-less "unit" page
    ]);
    const platform = visibleMenus(
      tree,
      new Set(['identity.tenant.create']),
      new Set([MenuAudience.Tenant, MenuAudience.Platform]),
    );
    expect(platform.map((m) => m.code)).toEqual(['inventory', 'platform']);
  });

  it('an inactive menu hides its whole subtree', () => {
    const tree = buildMenuTree(
      menus.map((m) =>
        (m as { id: string }).id === 'master' ? { ...(m as object), isActive: false } : m,
      ) as never,
      permissions,
    );
    const visible = visibleMenus(
      tree,
      new Set(['inventory.item.read', 'inventory.stock.read']),
      tenantOnly,
    );
    expect(visible[0].children.map((m) => m.code)).toEqual(['stock']);
  });
});
